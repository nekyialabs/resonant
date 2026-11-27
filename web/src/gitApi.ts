// Git for a session's folder (server/git-routes.ts): where the branch stands, the diff from
// the last commit or the branch's base, and commit, push, pull and pull requests.

import { sessionApiBase } from "./api";
import type { FileChange } from "./workbenchApi";

export interface GitFile {
  path: string;
  full: string;
  status: "M" | "A" | "D" | "R" | "?" | "U";
  from?: string;
  added: number;
  removed: number;
  binary: boolean;
}

export interface PullRequest {
  number: number;
  url: string;
  title: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  draft: boolean;
  base: string;
  checks: { passed: number; failed: number; pending: number; skipped: number; list: { name: string; state: "passed" | "failed" | "pending" | "skipped"; url?: string }[] };
}

export interface GitStatus {
  repo: boolean;
  root: string | null;
  branch: string | null;
  head: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  defaultBranch: string | null;
  onDefault: boolean;
  aheadOfDefault: number;
  remote: string | null;
  web: string | null;
  files: GitFile[];
  moreFiles: number;
  gh: "ready" | "missing" | "signed-out" | "not-github";
  pr: PullRequest | null;
  busy: string | null;
}

export type GitFileChange = FileChange & { status: GitFile["status"] };

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error || `Request failed (${res.status})`);
  return body as T;
}

const s = (id: string) => `${sessionApiBase(id)}/sessions/${encodeURIComponent(id)}`;
const post = <T>(url: string, body: unknown = {}) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => json<T>(r));

export const gitApi = {
  status: (id: string, fresh = false) => fetch(`${s(id)}/git${fresh ? "?fresh=1" : ""}`).then((r) => json<GitStatus>(r)),
  changes: (id: string, source: "uncommitted" | "branch") =>
    fetch(`${s(id)}/git/changes?source=${source}`).then((r) => json<{ files: GitFileChange[]; base: string | null; more: number }>(r)),
  /** What the session changed since your last message. */
  turnChanges: (id: string) => fetch(`${s(id)}/changes?turn=last`).then((r) => json<{ files: FileChange[] }>(r)),
  draft: (id: string, kind: "commit" | "pr", files?: string[]) => post<{ title: string; body: string; byClaude: boolean }>(`${s(id)}/git/draft`, { kind, files }),
  commit: (id: string, files: string[], message: string, newBranch?: string) =>
    post<{ ok: true; sha: string; branch: string | null; files: number }>(`${s(id)}/git/commit`, { files, message, newBranch }),
  push: (id: string) => post<{ ok: true; branch: string; upstream: string }>(`${s(id)}/git/push`),
  pull: (id: string) => post<{ ok: true; branch: string }>(`${s(id)}/git/pull`),
  pr: (id: string, title: string, body: string, base: string, draft: boolean) => post<{ ok: true; pr: PullRequest | { url: string } }>(`${s(id)}/git/pr`, { title, body, base, draft }),
  revertPart: (id: string, path: string, stamp: string | null, text: string, lines: string, undo = false) =>
    post<{ ok: true; stamp: string | null }>(`${s(id)}/revert-part`, { path, stamp, text, lines, undo }),
};

/** GitHub's "open a pull request" page for this branch, for when gh isn't there to do it. */
export function compareUrl(st: GitStatus): string | null {
  if (!st.web || !st.branch || !st.defaultBranch) return null;
  return `${st.web}/compare/${encodeURIComponent(st.defaultBranch)}...${encodeURIComponent(st.branch)}?expand=1`;
}

/** The one thing to do next, as T3 Code's Git button offers it. */
export type NextStep =
  | { kind: "commit"; label: string; then: "none" | "push" | "pr" }
  | { kind: "push"; label: string; then: "none" | "pr" }
  | { kind: "pull"; label: string }
  | { kind: "pr"; label: string }
  | { kind: "none"; label: string; why: string };

export function nextStep(st: GitStatus): NextStep {
  const hasPr = st.pr?.state === "OPEN";
  const canPr = st.gh === "ready" || Boolean(compareUrl(st));
  if (st.busy) return { kind: "none", label: "Commit", why: `A ${st.busy} is part way through. Finish it in a terminal first.` };
  if (!st.branch) return { kind: "none", label: "Commit", why: "No branch is checked out. Make one in a terminal, or commit on a new branch." };
  if (st.files.length) {
    if (!st.remote || st.behind > 0) return { kind: "commit", label: "Commit", then: "none" };
    if (hasPr || st.onDefault || !canPr) return { kind: "commit", label: "Commit and push", then: "push" };
    return { kind: "commit", label: "Commit, push and open PR", then: "pr" };
  }
  if (st.behind > 0 && st.ahead > 0) return { kind: "none", label: "Pull", why: `This branch and ${st.upstream} have both moved on. Merge or rebase in a terminal.` };
  if (st.behind > 0) return { kind: "pull", label: "Pull" };
  if (st.remote && (!st.upstream || st.ahead > 0)) {
    if (!st.upstream && st.aheadOfDefault === 0 && !st.onDefault) return { kind: "none", label: "Push", why: "Nothing committed on this branch yet." };
    if (hasPr || st.onDefault || !canPr) return { kind: "push", label: "Push", then: "none" };
    return { kind: "push", label: "Push and open PR", then: "pr" };
  }
  if (!hasPr && !st.onDefault && st.upstream && st.aheadOfDefault > 0 && canPr) return { kind: "pr", label: "Open pull request" };
  return { kind: "none", label: "Commit", why: hasPr ? "Everything is pushed and in the pull request." : "Nothing to commit or push." };
}

/** "3 running", "1 failing", "all passed" for a pull request's checks. */
export function checksSummary(pr: PullRequest): { tone: "pending" | "failed" | "passed" | "none"; text: string } {
  const c = pr.checks;
  if (c.failed) return { tone: "failed", text: `${c.failed} failing` };
  if (c.pending) return { tone: "pending", text: `${c.pending} running` };
  if (c.passed) return { tone: "passed", text: "checks passed" };
  return { tone: "none", text: "no checks" };
}
