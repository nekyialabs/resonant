// Calls behind the side panel (server/workbench.ts).

import { sessionApiBase } from "./api";

export interface FileChange {
  path: string;
  edits: number;
  toolIds: string[];
  original: string | null;
  current: string | null;
  known: boolean;
  reason?: string;
  drifted: boolean;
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

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error((body as { error?: string }).error || `Request failed (${res.status})`) as Error & { body?: unknown };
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
  open: (sessionId: string, path: string, line?: number) => post(`${sessionApiBase(sessionId)}/open`, { sessionId, path, line }).then((r) => json<{ ok: true }>(r)),
};
