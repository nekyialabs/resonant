import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { config } from "./config.js";
import { ARTIFACT_TOOL, ownToolName } from "./artifacts.js";
import { findTranscript, subagentFiles } from "./transcripts.js";
import { holdsAny, transcriptEvents } from "./transcript-events.js";
import { CLAUDE_ARTIFACT_TOOL, libraryId, readCall, readSnapshot, resultText, takePage } from "./claude-artifacts.js";

// The artifact library, pins and notes for Claude, saved on this computer.
//
//   data/library/artifacts/<session id>.json   each kept artifact in a session, all versions
//   data/library/pins.json                     what's pinned: artifacts, files, replies
//   data/library/notes.json                    things to tell Claude with the next message
//
// Claude's versions come from the session's transcript (the artifact tool call is the
// artifact), copied here whenever the page asks or a turn ends, so the library can list
// them across sessions. The person's own edits exist only here.

export type ArtifactType = "html" | "svg" | "markdown" | "code";

export interface StoredVersion {
  /** 1-based, oldest first. */
  n: number;
  by: "claude" | "you";
  title: string;
  type: ArtifactType;
  language?: string;
  content: string;
  at: number;
  /** The tool call that made it, for Claude's versions. */
  toolId?: string;
  /** Kept by the person: from a "show" call, a file, or one of Claude's replies. "claude.ai": a page Claude published to or read from claude.ai. */
  from?: "show" | "file" | "reply" | "claude.ai";
  /** For pages from claude.ai: the live page there. */
  url?: string;
}

export interface StoredArtifact {
  id: string;
  sessionId: string;
  cwd: string | null;
  createdAt: number;
  updatedAt: number;
  versions: StoredVersion[];
}

export interface ArtifactSummary {
  id: string;
  sessionId: string;
  cwd: string | null;
  title: string;
  type: ArtifactType;
  versions: number;
  lastBy: "claude" | "you";
  updatedAt: number;
  /** Set for pages from claude.ai: the live page there. */
  url?: string;
}

export type Pin =
  | { kind: "artifact"; key: string; sessionId: string; id: string; title: string; at: number }
  | { kind: "file"; key: string; path: string; title: string; at: number }
  | { kind: "message"; key: string; sessionId: string; uuid: string; text: string; role: "user" | "assistant"; at: number };

export interface Note {
  id: string;
  /** Notes with the same key replace each other, e.g. edits of one artifact. */
  key?: string;
  /** What the person sees in the conversation. */
  say: string;
  /** What Claude reads. */
  text: string;
  /** The same in a few words, for the HUD's "From them" line (hud.ts). With that line on, it goes there instead. */
  hud?: string;
  at: number;
}

const MAX_CONTENT = 500_000;
const MAX_VERSIONS = 200;
const MAX_PINS = 200;
const MAX_NOTE = 60_000;
const TYPES = new Set(["html", "svg", "markdown", "code"]);
export const ARTIFACT_ID = /^[a-z0-9][a-z0-9-]{0,79}$/;
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const root = () => path.join(config.dataDir, "library");
const artifactsDir = () => path.join(root(), "artifacts");
const sessionFile = (sessionId: string) => {
  if (!SESSION_ID.test(sessionId)) throw new Error("Bad session id");
  return path.join(artifactsDir(), `${sessionId}.json`);
};

// ---- Small JSON files, written whole and atomically, one write at a time ----

let chain: Promise<unknown> = Promise.resolve();
/** Runs read-modify-write steps one after another, so two requests can't lose a write. */
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn);
  chain = next.catch(() => {});
  return next;
}

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await fs.promises.readFile(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  await fs.promises.writeFile(tmp, JSON.stringify(value));
  await fs.promises.rename(tmp, file);
}

interface SessionArtifacts {
  sessionId: string;
  cwd: string | null;
  artifacts: Record<string, StoredArtifact>;
}

const readSession = (sessionId: string): Promise<SessionArtifacts> =>
  readJson(sessionFile(sessionId), { sessionId, cwd: null, artifacts: {} } as SessionArtifacts);

// ---- Claude's versions, from the transcript ----

interface ArtifactCall {
  toolId: string;
  at: number;
  order: number;
  input: Record<string, unknown>;
  ok: boolean;
  /** Claude Code's own Artifact tool (claude.ai): its answer, once there is one. */
  result?: string;
}

type ArtifactEvent =
  | { kind: "cwd"; cwd: string }
  | { kind: "use"; own: boolean; toolId: string; at: number; input: Record<string, unknown> }
  | { kind: "result"; toolId: string; isError: boolean; result: string | undefined };

// Artifact calls are rare in a transcript, so only lines naming an artifact tool, or answering a
// call already seen in that file, are parsed. The first line with a folder is kept too.
const TOOL_NAMES = [`"${ARTIFACT_TOOL}"`, `"${ARTIFACT_TOOL.replace(/^mcp__resonant__/, "mcp__clod__")}"`, `"${CLAUDE_ARTIFACT_TOOL}"`];
const artifactEvents = transcriptEvents<ArtifactEvent, { cwd: boolean; ids: Set<string> }>({
  context: () => ({ cwd: false, ids: new Set() }),
  mayMatch: (line, ctx) => !ctx.cwd || holdsAny(line, TOOL_NAMES) || (ctx.ids.size > 0 && line.includes('"tool_result"') && [...ctx.ids].some((id) => line.includes(id))),
  extract: (entry, push, ctx) => {
    if (!ctx.cwd && typeof entry.cwd === "string") {
      ctx.cwd = true;
      push({ kind: "cwd", cwd: entry.cwd });
    }
    const content = entry.message?.content;
    if (!Array.isArray(content)) return;
    const at = Date.parse(entry.timestamp) || 0;
    for (const block of content) {
      if (block?.type === "tool_use" && typeof block.id === "string" && typeof block.name === "string") {
        const own = ownToolName(block.name) === ARTIFACT_TOOL;
        if (!own && block.name !== CLAUDE_ARTIFACT_TOOL) continue;
        ctx.ids.add(block.id);
        push({ kind: "use", own, toolId: block.id, at, input: block.input ?? {} });
      } else if (block?.type === "tool_result" && ctx.ids.has(block.tool_use_id)) {
        push({ kind: "result", toolId: block.tool_use_id, isError: Boolean(block.is_error), result: resultText(block.content) });
      }
    }
  },
  maxFiles: 3000,
});

/** Every artifact call in a session's transcript and its subagents', oldest first. */
async function artifactCalls(sessionId: string): Promise<{ calls: ArtifactCall[]; claude: ArtifactCall[]; cwd: string | null }> {
  const transcript = await findTranscript(sessionId);
  if (!transcript) return { calls: [], claude: [], cwd: null };
  const byId = new Map<string, ArtifactCall>();
  const claudeById = new Map<string, ArtifactCall>();
  let order = 0;
  let cwd: string | null = null;
  for (const file of [transcript.file, ...(await subagentFiles(transcript))]) {
    for (const ev of await artifactEvents(file)) {
      if (ev.kind === "cwd") cwd ??= ev.cwd;
      else if (ev.kind === "use") (ev.own ? byId : claudeById).set(ev.toolId, { toolId: ev.toolId, at: ev.at, order: order++, input: ev.input, ok: true });
      else {
        const call = byId.get(ev.toolId);
        if (call && ev.isError) call.ok = false;
        const claude = claudeById.get(ev.toolId);
        if (claude) {
          claude.ok = !ev.isError;
          claude.result = ev.result;
        }
      }
    }
  }
  const byTime = (a: ArtifactCall, b: ArtifactCall) => a.at - b.at || a.order - b.order;
  const calls = [...byId.values()].filter((c) => c.ok).sort(byTime);
  const claude = [...claudeById.values()].filter((c) => c.ok && c.result !== undefined).sort(byTime);
  return { calls, claude, cwd };
}

/** One artifact call from a session's transcript, if it's there and didn't fail. */
export async function findArtifactCall(sessionId: string, toolId: string): Promise<{ input: Record<string, unknown>; cwd: string | null } | null> {
  const { calls, cwd } = await artifactCalls(sessionId);
  const call = calls.find((c) => c.toolId === toolId);
  return call ? { input: call.input, cwd } : null;
}

function versionFrom(input: Record<string, unknown>): Omit<StoredVersion, "n" | "by" | "at"> | null {
  if (typeof input.content !== "string" || typeof input.id !== "string") return null;
  const type = TYPES.has(String(input.type)) ? (input.type as ArtifactType) : "code";
  return {
    title: typeof input.title === "string" && input.title.trim() ? input.title.slice(0, 120) : input.id,
    type,
    language: typeof input.language === "string" ? input.language.slice(0, 40) : undefined,
    content: input.content.slice(0, MAX_CONTENT),
  };
}

function renumber(a: StoredArtifact) {
  a.versions.sort((x, y) => x.at - y.at);
  if (a.versions.length > MAX_VERSIONS) a.versions = a.versions.slice(-MAX_VERSIONS);
  a.versions.forEach((v, i) => (v.n = i + 1));
  a.updatedAt = a.versions[a.versions.length - 1]?.at ?? a.updatedAt;
}

/** Copies the session's kept artifacts from its transcript into the library. */
export function syncSession(sessionId: string): Promise<StoredArtifact[]> {
  return serial(async () => {
    const { calls, claude, cwd } = await artifactCalls(sessionId);
    const data = await readSession(sessionId);
    const known = new Set<string>();
    for (const a of Object.values(data.artifacts)) for (const v of a.versions) if (v.toolId) known.add(v.toolId);
    let changed = false;
    for (const call of calls) {
      if (call.input.mode !== "keep" || known.has(call.toolId)) continue;
      const v = versionFrom(call.input);
      const id = String(call.input.id);
      if (!v || !ARTIFACT_ID.test(id)) continue;
      const a = (data.artifacts[id] ??= { id, sessionId, cwd, createdAt: call.at, updatedAt: call.at, versions: [] });
      a.versions.push({ ...v, n: 0, by: "claude", at: call.at, toolId: call.toolId });
      renumber(a);
      changed = true;
    }
    // Pages Claude published to claude.ai or read from there: one artifact per claude.ai page.
    for (const call of claude) {
      if (known.has(call.toolId)) continue;
      const page = await claudePage(call, cwd);
      if (!page) continue;
      const id = libraryId(page.key);
      const a = (data.artifacts[id] ??= { id, sessionId, cwd, createdAt: call.at, updatedAt: call.at, versions: [] });
      const last = a.versions[a.versions.length - 1];
      // Reading back the page just published (or read) adds nothing new.
      if (last && last.content === page.content) {
        if (!last.toolId) last.toolId = call.toolId;
        known.add(call.toolId);
        changed = true;
        continue;
      }
      a.versions.push({
        n: 0,
        by: "claude",
        from: "claude.ai",
        url: page.url,
        title: page.title ?? last?.title ?? "claude.ai artifact",
        type: page.type,
        content: page.content,
        at: call.at,
        toolId: call.toolId,
      });
      renumber(a);
      known.add(call.toolId);
      changed = true;
    }
    if (cwd && data.cwd !== cwd) {
      data.cwd = cwd;
      for (const a of Object.values(data.artifacts)) a.cwd ??= cwd;
      changed = true;
    }
    if (changed) await writeJson(sessionFile(sessionId), data);
    return Object.values(data.artifacts);
  });
}

/** A claude.ai call's page: the copy taken when it answered, or the file as it is now. */
async function claudePage(call: ArtifactCall, cwd: string | null) {
  const snap = await readSnapshot(call.toolId);
  if (snap) return snap;
  const c = readCall(call.input, call.result ?? "");
  return c ? takePage(c, call.result ?? "", cwd) : null;
}

export async function sessionArtifacts(sessionId: string): Promise<StoredArtifact[]> {
  return Object.values((await readSession(sessionId)).artifacts);
}

export async function getArtifact(sessionId: string, id: string): Promise<StoredArtifact | null> {
  return (await readSession(sessionId)).artifacts[id] ?? null;
}

/** Every kept artifact on this computer, newest first, without content. */
export async function listLibrary(): Promise<ArtifactSummary[]> {
  let names: string[] = [];
  try {
    names = (await fs.promises.readdir(artifactsDir())).filter((n) => n.endsWith(".json"));
  } catch {
    return [];
  }
  const out: ArtifactSummary[] = [];
  for (const name of names) {
    const data = await readJson<SessionArtifacts | null>(path.join(artifactsDir(), name), null);
    for (const a of Object.values(data?.artifacts ?? {})) {
      const last = a.versions[a.versions.length - 1];
      if (!last) continue;
      const url = [...a.versions].reverse().find((v) => v.url)?.url;
      out.push({ id: a.id, sessionId: a.sessionId, cwd: a.cwd, title: last.title, type: last.type, versions: a.versions.length, lastBy: last.by, updatedAt: a.updatedAt, ...(url ? { url } : {}) });
    }
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

/** A new version the person wrote. */
export function saveEdit(sessionId: string, id: string, content: string, title?: string): Promise<StoredArtifact | null> {
  return serial(async () => {
    const data = await readSession(sessionId);
    const a = data.artifacts[id];
    if (!a) return null;
    const last = a.versions[a.versions.length - 1];
    a.versions.push({
      n: 0,
      by: "you",
      title: title?.trim() ? title.trim().slice(0, 120) : last.title,
      type: last.type,
      language: last.language,
      content: content.slice(0, MAX_CONTENT),
      at: Math.max(Date.now(), last.at + 1),
    });
    renumber(a);
    await writeJson(sessionFile(sessionId), data);
    return a;
  });
}

/** Keeps something Claude only showed: a new kept artifact, or a new version of one with its id. */
export function promote(sessionId: string, toolId: string, input: Record<string, unknown>, cwd: string | null): Promise<StoredArtifact | null> {
  return serial(async () => {
    const v = versionFrom(input);
    const id = String(input.id ?? "");
    if (!v || !ARTIFACT_ID.test(id)) return null;
    const data = await readSession(sessionId);
    const now = Date.now();
    const a = (data.artifacts[id] ??= { id, sessionId, cwd: cwd ?? data.cwd, createdAt: now, updatedAt: now, versions: [] });
    const existing = a.versions.find((x) => x.toolId === toolId);
    if (existing) return a;
    const last = a.versions[a.versions.length - 1];
    a.versions.push({ ...v, n: 0, by: "claude", from: "show", toolId, at: Math.max(now, (last?.at ?? 0) + 1) });
    renumber(a);
    await writeJson(sessionFile(sessionId), data);
    return a;
  });
}

/** What a file is as an artifact, from its name; null for files that don't render. */
export function fileArtifactType(file: string): ArtifactType | null {
  const ext = path.extname(file).toLowerCase();
  if (ext === ".html" || ext === ".htm") return "html";
  if (ext === ".svg") return "svg";
  if (ext === ".md" || ext === ".markdown" || ext === ".mdx") return "markdown";
  return null;
}

/** An artifact id for a file: "file-" and its name, like file-index-html. */
export function fileArtifactId(file: string): string {
  const slug = path
    .basename(file)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 70);
  return `file-${slug || "page"}`;
}

/** Keeps a page, drawing or document Claude wrote as a file: a new kept artifact, or a new version if it changed. */
export function keepFile(sessionId: string, file: string, content: string, cwd: string | null): Promise<StoredArtifact | null> {
  return serial(async () => {
    const type = fileArtifactType(file);
    if (!type) return null;
    const id = fileArtifactId(file);
    const data = await readSession(sessionId);
    const now = Date.now();
    const a = (data.artifacts[id] ??= { id, sessionId, cwd: cwd ?? data.cwd, createdAt: now, updatedAt: now, versions: [] });
    const last = a.versions[a.versions.length - 1];
    const text = content.slice(0, MAX_CONTENT);
    if (last && last.content === text) return a;
    a.versions.push({ n: 0, by: "claude", from: "file", title: path.basename(file), type, content: text, at: Math.max(now, (last?.at ?? 0) + 1) });
    renumber(a);
    await writeJson(sessionFile(sessionId), data);
    return a;
  });
}

/** A title for a reply kept as a document: its first heading, or its first line. */
export function replyTitle(text: string): string {
  const heading = /^\s{0,3}#{1,6}\s+(.+)$/m.exec(text)?.[1];
  const first = (heading ?? text.split("\n").find((l) => l.trim()) ?? "Reply")
    .replace(/[*_`#>[\]]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return first.length > 80 ? first.slice(0, 79) + "…" : first || "Reply";
}

/** Keeps one of Claude's replies as a markdown document. Keeping the same reply again returns it. */
export function keepReply(sessionId: string, uuid: string, text: string, cwd: string | null): Promise<StoredArtifact> {
  return serial(async () => {
    const title = replyTitle(text);
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50);
    const id = `reply-${slug ? slug + "-" : ""}${uuid.replace(/[^a-z0-9]/gi, "").slice(0, 6).toLowerCase()}`;
    const data = await readSession(sessionId);
    const existing = data.artifacts[id];
    if (existing) return existing;
    const now = Date.now();
    data.artifacts[id] = {
      id,
      sessionId,
      cwd: cwd ?? data.cwd,
      createdAt: now,
      updatedAt: now,
      versions: [{ n: 1, by: "claude", from: "reply", title, type: "markdown", content: text.slice(0, MAX_CONTENT), at: now }],
    };
    await writeJson(sessionFile(sessionId), data);
    return data.artifacts[id];
  });
}

// ---- Pins ----

const pinsFile = () => path.join(root(), "pins.json");

export const listPins = (): Promise<Pin[]> => readJson<Pin[]>(pinsFile(), []);

export function pinKey(p: { kind: string; sessionId?: string; id?: string; path?: string; uuid?: string }): string {
  if (p.kind === "artifact") return `artifact:${p.sessionId}/${p.id}`;
  if (p.kind === "file") return `file:${p.path}`;
  return `message:${p.sessionId}/${p.uuid}`;
}

/** Checks a pin the page sent and fills in its key and time. Null when it isn't usable. */
export function cleanPin(body: any): Pin | null {
  const at = Date.now();
  if (body?.kind === "artifact" && SESSION_ID.test(body.sessionId) && ARTIFACT_ID.test(body.id)) {
    const title = String(body.title ?? body.id).slice(0, 120);
    return { kind: "artifact", sessionId: body.sessionId, id: body.id, title, at, key: pinKey(body) };
  }
  if (body?.kind === "file" && typeof body.path === "string" && path.isAbsolute(body.path) && body.path.length < 1000) {
    const title = String(body.title ?? path.basename(body.path)).slice(0, 120);
    return { kind: "file", path: body.path, title, at, key: pinKey(body) };
  }
  if (body?.kind === "message" && SESSION_ID.test(body.sessionId) && typeof body.uuid === "string" && /^[\w-]{1,80}$/.test(body.uuid)) {
    const role = body.role === "user" ? "user" : "assistant";
    return { kind: "message", sessionId: body.sessionId, uuid: body.uuid, text: String(body.text ?? "").slice(0, 600), role, at, key: pinKey(body) };
  }
  return null;
}

export function addPin(pin: Pin): Promise<Pin[]> {
  return serial(async () => {
    const pins = (await listPins()).filter((p) => p.key !== pin.key);
    pins.push(pin);
    const next = pins.slice(-MAX_PINS);
    await writeJson(pinsFile(), next);
    return next;
  });
}

export function removePin(key: string): Promise<Pin[]> {
  return serial(async () => {
    const pins = await listPins();
    const next = pins.filter((p) => p.key !== key);
    if (next.length !== pins.length) await writeJson(pinsFile(), next);
    return next;
  });
}

// ---- Notes for Claude ----
//
// Things the person did in the side panel that Claude should know (a revert, an edited
// artifact). They wait here and go in front of the person's next message in that session,
// as <resonant-note say="what the person sees">what Claude reads</resonant-note>. The page shows
// the "say" part as a dim line and hides the rest.

const notesFile = () => path.join(root(), "notes.json");

export function queueNote(sessionId: string, say: string, text: string, key?: string, hud?: string): Promise<void> {
  if (!SESSION_ID.test(sessionId)) return Promise.resolve();
  return serial(async () => {
    const all = await readJson<Record<string, Note[]>>(notesFile(), {});
    // A later edit of the same artifact replaces the earlier note about it.
    const list = (all[sessionId] ?? []).filter((n) => !key || n.key !== key);
    list.push({ id: randomUUID(), key, say: say.slice(0, 200), text: text.slice(0, MAX_NOTE), ...(hud ? { hud: hud.slice(0, 200) } : {}), at: Date.now() });
    all[sessionId] = list.slice(-20);
    await writeJson(notesFile(), all);
  });
}

/** Take back a note that hasn't gone yet, such as a reaction the person removed. */
export function dropNote(sessionId: string, key: string): Promise<void> {
  if (!SESSION_ID.test(sessionId)) return Promise.resolve();
  return serial(async () => {
    const all = await readJson<Record<string, Note[]>>(notesFile(), {});
    const list = all[sessionId];
    if (!list?.some((n) => n.key === key)) return;
    all[sessionId] = list.filter((n) => n.key !== key);
    if (!all[sessionId].length) delete all[sessionId];
    await writeJson(notesFile(), all);
  });
}

export async function pendingNotes(sessionId: string): Promise<Note[]> {
  return (await readJson<Record<string, Note[]>>(notesFile(), {}))[sessionId] ?? [];
}

/**
 * Takes the session's waiting notes, as text to put in front of the next message. With `hud`, those
 * that say it in a few words go in that list instead, for the HUD.
 */
export function takeNotes(sessionId: string | null | undefined, hud?: string[]): Promise<string> {
  if (!sessionId || !SESSION_ID.test(sessionId)) return Promise.resolve("");
  return serial(async () => {
    const all = await readJson<Record<string, Note[]>>(notesFile(), {});
    const list = all[sessionId];
    if (!list?.length) return "";
    delete all[sessionId];
    await writeJson(notesFile(), all);
    if (hud) hud.push(...list.flatMap((n) => n.hud ?? []));
    return list.filter((n) => !hud || !n.hud).map((n) => `<resonant-note say="${attr(n.say)}">${n.text}</resonant-note>\n\n`).join("");
  });
}

const attr = (s: string) => s.replace(/[&"<>\r\n]/g, (c) => ({ "&": "&amp;", '"': "&quot;", "<": "&lt;", ">": "&gt;" })[c] ?? " ");
