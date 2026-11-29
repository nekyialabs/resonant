import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";

// Git for one session's folder: where the branch stands, what isn't committed yet, the diff
// against the branch's base, and the actions that finish a piece of work (commit, push, pull,
// open a pull request). Everything runs the git and gh programs already on this computer,
// with arguments passed straight to them (never through a shell), in the session's folder.
// git-routes.ts puts these behind /api/sessions/:id/git/*.

/** How long a git or gh command may take before Resonant gives up on it. */
const QUICK_MS = 15_000;
const SLOW_MS = 120_000;
/** Files bigger than this aren't read for the diff. */
const MAX_FILE_BYTES = 1_500_000;
/** At most this many changed files are listed. */
const MAX_FILES = 500;

export interface GitFile {
  /** Relative to the repository's top folder, with "/" separators. */
  path: string;
  /** Absolute path, as the Diff tab and Open in editor want it. */
  full: string;
  /** M changed, A added, D deleted, R renamed, ? not tracked yet, U conflicted. */
  status: "M" | "A" | "D" | "R" | "?" | "U";
  /** The old path of a rename, relative to the top folder. */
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
  /** Null when no branch is checked out (a detached HEAD). */
  branch: string | null;
  /** The commit checked out, short. */
  head: string | null;
  /** The branch it pushes to, such as origin/feature; null before the first push. */
  upstream: string | null;
  ahead: number;
  behind: number;
  /** The branch pull requests go into, such as main. */
  defaultBranch: string | null;
  onDefault: boolean;
  /** Commits on this branch that the default branch doesn't have. */
  aheadOfDefault: number;
  /** The remote that pushes go to, usually origin. Null when the repository has none. */
  remote: string | null;
  /** The repository's page on GitHub, when the remote is there. */
  web: string | null;
  files: GitFile[];
  /** More changed files than are listed. */
  moreFiles: number;
  /** gh: ready to open pull requests, not installed, not signed in, or the remote isn't on GitHub. */
  gh: "ready" | "missing" | "signed-out" | "not-github";
  pr: PullRequest | null;
  /** A merge, rebase or cherry-pick is part way through. */
  busy: string | null;
}

export class GitError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly output = "",
  ) {
    super(message);
  }
}

// ---- Running git and gh ----

const gitPath = () => process.env.RESONANT_GIT_PATH?.trim() || "git";
const ghPath = () => process.env.RESONANT_GH_PATH?.trim() || "gh";

interface Ran {
  code: number;
  stdout: string;
  stderr: string;
}

function run(program: string, args: string[], cwd: string, timeout = QUICK_MS, input?: string): Promise<Ran> {
  // A JavaScript file (the tests' stand-in gh) runs with this Node.
  const parts = /\.[cm]?js$/i.test(program) ? [process.execPath, program] : [program];
  return new Promise((resolve, reject) => {
    const child = execFile(
      parts[0],
      [...parts.slice(1), ...args],
      {
        cwd,
        timeout,
        maxBuffer: 32 * 1024 * 1024,
        windowsHide: true,
        env: {
          ...process.env,
          // Never stop to ask for a password or open an editor: there's no one at a terminal.
          GIT_TERMINAL_PROMPT: "0",
          GCM_INTERACTIVE: "never",
          GIT_EDITOR: "true",
          GIT_PAGER: "cat",
          // Status reads shouldn't take the index lock from Claude's own git commands.
          GIT_OPTIONAL_LOCKS: "0",
          GH_PROMPT_DISABLED: "1",
          GH_NO_UPDATE_NOTIFIER: "1",
          NO_COLOR: "1",
          LC_ALL: "C",
        },
      },
      (err, stdout, stderr) => {
        const e = err as (NodeJS.ErrnoException & { code?: number | string; killed?: boolean }) | null;
        if (e && (e.code === "ENOENT" || e.code === "EACCES")) return reject(e);
        if (e?.killed) return reject(new GitError(`${path.basename(parts[0])} took too long and was stopped.`, 504, String(stderr)));
        resolve({ code: e ? (typeof e.code === "number" ? e.code : 1) : 0, stdout: String(stdout), stderr: String(stderr) });
      },
    );
    if (input !== undefined) child.stdin?.end(input);
  });
}

export async function git(cwd: string, args: string[], timeout = QUICK_MS): Promise<string> {
  let r: Ran;
  try {
    r = await run(gitPath(), args, cwd, timeout);
  } catch (err) {
    if (err instanceof GitError) throw err;
    throw new GitError("Git isn't installed on this computer, or Resonant can't find it.", 501);
  }
  if (r.code !== 0) throw new GitError(cleanOutput(r.stderr || r.stdout) || `git ${args[0]} failed`, 409, r.stderr + r.stdout);
  return r.stdout;
}

/** git, but a failure gives null instead of an error. */
export const tryGit = (cwd: string, args: string[]) => git(cwd, args).catch(() => null);

/** The useful part of what git printed when it refused: hints and blank lines dropped. */
export function cleanOutput(text: string): string {
  return text
    .split(/\r?\n/)
    .map((l) => l.replace(/^(fatal|error):\s*/i, "").trimEnd())
    .filter((l) => l && !/^hint:/i.test(l))
    .slice(0, 12)
    .join("\n")
    .slice(0, 1200);
}

// ---- Where the branch stands ----

/** The repository's top folder, or null when the folder isn't in one. */
export async function repoRoot(cwd: string): Promise<string | null> {
  if (!fs.existsSync(cwd)) return null;
  const out = await tryGit(cwd, ["rev-parse", "--show-toplevel"]);
  return out ? path.resolve(out.trim()) : null;
}

const empty = (): GitStatus => ({
  repo: false,
  root: null,
  branch: null,
  head: null,
  upstream: null,
  ahead: 0,
  behind: 0,
  defaultBranch: null,
  onDefault: false,
  aheadOfDefault: 0,
  remote: null,
  web: null,
  files: [],
  moreFiles: 0,
  gh: "missing",
  pr: null,
  busy: null,
});

export async function gitStatus(cwd: string, opts: { pr?: boolean; fresh?: boolean } = {}): Promise<GitStatus> {
  const root = await repoRoot(cwd);
  if (!root) return empty();
  const out = await git(root, ["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"]);
  const s = parseStatus(out, root);
  const status: GitStatus = { ...empty(), repo: true, root, ...s.branch, files: s.files.slice(0, MAX_FILES), moreFiles: Math.max(0, s.files.length - MAX_FILES) };
  await addLineCounts(root, status.files, Boolean(status.head));

  const remotes = (await tryGit(root, ["remote"]))?.split(/\r?\n/).filter(Boolean) ?? [];
  status.remote = status.upstream?.split("/")[0] && remotes.includes(status.upstream.split("/")[0]) ? status.upstream.split("/")[0] : remotes.includes("origin") ? "origin" : (remotes[0] ?? null);
  if (status.remote) {
    // As configured, before any insteadOf rewrite: that's the address people know it by.
    const url = (await tryGit(root, ["config", "--get", `remote.${status.remote}.url`]))?.trim() ?? "";
    status.web = githubPage(url);
  }
  const base = await defaultBranch(root, status.remote);
  if (base) {
    status.defaultBranch = base.name;
    status.onDefault = status.branch === base.name;
    if (status.head && !status.onDefault) {
      const n = await tryGit(root, ["rev-list", "--count", `${base.ref}..HEAD`]);
      status.aheadOfDefault = Number(n?.trim()) || 0;
    }
  }
  status.busy = inProgress(root);
  status.gh = status.web ? await ghState(root) : "not-github";
  if (opts.pr !== false && status.gh === "ready" && status.branch && !status.onDefault) {
    status.pr = await pullRequest(root, status.branch, opts.fresh).catch(() => null);
  }
  return status;
}

export function parseStatus(out: string, root: string): { branch: Pick<GitStatus, "branch" | "head" | "upstream" | "ahead" | "behind">; files: GitFile[] } {
  const branch = { branch: null as string | null, head: null as string | null, upstream: null as string | null, ahead: 0, behind: 0 };
  const files: GitFile[] = [];
  const parts = out.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p) continue;
    if (p.startsWith("# branch.oid ")) {
      const oid = p.slice(13).trim();
      branch.head = oid === "(initial)" ? null : oid.slice(0, 7);
    } else if (p.startsWith("# branch.head ")) {
      const name = p.slice(14).trim();
      branch.branch = name === "(detached)" ? null : name;
    } else if (p.startsWith("# branch.upstream ")) branch.upstream = p.slice(18).trim();
    else if (p.startsWith("# branch.ab ")) {
      const m = /\+(\d+) -(\d+)/.exec(p);
      if (m) {
        branch.ahead = Number(m[1]);
        branch.behind = Number(m[2]);
      }
    } else if (p[0] === "1" || p[0] === "2" || p[0] === "u") {
      // "1 XY sub mH mI mW hH hI path", "2 XY ... Xscore path" then the old path, "u XY ... path".
      const fields = p.split(" ");
      const xy = fields[1];
      const take = p[0] === "1" ? 8 : p[0] === "2" ? 9 : 10;
      const rel = fields.slice(take).join(" ");
      let status: GitFile["status"] = "M";
      let from: string | undefined;
      if (p[0] === "u") status = "U";
      else if (p[0] === "2") {
        status = "R";
        from = parts[++i];
      } else if (xy.includes("D")) status = "D";
      else if (xy.includes("A")) status = "A";
      files.push({ path: rel, full: path.join(root, rel), status, ...(from ? { from } : {}), added: 0, removed: 0, binary: false });
    } else if (p[0] === "?") {
      const rel = p.slice(2);
      files.push({ path: rel, full: path.join(root, rel), status: "?", added: 0, removed: 0, binary: false });
    }
  }
  return { branch, files };
}

/** Lines added and removed in each file, from git's numstat (and by counting, for new files). */
async function addLineCounts(root: string, files: GitFile[], hasHead: boolean) {
  if (!files.length) return;
  if (hasHead) {
    const out = (await tryGit(root, ["diff", "--numstat", "-z", "-M", "HEAD", "--"])) ?? "";
    const byPath = new Map(files.map((f) => [f.path, f]));
    const parts = out.split("\0");
    for (let i = 0; i < parts.length; i++) {
      const line = parts[i];
      if (!line) continue;
      const [a, d, ...rest] = line.split("\t");
      let rel = rest.join("\t");
      // A rename: the path is empty and the old and new paths follow.
      if (!rel) {
        i++;
        rel = parts[++i] ?? "";
      }
      const f = byPath.get(rel);
      if (!f) continue;
      if (a === "-") f.binary = true;
      else {
        f.added = Number(a) || 0;
        f.removed = Number(d) || 0;
      }
    }
  }
  for (const f of files) {
    if (f.status !== "?" && (hasHead || f.status !== "A")) continue;
    const text = await readText(f.full);
    if (text === null) f.binary = true;
    else f.added = text ? text.split("\n").length - (text.endsWith("\n") ? 1 : 0) : 0;
  }
}

async function defaultBranch(root: string, remote: string | null): Promise<{ name: string; ref: string } | null> {
  if (remote) {
    const head = await tryGit(root, ["symbolic-ref", "--quiet", "--short", `refs/remotes/${remote}/HEAD`]);
    if (head?.trim()) return { name: head.trim().slice(remote.length + 1), ref: head.trim() };
  }
  for (const name of ["main", "master", "trunk", "develop"]) {
    if (remote && (await tryGit(root, ["rev-parse", "--verify", "--quiet", `refs/remotes/${remote}/${name}`]))) return { name, ref: `${remote}/${name}` };
    if (await tryGit(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`])) return { name, ref: name };
  }
  return null;
}

function inProgress(root: string): string | null {
  const dir = gitDir(root);
  if (!dir) return null;
  const has = (f: string) => fs.existsSync(path.join(dir, f));
  if (has("rebase-merge") || has("rebase-apply")) return "rebase";
  if (has("MERGE_HEAD")) return "merge";
  if (has("CHERRY_PICK_HEAD")) return "cherry-pick";
  if (has("REVERT_HEAD")) return "revert";
  return null;
}

function gitDir(root: string): string | null {
  const dotGit = path.join(root, ".git");
  try {
    if (fs.statSync(dotGit).isDirectory()) return dotGit;
    const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, "utf8"));
    return m ? path.resolve(root, m[1].trim()) : null;
  } catch {
    return null;
  }
}

/** https://github.com/owner/repo for a GitHub remote URL (https or ssh), else null. */
export function githubPage(url: string): string | null {
  const m = /^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/git@|git@)github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(url.trim());
  return m ? `https://github.com/${m[1]}/${m[2]}` : null;
}

// ---- gh and pull requests ----

let ghCache: { at: number; state: GitStatus["gh"] } | null = null;

async function ghState(cwd: string): Promise<GitStatus["gh"]> {
  if (ghCache && Date.now() - ghCache.at < 5 * 60_000) return ghCache.state;
  let state: GitStatus["gh"];
  try {
    const r = await run(ghPath(), ["auth", "status", "--hostname", "github.com"], cwd);
    state = r.code === 0 ? "ready" : "signed-out";
  } catch {
    state = "missing";
  }
  ghCache = { at: Date.now(), state };
  return state;
}

/** Forget what gh said, after it's installed or signed in. */
export function forgetGh() {
  ghCache = null;
  prCache.clear();
}

const prCache = new Map<string, { at: number; pr: PullRequest | null }>();

async function pullRequest(root: string, branch: string, fresh = false): Promise<PullRequest | null> {
  const key = `${root}\0${branch}`;
  const hit = prCache.get(key);
  // While checks run, look again sooner.
  const ttl = hit?.pr?.checks.pending ? 15_000 : 45_000;
  if (hit && !fresh && Date.now() - hit.at < ttl) return hit.pr;
  const r = await run(ghPath(), ["pr", "view", branch, "--json", "number,url,title,state,isDraft,baseRefName,statusCheckRollup"], root);
  let pr: PullRequest | null = null;
  if (r.code === 0) {
    try {
      pr = toPullRequest(JSON.parse(r.stdout));
    } catch {
      pr = null;
    }
  }
  prCache.set(key, { at: Date.now(), pr });
  if (prCache.size > 100) prCache.delete(prCache.keys().next().value!);
  return pr;
}

export function toPullRequest(j: any): PullRequest {
  const list: PullRequest["checks"]["list"] = [];
  for (const c of Array.isArray(j.statusCheckRollup) ? j.statusCheckRollup : []) {
    // Check runs have status and conclusion; commit statuses have state.
    const raw = String(c.conclusion || c.state || c.status || "").toUpperCase();
    const state: "passed" | "failed" | "pending" | "skipped" = ["SUCCESS", "NEUTRAL"].includes(raw)
      ? "passed"
      : ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(raw)
        ? "failed"
        : raw === "SKIPPED"
          ? "skipped"
          : "pending";
    list.push({ name: String(c.name || c.context || "Check"), state, ...(c.detailsUrl || c.targetUrl ? { url: String(c.detailsUrl || c.targetUrl) } : {}) });
  }
  const count = (s: string) => list.filter((c) => c.state === s).length;
  return {
    number: Number(j.number),
    url: String(j.url),
    title: String(j.title ?? ""),
    state: j.state === "MERGED" || j.state === "CLOSED" ? j.state : "OPEN",
    draft: Boolean(j.isDraft),
    base: String(j.baseRefName ?? ""),
    checks: { passed: count("passed"), failed: count("failed"), pending: count("pending"), skipped: count("skipped"), list },
  };
}

// ---- Diffs from git ----

export interface GitFileChange {
  path: string;
  edits: number;
  toolIds: string[];
  original: string | null;
  current: string | null;
  known: boolean;
  reason?: string;
  drifted: boolean;
  /** The file on disk now, as size and time, so a part revert can check nothing moved since. */
  stamp: string | null;
  status: GitFile["status"];
}

/**
 * Each file that differs from `source`'s starting point, before and now: "uncommitted" starts at
 * the last commit, "branch" where this branch left the default branch. "Now" is the file on disk,
 * so a branch diff includes what isn't committed yet.
 */
export async function gitChanges(cwd: string, source: "uncommitted" | "branch"): Promise<{ files: GitFileChange[]; base: string | null; more: number }> {
  const root = await repoRoot(cwd);
  if (!root) throw new GitError("This folder isn't in a git repository.", 404);
  let base: string | null = (await tryGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"]))?.trim() || null;
  let label = "the last commit";
  if (source === "branch") {
    const remote = (await tryGit(root, ["remote"]))?.split(/\r?\n/).includes("origin") ? "origin" : null;
    const def = await defaultBranch(root, remote);
    if (!def) throw new GitError("Resonant can't tell which branch this one started from.", 404);
    base = (await tryGit(root, ["merge-base", def.ref, "HEAD"]))?.trim() || null;
    label = def.name;
    if (!base) throw new GitError(`This branch has nothing in common with ${def.name}.`, 409);
  }
  const out = await git(root, ["status", "--porcelain=v2", "-z", "--untracked-files=all"]);
  const uncommitted = parseStatus(out, root).files;
  const listed = new Map<string, GitFile>();
  if (source === "branch" && base) {
    const names = await git(root, ["diff", "--name-status", "-z", "-M", base, "--"]);
    const parts = names.split("\0");
    for (let i = 0; i < parts.length; i++) {
      const code = parts[i];
      if (!code) continue;
      let rel = parts[++i] ?? "";
      let from: string | undefined;
      if (code[0] === "R" || code[0] === "C") {
        from = rel;
        rel = parts[++i] ?? "";
      }
      const status = (code[0] === "R" ? "R" : code[0] === "A" ? "A" : code[0] === "D" ? "D" : code[0] === "U" ? "U" : "M") as GitFile["status"];
      listed.set(rel, { path: rel, full: path.join(root, rel), status, ...(from ? { from } : {}), added: 0, removed: 0, binary: false });
    }
  }
  for (const f of uncommitted) if (!listed.has(f.path) || f.status === "?") listed.set(f.path, f);
  const all = [...listed.values()].sort((a, b) => a.path.localeCompare(b.path));
  const files: GitFileChange[] = [];
  for (const f of all.slice(0, MAX_FILES)) {
    const oldRel = f.from ?? f.path;
    const before = f.status === "?" || f.status === "A" || !base ? null : await show(root, base, oldRel);
    const now = await readText(f.full);
    const stamp = await stampOf(f.full);
    const tooBig = before === undefined || now === undefined;
    const binary = before === "\0bin" || now === null && fs.existsSync(f.full);
    files.push({
      path: f.full,
      edits: 0,
      toolIds: [],
      original: tooBig || binary ? null : (before as string | null),
      current: tooBig || binary ? null : now,
      known: !tooBig && !binary,
      ...(tooBig ? { reason: "This file is too big to show here." } : binary ? { reason: "This looks like a binary file." } : {}),
      drifted: false,
      stamp,
      status: f.status,
    });
  }
  return { files, base: label, more: Math.max(0, all.length - MAX_FILES) };
}

/** A file as it was in a commit: null if it wasn't there, undefined if too big, "\0bin" if binary. */
async function show(root: string, rev: string, rel: string): Promise<string | null | undefined> {
  const spec = `${rev}:${rel.split(path.sep).join("/")}`;
  const size = Number((await tryGit(root, ["cat-file", "-s", spec]))?.trim());
  if (!Number.isFinite(size) || size === 0) return size === 0 ? "" : null;
  if (size > MAX_FILE_BYTES) return undefined;
  const text = await tryGit(root, ["cat-file", "blob", spec]);
  if (text === null) return null;
  return text.includes("\0") ? "\0bin" : text;
}

/** A text file on disk: null if missing or binary, undefined if too big. */
async function readText(file: string): Promise<string | null | undefined> {
  try {
    const stat = await fs.promises.stat(file);
    if (!stat.isFile()) return null;
    if (stat.size > MAX_FILE_BYTES) return undefined;
    const text = await fs.promises.readFile(file, "utf8");
    return text.includes("\0") ? null : text;
  } catch {
    return null;
  }
}

export async function stampOf(file: string): Promise<string | null> {
  try {
    const s = await fs.promises.stat(file);
    return `${s.size}:${Math.round(s.mtimeMs)}`;
  } catch {
    return null;
  }
}

// ---- Actions ----

/** A branch name git accepts, or an error saying why not. */
export async function checkBranchName(root: string, name: string): Promise<string> {
  const clean = name.trim();
  if (!clean || clean.startsWith("-")) throw new GitError("Give the new branch a name.");
  const r = await run(gitPath(), ["check-ref-format", "--branch", clean], root).catch(() => null);
  if (!r || r.code !== 0) throw new GitError(`"${clean}" isn't a name git allows for a branch.`);
  if (await tryGit(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${clean}`])) throw new GitError(`There's already a branch called ${clean}.`, 409);
  return clean;
}

/** Commits these files (relative to the top folder) with this message, on a new branch first if asked. */
export async function commit(cwd: string, opts: { files: string[]; message: string; newBranch?: string }): Promise<{ sha: string; branch: string | null; files: number }> {
  const root = await repoRoot(cwd);
  if (!root) throw new GitError("This folder isn't in a git repository.", 404);
  const message = opts.message.replace(/\r\n/g, "\n").trim();
  if (!message) throw new GitError("Write a commit message first.");
  const files = [...new Set(opts.files.map((f) => f.replace(/\\/g, "/")))];
  if (!files.length) throw new GitError("Pick at least one file to commit.");
  for (const f of files) {
    if (path.isAbsolute(f) || f.split("/").includes("..")) throw new GitError(`${f} isn't inside this repository.`);
  }
  if (inProgress(root)) throw new GitError(`A ${inProgress(root)} is part way through. Finish it in a terminal first.`, 409);
  if (opts.newBranch) {
    const name = await checkBranchName(root, opts.newBranch);
    await git(root, ["switch", "-c", name]);
  }
  // Stage exactly these (new files and deletions too), then commit only them, leaving
  // anything else that was staged as it was.
  await git(root, ["add", "-A", "--", ...files]);
  await git(root, ["commit", "--quiet", "-m", message, "--", ...files], SLOW_MS);
  const sha = (await git(root, ["rev-parse", "--short", "HEAD"])).trim();
  const branch = (await tryGit(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]))?.trim() || null;
  return { sha, branch, files: files.length };
}

export async function push(cwd: string): Promise<{ branch: string; upstream: string }> {
  const s = await gitStatus(cwd, { pr: false });
  if (!s.repo || !s.root) throw new GitError("This folder isn't in a git repository.", 404);
  if (!s.branch) throw new GitError("No branch is checked out, so there's nothing to push to.");
  if (!s.remote) throw new GitError("This repository has no remote to push to.");
  if (s.behind > 0) throw new GitError(`${s.upstream} has ${s.behind} ${s.behind === 1 ? "commit" : "commits"} this branch doesn't. Pull first.`, 409);
  const args = s.upstream ? ["push"] : ["push", "--set-upstream", s.remote, s.branch];
  await git(s.root, args, SLOW_MS);
  return { branch: s.branch, upstream: s.upstream ?? `${s.remote}/${s.branch}` };
}

export async function pull(cwd: string): Promise<{ branch: string }> {
  const s = await gitStatus(cwd, { pr: false });
  if (!s.repo || !s.root) throw new GitError("This folder isn't in a git repository.", 404);
  if (!s.branch || !s.upstream) throw new GitError("This branch isn't tracking a remote branch yet.");
  await git(s.root, ["pull", "--ff-only"], SLOW_MS);
  return { branch: s.branch };
}

export async function createPullRequest(cwd: string, opts: { title: string; body: string; base?: string; draft?: boolean }): Promise<PullRequest | { url: string }> {
  const s = await gitStatus(cwd, { pr: false });
  if (!s.repo || !s.root) throw new GitError("This folder isn't in a git repository.", 404);
  if (!s.branch) throw new GitError("No branch is checked out.");
  if (s.gh !== "ready") throw new GitError(s.gh === "missing" ? "The GitHub command line (gh) isn't installed on this computer." : s.gh === "signed-out" ? "gh isn't signed in on this computer." : "This repository isn't on GitHub.", 412);
  if (!s.upstream) throw new GitError("Push the branch first.", 409);
  const title = opts.title.trim();
  if (!title) throw new GitError("Give the pull request a title.");
  const base = (opts.base || s.defaultBranch || "").trim();
  if (!base || base.startsWith("-")) throw new GitError("Which branch should it go into?");
  const args = ["pr", "create", "--title", title, "--body", opts.body.trim() || " ", "--base", base, "--head", s.branch];
  if (opts.draft) args.push("--draft");
  let r: Ran;
  try {
    r = await run(ghPath(), args, s.root, SLOW_MS);
  } catch (err) {
    if (err instanceof GitError) throw err;
    throw new GitError("The GitHub command line (gh) isn't installed on this computer.", 412);
  }
  if (r.code !== 0) throw new GitError(cleanOutput(r.stderr || r.stdout) || "gh couldn't open the pull request.", 409);
  const url = /https:\/\/\S+\/pull\/\d+/.exec(r.stdout)?.[0] ?? r.stdout.trim().split(/\s+/).pop() ?? "";
  prCache.delete(`${s.root}\0${s.branch}`);
  return (await pullRequest(s.root, s.branch, true).catch(() => null)) ?? { url };
}

/**
 * What Claude reads to write a commit message or pull request: the files, the diff (cut to
 * size), and the last few commit subjects so it matches the repository's style.
 */
export async function draftMaterial(cwd: string, kind: "commit" | "pr", files?: string[]): Promise<{ text: string; root: string; branch: string | null; base: string | null }> {
  const s = await gitStatus(cwd, { pr: false });
  if (!s.repo || !s.root) throw new GitError("This folder isn't in a git repository.", 404);
  const root = s.root;
  const recent = (await tryGit(root, ["log", "-8", "--format=%s"]))?.trim() ?? "";
  const parts: string[] = [];
  if (kind === "commit") {
    const chosen = files?.length ? new Set(files) : null;
    const list = s.files.filter((f) => !chosen || chosen.has(f.path));
    parts.push(`Branch: ${s.branch ?? "(no branch)"}`);
    parts.push(`Files:\n${list.map((f) => `${f.status} ${f.path} (+${f.added} -${f.removed})`).join("\n")}`);
    const tracked = list.filter((f) => f.status !== "?").map((f) => f.path);
    let diff = tracked.length && s.head ? ((await tryGit(root, ["diff", "HEAD", "--", ...tracked])) ?? "") : "";
    for (const f of list.filter((x) => x.status === "?" || (!s.head && x.status === "A")).slice(0, 10)) {
      const t = await readText(f.full);
      if (typeof t === "string") diff += `\nNew file ${f.path}:\n${t.slice(0, 4000)}\n`;
    }
    parts.push(`Diff:\n${cut(diff, 24_000)}`);
  } else {
    const remote = s.remote;
    const def = await defaultBranch(root, remote);
    const range = def ? `${def.ref}..HEAD` : "HEAD~5..HEAD";
    const log = (await tryGit(root, ["log", "--reverse", "--format=- %s%n%b", range])) ?? "";
    const stat = (await tryGit(root, ["diff", "--stat", def ? `${def.ref}...HEAD` : "HEAD~1"])) ?? "";
    const diff = (await tryGit(root, ["diff", def ? `${def.ref}...HEAD` : "HEAD~1"])) ?? "";
    parts.push(`Branch ${s.branch ?? "?"} into ${def?.name ?? "?"}`);
    parts.push(`Commits:\n${cut(log, 6000)}`);
    parts.push(`Files:\n${cut(stat, 4000)}`);
    parts.push(`Diff:\n${cut(diff, 18_000)}`);
  }
  if (recent) parts.push(`Recent commit subjects in this repository, for style:\n${recent}`);
  return { text: parts.join("\n\n"), root, branch: s.branch, base: s.defaultBranch };
}

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n[cut: ${s.length - n} more characters]` : s);
