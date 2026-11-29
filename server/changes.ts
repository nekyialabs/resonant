import fs from "node:fs";
import path from "node:path";
import { findTranscript, subagentFiles } from "./transcripts.js";
import { agentName } from "./clod-settings.js";

// What a session changed on disk, file by file, for the side panel's Diff tab and its
// Revert button. It reads the session's own transcript (and its subagents'), where
// Claude Code saves every Edit and Write with, in recent versions, the file as it was
// before the change. Nothing here writes, except revertFile.

const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write"]);
/** Files bigger than this aren't sent to the page or reverted. */
const MAX_FILE_BYTES = 1_500_000;

interface EditCall {
  id: string;
  name: string;
  input: Record<string, any>;
  at: number;
  order: number;
  /** From the tool result. Undefined until the result is read. */
  ok?: boolean;
  /** Write made a new file. */
  created?: boolean;
  /** The whole file before this change, when Claude Code saved it. */
  before?: string | null;
}

export interface FileChange {
  /** Absolute path, as Claude wrote it. */
  path: string;
  /** How many successful changes the session made to it. */
  edits: number;
  /** The tool calls, oldest first, so the page can fall back to showing each one. */
  toolIds: string[];
  /** The file before the session first changed it: null if the session created it. */
  original: string | null;
  /** The file on disk now: null if it no longer exists. */
  current: string | null;
  /** False when the original can't be worked out; Revert is then unavailable. */
  known: boolean;
  /** Why the original isn't known, or why the file isn't shown. */
  reason?: string;
  /** Someone (or something) changed the file after Claude's last change to it. */
  drifted: boolean;
  /** The file on disk now, as size and time, so a part revert can check nothing moved since. */
  stamp: string | null;
}

/** Each file the session changed; with `lastTurn`, only what it changed since the person's last message. */
export async function sessionChanges(sessionId: string, opts: { lastTurn?: boolean } = {}): Promise<FileChange[]> {
  let calls = await editCalls(sessionId);
  if (opts.lastTurn) {
    const since = await lastPromptAt(sessionId);
    calls = calls.filter((c) => c.at >= since);
  }
  const byFile = new Map<string, EditCall[]>();
  for (const call of calls) {
    const file = String(call.input.file_path ?? "");
    if (!file || call.ok === false) continue;
    const key = fileKey(file);
    const list = byFile.get(key) ?? [];
    list.push(call);
    byFile.set(key, list);
  }
  const out: FileChange[] = [];
  for (const list of byFile.values()) out.push(await describe(list));
  // Most recently changed first.
  return out.sort((a, b) => lastAt(calls, b) - lastAt(calls, a));
}

function lastAt(calls: EditCall[], f: FileChange) {
  const last = f.toolIds[f.toolIds.length - 1];
  return calls.find((c) => c.id === last)?.order ?? 0;
}

/** Puts one file back the way it was before the session changed it. */
export async function revertFile(sessionId: string, file: string, force: boolean): Promise<{ ok: true } | { ok: false; status: number; error: string; drifted?: boolean }> {
  const changes = await sessionChanges(sessionId);
  const change = changes.find((c) => fileKey(c.path) === fileKey(file));
  if (!change) return { ok: false, status: 404, error: "This session didn't change that file." };
  if (!change.known) return { ok: false, status: 409, error: change.reason ?? "Resonant can't tell what this file looked like before." };
  if (change.drifted && !force) {
    return { ok: false, status: 409, drifted: true, error: `The file changed after ${agentName()}'s last edit. Reverting will undo those changes too.` };
  }
  if (change.original === null) {
    await fs.promises.rm(change.path, { force: true });
  } else {
    let text = change.original;
    // Keep the file's line endings if the saved copy lost them.
    if (change.current?.includes("\r\n") && !text.includes("\r")) text = text.replace(/\n/g, "\r\n");
    await fs.promises.mkdir(path.dirname(change.path), { recursive: true });
    await fs.promises.writeFile(change.path, text, "utf8");
  }
  return { ok: true };
}

/** Every Edit, MultiEdit and Write in the session and its subagents, oldest first. */
async function editCalls(sessionId: string): Promise<EditCall[]> {
  const transcript = await findTranscript(sessionId);
  if (!transcript) return [];
  const files = [transcript.file, ...(await subagentFiles(transcript))];
  const calls = new Map<string, EditCall>();
  let order = 0;
  for (const file of files) {
    for (const ev of await editEvents(file)) {
      if (ev.kind === "prompt") continue;
      if (ev.kind === "use") {
        if (!calls.has(ev.id)) calls.set(ev.id, { id: ev.id, name: ev.name, input: ev.input, at: ev.at, order: order++ });
        continue;
      }
      const call = calls.get(ev.toolUseId);
      if (!call) continue;
      call.ok = !ev.isError;
      if (call.name === "Write") call.created = ev.created;
      if (ev.hasOriginal) call.before = ev.original !== undefined ? ev.original : call.created ? null : undefined;
      else if (call.created) call.before = null;
    }
  }
  // Subagent files are read after the main one, so order by time; ties keep file order.
  return [...calls.values()].sort((a, b) => a.at - b.at || a.order - b.order).map((c, i) => ({ ...c, order: i }));
}

// ---- Reading transcripts a bit at a time ----
//
// A long session's transcript runs to tens of megabytes, and the Diff tab asks again after
// every edit. Transcripts only grow, so each file's edit calls and results are kept here
// with how far it has been read, and the next ask reads only what was added.

type EditEvent =
  | { kind: "prompt"; at: number }
  | { kind: "use"; id: string; name: string; input: Record<string, any>; at: number }
  | { kind: "result"; toolUseId: string; isError: boolean; created: boolean; hasOriginal: boolean; original?: string };

interface FileProgress {
  offset: number;
  /** A line not finished yet when it was last read. */
  partial: string;
  events: EditEvent[];
  /** The file's first bytes, to notice a file replaced by a different one. */
  head: string;
}

const progress = new Map<string, FileProgress>();
const MAX_CACHED_FILES = 200;

async function editEvents(file: string): Promise<EditEvent[]> {
  let handle: fs.promises.FileHandle;
  try {
    handle = await fs.promises.open(file, "r");
  } catch {
    progress.delete(file);
    return [];
  }
  try {
    const { size } = await handle.stat();
    let p = progress.get(file);
    if (p) {
      // Shorter than before, or different from the start: read it again from the top.
      const head = p.head ? (await handle.read(Buffer.alloc(p.head.length), 0, p.head.length, 0)).buffer.toString("latin1") : "";
      if (size < p.offset || head !== p.head) p = undefined;
    }
    if (!p) {
      p = { offset: 0, partial: "", events: [], head: "" };
      if (progress.size >= MAX_CACHED_FILES) progress.delete(progress.keys().next().value!);
    }
    progress.delete(file);
    progress.set(file, p);
    if (size > p.offset) {
      const chunk = Buffer.alloc(size - p.offset);
      await handle.read(chunk, 0, chunk.length, p.offset);
      if (p.offset === 0) p.head = chunk.subarray(0, 64).toString("latin1");
      p.offset = size;
      const text = p.partial + chunk.toString("utf8");
      const lines = text.split("\n");
      p.partial = lines.pop() ?? "";
      for (const line of lines) parseLine(line, p.events);
    }
    // A last line that is complete JSON but has no newline yet still counts; it stays
    // pending so it isn't counted twice once the newline arrives.
    if (p.partial) {
      const tail: EditEvent[] = [];
      parseLine(p.partial, tail);
      return tail.length ? [...p.events, ...tail] : p.events;
    }
    return p.events;
  } finally {
    await handle.close();
  }
}

/** When the person last wrote to the session (its main transcript), so "this turn" starts there. */
async function lastPromptAt(sessionId: string): Promise<number> {
  const transcript = await findTranscript(sessionId);
  if (!transcript) return 0;
  let at = 0;
  for (const ev of await editEvents(transcript.file)) if (ev.kind === "prompt" && ev.at > at) at = ev.at;
  return at;
}

function parseLine(line: string, out: EditEvent[]) {
  // Most lines have nothing to do with edits or prompts; skip them before parsing.
  if (!line || (!line.includes('"tool_use"') && !line.includes('"tool_result"') && !line.includes('"type":"user"'))) return;
  let entry: any;
  try {
    entry = JSON.parse(line);
  } catch {
    return;
  }
  const content = entry?.message?.content;
  const at = Date.parse(entry?.timestamp ?? "") || 0;
  // Something the person wrote (not a tool's answer, not a subagent's brief).
  if (entry?.type === "user" && !entry.isMeta && !entry.isSidechain && !entry.toolUseResult) {
    const typed = typeof content === "string" || (Array.isArray(content) && content.some((b: any) => b?.type === "text") && !content.some((b: any) => b?.type === "tool_result"));
    if (typed) out.push({ kind: "prompt", at });
  }
  if (!Array.isArray(content)) return;
  if (entry.type === "assistant") {
    for (const block of content) {
      if (block?.type === "tool_use" && EDIT_TOOLS.has(block.name) && block.id) out.push({ kind: "use", id: block.id, name: block.name, input: block.input ?? {}, at });
    }
  } else if (entry.type === "user") {
    for (const block of content) {
      if (block?.type !== "tool_result" || typeof block.tool_use_id !== "string") continue;
      const text = flatten(block.content);
      const result = entry.toolUseResult;
      const hasOriginal = Boolean(result && typeof result === "object" && "originalFile" in result);
      out.push({
        kind: "result",
        toolUseId: block.tool_use_id,
        isError: Boolean(block.is_error),
        created: result?.type === "create" || /created successfully/i.test(text),
        hasOriginal,
        original: hasOriginal && typeof result.originalFile === "string" ? result.originalFile : undefined,
      });
    }
  }
}

async function describe(list: EditCall[]): Promise<FileChange> {
  const file = String(list[list.length - 1].input.file_path);
  const base: FileChange = { path: file, edits: list.length, toolIds: list.map((c) => c.id), original: null, current: null, known: false, drifted: false, stamp: null };

  try {
    const stat = await fs.promises.stat(file);
    base.stamp = `${stat.size}:${Math.round(stat.mtimeMs)}`;
    if (stat.size > MAX_FILE_BYTES) return { ...base, reason: "This file is too big to show here." };
    base.current = await fs.promises.readFile(file, "utf8");
    if (base.current.includes("\u0000")) return { ...base, current: null, reason: "This looks like a binary file." };
  } catch {
    base.current = null;
  }

  // The first change's saved "before" is the original; failing that, work back from now.
  const first = list[0];
  let original: string | null | undefined = first.before;
  if (original === undefined && first.name === "Write" && first.created) original = null;
  if (original === undefined && base.current !== null) original = undo(base.current, list);
  if (original === undefined) {
    return { ...base, reason: "Claude Code didn't save this file's earlier version, so it can't be put back from here." };
  }
  const expected = redo(original, list);
  const drifted =
    expected === undefined ? false : expected === null || base.current === null ? expected !== base.current : normalise(expected) !== normalise(base.current);
  return { ...base, original, known: true, drifted };
}

/** Applies the session's changes to `start`, giving what the file should be now. */
function redo(start: string | null, list: EditCall[]): string | null | undefined {
  let text = start;
  for (const call of list) {
    if (call.name === "Write") {
      text = String(call.input.content ?? "");
      continue;
    }
    if (text === null) return undefined;
    const pairs = call.name === "MultiEdit" ? (call.input.edits ?? []) : [call.input];
    for (const e of pairs) {
      const next = replace(text, String(e.old_string ?? ""), String(e.new_string ?? ""), Boolean(e.replace_all));
      if (next === undefined) return undefined;
      text = next;
    }
  }
  return text;
}

/** Works backwards from the file now through the session's changes. Undefined when it can't. */
function undo(current: string, list: EditCall[]): string | null | undefined {
  let text: string | null = current;
  for (let i = list.length - 1; i >= 0; i--) {
    const call = list[i];
    if (call.name === "Write") {
      if (call.created) text = null;
      else if (call.before !== undefined) text = call.before;
      else return undefined;
      continue;
    }
    if (text === null) return undefined;
    if (call.before !== undefined && call.before !== null) {
      text = call.before;
      continue;
    }
    const pairs = call.name === "MultiEdit" ? [...(call.input.edits ?? [])].reverse() : [call.input];
    for (const e of pairs) {
      const forward = String(e.new_string ?? "");
      // An edit that deleted text leaves nothing to find.
      if (!forward) return undefined;
      const next = replace(text, forward, String(e.old_string ?? ""), Boolean(e.replace_all));
      if (next === undefined) return undefined;
      text = next;
    }
  }
  return text;
}

/** Replaces `from` with `to`; undefined if `from` isn't there exactly once (unless all). Copes with CRLF files. */
function replace(text: string, from: string, to: string, all: boolean): string | undefined {
  for (const [f, t] of [
    [from, to],
    [from.replace(/\r?\n/g, "\r\n"), to.replace(/\r?\n/g, "\r\n")],
  ]) {
    if (!f) continue;
    const first = text.indexOf(f);
    if (first === -1) continue;
    if (all) return text.split(f).join(t);
    if (text.indexOf(f, first + 1) !== -1) return undefined;
    return text.slice(0, first) + t + text.slice(first + f.length);
  }
  return undefined;
}

const normalise = (s: string) => s.replace(/\r\n/g, "\n");

export function fileKey(file: string): string {
  const norm = path.resolve(file).replace(/\\/g, "/");
  return process.platform === "win32" ? norm.toLowerCase() : norm;
}

function flatten(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((c: any) => (c?.type === "text" ? c.text ?? "" : "")).join("\n");
  return "";
}
