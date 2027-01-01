import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { config } from "./config.js";
import { getSessionMessages } from "./sdk.js";
import { findTranscript, readJsonl } from "./transcripts.js";
import { promptText } from "./reactions.js";
import { splitGifs } from "./gif-ref.js";
import type { Attachment, RewindState } from "./protocol.js";

// Go back to before one of the person's messages: "Edit from here". The conversation goes
// back at once in the page, and the message returns to the box; Claude Code is told only
// when the next message goes, by resuming the session at the entry before that message
// (--resume-session-at), which leaves everything after it as a branch nobody follows.
// Files can go back too, from Claude Code's own file checkpoints (rewindFiles): before they
// do, Resonant copies the files as they are now, so Undo can put them back.
//
// A rewind waits in data/rewinds.json until the next message goes or the person undoes it,
// so a reload, another page or a restart still shows it.

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MESSAGE_ID = /^[\w-]{1,80}$/;
/** Files bigger than this together aren't copied for Undo; the person is told before. */
const MAX_BACKUP_BYTES = 25 * 1024 * 1024;

export interface StoredRewind extends RewindState {
  /** Where Claude Code resumes: the entry before the message. Null: it was the first message. */
  parent: string | null;
  /** The files as they were just before they went back, for Undo. */
  backup?: string;
}

/** Where a message sits in the conversation, for going back to before it. */
export interface RewindPoint {
  parent: string | null;
  /** The message as the person wrote it, without Resonant's notes. */
  text: string;
  /** Pictures and files that went with it, for the box. */
  attachments: Attachment[];
  /** Claude Code compacted the conversation after this message. */
  compactedAfter: boolean;
}

const INTERNAL = /^<(command-|local-command|system-reminder|bash-|task-notification)/;

/** Find one of the person's messages in the conversation as Claude Code follows it now. */
export async function rewindPoint(sessionId: string, uuid: string, cwd?: string | null): Promise<RewindPoint> {
  const chain = await getSessionMessages(sessionId, cwd ? { dir: cwd } : undefined);
  const i = chain.findIndex((m) => (m as { uuid?: string }).uuid === uuid);
  if (i < 0) throw new Error("That message isn't in the conversation any more.");
  const m = chain[i] as { type?: string; parent_tool_use_id?: string | null; message?: { content?: unknown } };
  if (m.type !== "user" || m.parent_tool_use_id) throw new Error("You can only go back to one of your own messages.");
  const text = promptText(m.message?.content);
  if (INTERNAL.test(text)) throw new Error("That was a command, not a message, so there's nothing to go back to.");
  const compactedAfter = chain.slice(i + 1).some((x) => {
    const e = x as { type?: string; subtype?: string; isCompactSummary?: boolean; is_compact_summary?: boolean };
    return e.isCompactSummary || e.is_compact_summary || (e.type === "system" && e.subtype === "compact_boundary");
  });
  // The parent and the exact content come from the file: the chain leaves some entries out.
  const file = await findTranscript(sessionId);
  if (!file) throw new Error("Session not found");
  let parent: string | null | undefined;
  let content: unknown = m.message?.content;
  await readJsonl(file.file, (entry) => {
    if (entry?.uuid === uuid && entry.type === "user") {
      parent = entry.parentUuid ?? null;
      content = entry.message?.content ?? content;
    }
  });
  if (parent === undefined) throw new Error("That message isn't in the conversation any more.");
  return { parent, text, attachments: attachmentsOf(content), compactedAfter };
}

/** Pictures, documents and GIFs in a saved prompt, as the box takes them. */
export function attachmentsOf(content: unknown): Attachment[] {
  if (!Array.isArray(content)) return [];
  const out: Attachment[] = [];
  let n = 0;
  for (const b of content) {
    if (b?.type === "text" && typeof b.text === "string") {
      for (const g of splitGifs(b.text).gifs) out.push({ kind: "gif", name: g.title, mediaType: "image/gif", data: JSON.stringify(g) });
      continue;
    }
    const src = b?.source;
    if (!src || typeof src.data !== "string") continue;
    n++;
    if (b.type === "image" && src.type === "base64") {
      const ext = String(src.media_type ?? "image/png").split("/")[1] ?? "png";
      out.push({ kind: "image", name: `picture-${n}.${ext}`, mediaType: src.media_type ?? "image/png", data: src.data });
    } else if (b.type === "document" && src.type === "base64") {
      out.push({ kind: "pdf", name: typeof b.title === "string" ? b.title : `document-${n}.pdf`, mediaType: "application/pdf", data: src.data });
    } else if (b.type === "document" && src.type === "text") {
      out.push({ kind: "text", name: typeof b.title === "string" ? b.title : `file-${n}.txt`, mediaType: "text/plain", data: src.data });
    }
  }
  return out;
}

// ---- Waiting rewinds ----

const file = () => path.join(config.dataDir, "rewinds.json");
const backupDir = () => path.join(config.dataDir, "rewind-undo");

let chain: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn);
  chain = next.catch(() => {});
  return next;
}

async function readAll(): Promise<Record<string, StoredRewind>> {
  try {
    return JSON.parse(await fs.promises.readFile(file(), "utf8"));
  } catch {
    return {};
  }
}

async function writeAll(all: Record<string, StoredRewind>): Promise<void> {
  await fs.promises.mkdir(path.dirname(file()), { recursive: true });
  const tmp = `${file()}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  await fs.promises.writeFile(tmp, JSON.stringify(all));
  await fs.promises.rename(tmp, file());
}

export async function pendingRewind(sessionId: string): Promise<StoredRewind | null> {
  if (!SESSION_ID.test(sessionId)) return null;
  return (await readAll())[sessionId] ?? null;
}

export function saveRewind(r: StoredRewind): Promise<void> {
  return serial(async () => {
    const all = await readAll();
    const old = all[r.sessionId];
    if (old?.backup && old.backup !== r.backup) await fs.promises.rm(old.backup, { force: true }).catch(() => {});
    all[r.sessionId] = r;
    await writeAll(all);
  });
}

/** The rewind is done with (the next message went, or Undo): forget it and its copies. */
export function clearRewind(sessionId: string, keepBackup = false): Promise<StoredRewind | null> {
  return serial(async () => {
    const all = await readAll();
    const r = all[sessionId];
    if (!r) return null;
    delete all[sessionId];
    await writeAll(all);
    if (r.backup && !keepBackup) await fs.promises.rm(r.backup, { force: true }).catch(() => {});
    return r;
  });
}

/** What the page sees of a rewind. */
export function toState(r: StoredRewind | null): RewindState | null {
  if (!r) return null;
  const { parent: _p, backup: _b, ...state } = r;
  return state;
}

// ---- Undo for files ----

interface Backup {
  cwd: string;
  files: { path: string; existed: boolean; data?: string }[];
}

/** Absolute paths for what Claude Code reports, which may be relative to the folder. */
export function absolutePaths(files: string[] | undefined, cwd: string): string[] {
  return [...new Set((files ?? []).map((f) => path.resolve(cwd, f)))];
}

/** How the page names a file: inside the folder relative to it, outside as it is. */
export function shownPath(file: string, cwd: string): string {
  const rel = path.relative(cwd, file);
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel.split(path.sep).join("/") : file;
}

/** Copy these files as they are now. Null when they're too big to keep a copy of. */
export async function backupFiles(sessionId: string, files: string[], cwd: string): Promise<string | null> {
  const out: Backup = { cwd, files: [] };
  let bytes = 0;
  for (const f of files) {
    let data: Buffer | null = null;
    try {
      const stat = await fs.promises.stat(f);
      if (!stat.isFile()) continue;
      bytes += stat.size;
      if (bytes > MAX_BACKUP_BYTES) return null;
      data = await fs.promises.readFile(f);
    } catch {
      data = null;
    }
    out.files.push(data ? { path: f, existed: true, data: data.toString("base64") } : { path: f, existed: false });
  }
  await fs.promises.mkdir(backupDir(), { recursive: true });
  const where = path.join(backupDir(), `${sessionId}-${Date.now()}.json`);
  await fs.promises.writeFile(where, JSON.stringify(out));
  return where;
}

/**
 * Undo: each file goes back to how it was just before the rewind. A file that didn't exist
 * then (the rewind brought it back) goes again. Returns how many files changed.
 */
export async function restoreBackup(where: string): Promise<number> {
  const b = JSON.parse(await fs.promises.readFile(where, "utf8")) as Backup;
  let n = 0;
  for (const f of b.files) {
    if (f.existed && typeof f.data === "string") {
      await fs.promises.mkdir(path.dirname(f.path), { recursive: true });
      await fs.promises.writeFile(f.path, Buffer.from(f.data, "base64"));
    } else {
      await fs.promises.rm(f.path, { force: true });
    }
    n++;
  }
  return n;
}
