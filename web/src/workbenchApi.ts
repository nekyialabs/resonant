// Calls behind the side panel (server/workbench.ts).

import { sessionApiBase } from "./api";
import { requestError, type RequestError } from "./httpError";

export interface FileChange {
  path: string;
  edits: number;
  toolIds: string[];
  original: string | null;
  current: string | null;
  known: boolean;
  reason?: string;
  drifted: boolean;
  /** The file on disk now, as size and time, for a part revert to check against. */
  stamp: string | null;
}

export interface DirListing {
  root: string;
  path: string;
  entries: { name: string; dir: boolean }[];
  more: number;
}

export interface FileContent {
  path: string;
  full: string;
  size: number;
  mtimeMs: number;
  kind: "text" | "image" | "binary" | "large";
  text?: string;
}

export type ArtifactType = "html" | "svg" | "markdown" | "code";

export interface LibVersion {
  n: number;
  by: "claude" | "you";
  title: string;
  type: ArtifactType;
  language?: string;
  content: string;
  at: number;
  toolId?: string;
  from?: "show" | "file" | "reply" | "claude.ai";
  /** For pages from claude.ai: the live page there. */
  url?: string;
}

export interface LibArtifact {
  id: string;
  sessionId: string;
  cwd: string | null;
  createdAt: number;
  updatedAt: number;
  versions: LibVersion[];
}

export interface LibSummary {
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

/** A pin as the page asks for it; the server adds the key and time. */
export type NewPin = Pin extends infer P ? (P extends Pin ? Omit<P, "key" | "at"> : never) : never;

export function pinKey(p: NewPin | Pin): string {
  if (p.kind === "artifact") return `artifact:${p.sessionId}/${p.id}`;
  if (p.kind === "file") return `file:${p.path}`;
  return `message:${p.sessionId}/${p.uuid}`;
}

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = requestError(res.status, body) as RequestError & { body?: unknown };
    err.body = body;
    throw err;
  }
  return body as T;
}

// Each session's files live on its own machine.
const s = (id: string) => `${sessionApiBase(id)}/sessions/${encodeURIComponent(id)}`;
const post = (url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export const workbenchApi = {
  changes: (id: string) => fetch(`${s(id)}/changes`).then((r) => json<{ files: FileChange[] }>(r)),
  revert: (id: string, path: string, force = false) => post(`${s(id)}/revert`, { path, force }).then((r) => json<{ ok: true }>(r)),
  list: (id: string, path: string) => fetch(`${s(id)}/files?${new URLSearchParams({ path })}`).then((r) => json<DirListing>(r)),
  file: (id: string, path: string) => fetch(`${s(id)}/file?${new URLSearchParams({ path })}`).then((r) => json<FileContent>(r)),
  rawUrl: (id: string, path: string, v?: number) => `${s(id)}/raw?${new URLSearchParams({ path, ...(v ? { v: String(v) } : {}) })}`,
  /** The session's kept artifacts, as the library has them (Claude's versions and yours). */
  artifacts: (id: string) => fetch(`${s(id)}/artifacts`).then((r) => json<{ artifacts: LibArtifact[] }>(r)),
  keepFile: (id: string, path: string) => post(`${s(id)}/artifacts/from-file`, { path }).then((r) => json<{ artifact: LibArtifact }>(r)),
  /** Keep one of Claude's replies as a markdown document. */
  keepReply: (id: string, uuid: string, text: string) => post(`${s(id)}/artifacts/from-reply`, { uuid, text }).then((r) => json<{ artifact: LibArtifact }>(r)),
  promote: (id: string, toolId: string) => post(`${s(id)}/artifacts/promote`, { toolId }).then((r) => json<{ artifact: LibArtifact }>(r)),
  // The library, pins and pinned files live on the computer the current session runs on.
  library: (via: string) => fetch(`${sessionApiBase(via)}/artifacts`).then((r) => json<{ artifacts: LibSummary[] }>(r)),
  artifact: (via: string, sessionId: string, id: string) =>
    fetch(`${sessionApiBase(via)}/artifacts/${encodeURIComponent(sessionId)}/${encodeURIComponent(id)}`).then((r) => json<{ artifact: LibArtifact }>(r)),
  saveVersion: (via: string, sessionId: string, id: string, content: string, title?: string) =>
    post(`${sessionApiBase(via)}/artifacts/${encodeURIComponent(sessionId)}/${encodeURIComponent(id)}/versions`, { content, title }).then((r) =>
      json<{ artifact: LibArtifact }>(r),
    ),
  pins: (via: string) => fetch(`${sessionApiBase(via)}/pins`).then((r) => json<{ pins: Pin[] }>(r)),
  pin: (via: string, pin: NewPin) => post(`${sessionApiBase(via)}/pins`, pin).then((r) => json<{ pins: Pin[] }>(r)),
  unpin: (via: string, key: string) =>
    fetch(`${sessionApiBase(via)}/pins?${new URLSearchParams({ key })}`, { method: "DELETE" }).then((r) => json<{ pins: Pin[] }>(r)),
  pinnedFile: (via: string, path: string) => fetch(`${sessionApiBase(via)}/pinned/file?${new URLSearchParams({ path })}`).then((r) => json<FileContent>(r)),
  pinnedRawUrl: (via: string, path: string, v?: number) => `${sessionApiBase(via)}/pinned/raw?${new URLSearchParams({ path, ...(v ? { v: String(v) } : {}) })}`,
  open: (sessionId: string, path: string, line?: number) => post(`${sessionApiBase(sessionId)}/open`, { sessionId, path, line }).then((r) => json<{ ok: true }>(r)),
};
