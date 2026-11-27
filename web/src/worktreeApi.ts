// Worktrees (server/worktree-routes.ts): the session's worktree, merging it back, every worktree
// of a repository, removing one, and the tries started from one message side by side.

import { apiBase, sessionApiBase } from "./api";
import type { SessionStatus } from "../../server/protocol";

export interface TryInfo {
  group: string;
  index: number;
  of: number;
  label: string;
}

export interface WorktreeState {
  path: string;
  main: string;
  name: string;
  branch: string | null;
  base: string | null;
  commits: number;
  dirty: number;
  toMerge: number;
  merged: boolean;
  clod: boolean;
  createdAt: number | null;
  try?: TryInfo;
  gone: boolean;
}

export interface WorktreeSession {
  sessionId: string;
  title: string;
  status: SessionStatus | null;
  lastModified: number;
}

export interface TryFile {
  path: string;
  added: number;
  removed: number;
  status: "M" | "A" | "D";
}

export interface Try extends WorktreeState {
  session: WorktreeSession | null;
  changes: { files: TryFile[]; added: number; removed: number };
  reply: string;
}

export interface Tries {
  group: string;
  prompt: string;
  main: string;
  base: string | null;
  tries: Try[];
}

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error || `Request failed (${res.status})`);
  return body as T;
}

const post = <T>(url: string, body: unknown = {}) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => json<T>(r));
const s = (id: string) => `${sessionApiBase(id)}/sessions/${encodeURIComponent(id)}`;

export const worktreeApi = {
  /** The session's worktree (null when it works in an ordinary folder), and how many the repository has. */
  ofSession: (id: string) => fetch(`${s(id)}/worktree`).then((r) => json<{ worktree: WorktreeState | null; count?: number; tries?: number }>(r)),
  merge: (id: string) => post<{ ok: true; base: string; branch: string; commits: number; how: "fast-forward" | "merge"; into: string | null }>(`${s(id)}/worktree/merge`),
  list: (machine: string, cwd: string) =>
    fetch(`${apiBase(machine)}/worktrees?${new URLSearchParams({ cwd })}`).then((r) => json<{ main: string; worktrees: (WorktreeState & { sessions: WorktreeSession[] })[] }>(r)),
  remove: (machine: string, path: string, force = false) => post<{ ok: true; path: string; branchDeleted: boolean; branch: string | null }>(`${apiBase(machine)}/worktrees/remove`, { path, force }),
  tries: (machine: string, group: string) => fetch(`${apiBase(machine)}/worktrees/tries/${encodeURIComponent(group)}`).then((r) => json<Tries>(r)),
  keep: (machine: string, group: string, path: string) =>
    post<{ ok: true; removed: { path: string; branchDeleted: boolean; branch: string | null }[] }>(`${apiBase(machine)}/worktrees/tries/${encodeURIComponent(group)}/keep`, { path }),
};

/** Ask the page to show the tries started from one message side by side. */
export function openTries(machine: string, group: string) {
  window.dispatchEvent(new CustomEvent("clod:tries", { detail: { machine, group } }));
}

/** Ask the page to open a session (from a dialog that doesn't know how). */
export function openSession(machine: string, sessionId: string) {
  window.dispatchEvent(new CustomEvent("clod:open-session", { detail: { machine, sessionId } }));
}

/** "3 commits to merge", "merged", "2 files not committed"... for a worktree's row. */
export function worktreeNote(w: WorktreeState): string {
  if (w.gone) return "folder gone";
  const bits: string[] = [];
  if (w.dirty) bits.push(`${w.dirty} not committed`);
  if (w.merged && !w.dirty) bits.push(`merged into ${w.base ?? "its base"}`);
  else if (w.toMerge) bits.push(`${w.toMerge} ${w.toMerge === 1 ? "commit" : "commits"} to merge`);
  if (!bits.length) bits.push(w.commits ? "nothing new" : "no changes yet");
  return bits.join(" · ");
}

/** Safe to remove without losing anything: merged (or never changed) and nothing uncommitted. */
export function finished(w: WorktreeState & { sessions?: WorktreeSession[] }): boolean {
  if (w.gone) return true;
  if (w.dirty) return false;
  if (w.sessions?.some((x) => x.status && x.status !== "idle")) return false;
  return w.merged;
}
