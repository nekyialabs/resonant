import fs from "node:fs";
import path from "node:path";
import { findTranscript, readJsonl, subagentFiles } from "./transcripts.js";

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
}

export async function sessionChanges(sessionId: string): Promise<FileChange[]> {
  const calls = await editCalls(sessionId);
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
  if (!change.known) return { ok: false, status: 409, error: change.reason ?? "Clod can't tell what this file looked like before." };
  if (change.drifted && !force) {
    return { ok: false, status: 409, drifted: true, error: "The file changed after Claude's last edit. Reverting will undo those changes too." };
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
    await readJsonl(file, (entry) => {
      const content = entry?.message?.content;
      if (!Array.isArray(content)) return;
      const at = Date.parse(entry.timestamp ?? "") || 0;
      if (entry.type === "assistant") {
        for (const block of content) {
          if (block?.type === "tool_use" && EDIT_TOOLS.has(block.name) && block.id && !calls.has(block.id)) {
            calls.set(block.id, { id: block.id, name: block.name, input: block.input ?? {}, at, order: order++ });
          }
        }
      } else if (entry.type === "user") {
        for (const block of content) {
          if (block?.type !== "tool_result") continue;
          const call = calls.get(block.tool_use_id);
          if (!call) continue;
          call.ok = !block.is_error;
          const text = flatten(block.content);
          const result = entry.toolUseResult;
          if (call.name === "Write") call.created = result?.type === "create" || /created successfully/i.test(text);
          if (result && typeof result === "object" && "originalFile" in result) {
            call.before = typeof result.originalFile === "string" ? result.originalFile : call.created ? null : undefined;
          } else if (call.created) call.before = null;
        }
      }
    });
  }
  // Subagent files are read after the main one, so order by time; ties keep file order.
  return [...calls.values()].sort((a, b) => a.at - b.at || a.order - b.order).map((c, i) => ({ ...c, order: i }));
}

async function describe(list: EditCall[]): Promise<FileChange> {
  const file = String(list[list.length - 1].input.file_path);
  const base: FileChange = { path: file, edits: list.length, toolIds: list.map((c) => c.id), original: null, current: null, known: false, drifted: false };

  try {
    const stat = await fs.promises.stat(file);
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
