import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { config } from "./config.js";
import { git, GitError, repoRoot, tryGit } from "./git.js";
import { fileKey } from "./changes.js";
import type { WorktreeTag } from "./protocol.js";

// Parallel work in worktrees (SOTA chunk 8, after T3 Code's "New worktree" and its multi-model
// starts). A worktree is a second checkout of the same repository on its own branch, so two
// sessions on one repo stop sharing one folder and one branch.
//
// Resonant makes them where Claude Code makes its own (its EnterWorktree tool and `claude -w`):
// <repo>/.claude/worktrees/<name>, kept out of `git status` through .git/info/exclude. Branches
// are resonant/<name> (clod/<name> before v4). What Resonant knows about each one (the branch it came from, the commit it started
// at, and which "try" it is) is kept in data/worktrees.json; a worktree Claude made itself is
// still recognised by its folder.

const SLOW_MS = 120_000;
const MAX_NAME = 40;
/** Where Claude Code and Resonant put worktrees, inside the repository's main folder. */
const WORKTREES_DIR = path.join(".claude", "worktrees");
const IN_WORKTREES = /^(.*?)[\\/]\.claude[\\/]worktrees[\\/]([^\\/]+)[\\/]*$/;

export interface TryInfo {
  /** Shared by the sessions started from one prompt. */
  group: string;
  /** 1, 2 or 3. */
  index: number;
  of: number;
  /** What differs between the tries: the model and effort, such as "Opus 4.7 · High". */
  label: string;
}

export interface WorktreeRecord {
  /** The worktree's folder. */
  path: string;
  /** The repository's main folder, which the sidebar groups it under. */
  main: string;
  branch: string;
  /** The branch it started from, which "Merge back" goes into. Null when that was a detached commit. */
  base: string | null;
  /** The commit it started from, for "what changed in this try". */
  baseSha: string;
  createdAt: number;
  /** The first message, shortened, for the compare view's heading. */
  prompt?: string;
  try?: TryInfo;
}


// ---- The record file ----

const file = () => path.join(config.dataDir, "worktrees.json");
let cache: WorktreeRecord[] | null = null;

export function records(): WorktreeRecord[] {
  if (cache) return cache;
  try {
    const raw = JSON.parse(fs.readFileSync(file(), "utf8")) as { worktrees?: unknown };
    cache = Array.isArray(raw.worktrees) ? (raw.worktrees as WorktreeRecord[]).filter((r) => r && typeof r.path === "string" && typeof r.main === "string") : [];
  } catch {
    cache = [];
  }
  return cache;
}

function save(list: WorktreeRecord[]): void {
  const tmp = `${file()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ worktrees: list }, null, 2));
  fs.renameSync(tmp, file());
  cache = list;
}

function remember(rec: WorktreeRecord): void {
  save([...records().filter((r) => fileKey(r.path) !== fileKey(rec.path)), rec]);
}

function forget(dir: string): void {
  save(records().filter((r) => fileKey(r.path) !== fileKey(dir)));
}

export function recordFor(dir: string | null | undefined): WorktreeRecord | null {
  if (!dir) return null;
  const k = fileKey(dir);
  return records().find((r) => fileKey(r.path) === k) ?? null;
}

/** For tests. */
export function forgetRecords(): void {
  cache = null;
}

/**
 * Which repository a session's folder is a worktree of, worked out from its path alone (it runs
 * for every row of the session list, so it reads no git). Null for an ordinary folder.
 */
export function worktreeTag(cwd: string | null | undefined): WorktreeTag | null {
  if (!cwd) return null;
  const rec = recordFor(cwd);
  if (rec) return { main: rec.main, name: path.basename(rec.path), branch: rec.branch, clod: true, ...(rec.try ? { try: rec.try } : {}), ...(fs.existsSync(rec.path) ? {} : { gone: true }) };
  const m = IN_WORKTREES.exec(cwd);
  return m ? { main: m[1], name: m[2], clod: false, ...(fs.existsSync(cwd) ? {} : { gone: true }) } : null;
}

// ---- Names ----

/** "Fix the login redirect!" → "fix-the-login-redirect": safe for a branch and a folder. */
export function slugify(text: string): string {
  const slug = text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/^(resonant|clod)\//, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  let cut = slug;
  if (cut.length > MAX_NAME) {
    cut = cut.slice(0, MAX_NAME);
    const i = cut.lastIndexOf("-");
    if (i > 10) cut = cut.slice(0, i);
  }
  return cut.replace(/-+$/g, "") || "work";
}

/** A name from the message's first few words, when Claude can't suggest one. */
export function nameFromPrompt(prompt: string): string {
  const words = prompt
    .replace(/https?:\/\/\S+/g, " ")
    .split(/\s+/)
    .filter((w) => /[a-z0-9]/i.test(w))
    .slice(0, 5)
    .join(" ");
  return slugify(words || "work");
}

// ---- Making one ----

interface Repo {
  /** The folder git calls the top of the checkout the session is in. */
  top: string;
  /** The main checkout's folder (where .git is), even when `top` is itself a worktree. */
  main: string;
  /** The shared .git folder. */
  common: string;
}

async function repoOf(cwd: string): Promise<Repo> {
  const top = await repoRoot(cwd);
  if (!top) throw new GitError("This folder isn't in a git repository, so it can't have worktrees.", 404);
  const raw = (await git(top, ["rev-parse", "--git-common-dir"])).trim();
  const common = path.resolve(top, raw);
  const main = path.basename(common) === ".git" ? path.dirname(common) : top;
  return { top, main, common };
}

/** Keep .claude/worktrees out of the main checkout's `git status`, as Claude Code does. */
function excludeWorktrees(common: string): void {
  const exclude = path.join(common, "info", "exclude");
  const line = "/.claude/worktrees/";
  try {
    const now = fs.existsSync(exclude) ? fs.readFileSync(exclude, "utf8") : "";
    if (now.split(/\r?\n/).some((l) => l.trim() === line || l.trim() === ".claude/worktrees/" || l.trim() === "/.claude/worktrees")) return;
    fs.mkdirSync(path.dirname(exclude), { recursive: true });
    fs.appendFileSync(exclude, `${now && !now.endsWith("\n") ? "\n" : ""}# Worktrees made by Claude Code and Resonant\n${line}\n`);
  } catch {
    // Not fatal: the folder just shows as not tracked in the main checkout.
  }
}

async function branchExists(root: string, name: string): Promise<boolean> {
  return Boolean(await tryGit(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`]));
}

/**
 * A new worktree beside the session's folder, on a new branch resonant/<name> started from whatever
 * that folder has checked out. Name clashes get -2, -3...
 */
export async function createWorktree(cwd: string, opts: { name: string; prompt?: string; try?: TryInfo }): Promise<WorktreeRecord> {
  const repo = await repoOf(cwd);
  const baseSha = (await tryGit(repo.top, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]))?.trim();
  if (!baseSha) throw new GitError("This repository has no commits yet, so there's nothing for a worktree to start from. Make a first commit, then try again.", 409);
  const base = (await tryGit(repo.top, ["symbolic-ref", "--quiet", "--short", "HEAD"]))?.trim() || null;
  const slug = slugify(opts.name);
  const dir = path.join(repo.main, WORKTREES_DIR);
  // A "resonant" branch of its own would block every resonant/... name.
  const prefix = (await branchExists(repo.main, "resonant")) ? "resonant-" : "resonant/";
  let name = slug;
  for (let n = 2; (await branchExists(repo.main, `${prefix}${name}`)) || fs.existsSync(path.join(dir, name)); n++) name = `${slug}-${n}`;
  const branch = `${prefix}${name}`;
  const where = path.join(dir, name);
  excludeWorktrees(repo.common);
  fs.mkdirSync(dir, { recursive: true });
  await git(repo.main, ["worktree", "add", "--quiet", "-b", branch, where, baseSha], SLOW_MS);
  const rec: WorktreeRecord = {
    path: where,
    main: repo.main,
    branch,
    base,
    baseSha,
    createdAt: Date.now(),
    ...(opts.prompt ? { prompt: opts.prompt.replace(/\s+/g, " ").trim().slice(0, 240) } : {}),
    ...(opts.try ? { try: opts.try } : {}),
  };
  remember(rec);
  return rec;
}

export const newTryGroup = () => crypto.randomBytes(6).toString("hex");

// ---- Where one stands ----

export interface WorktreeState {
  path: string;
  main: string;
  name: string;
  branch: string | null;
  base: string | null;
  /** Commits on this branch since it started. */
  commits: number;
  /** Files changed and not committed. */
  dirty: number;
  /** Commits the base doesn't have yet. */
  toMerge: number;
  /** Everything it did is in the base already. */
  merged: boolean;
  clod: boolean;
  createdAt: number | null;
  try?: TryInfo;
  /** The folder is gone (removed outside Resonant). */
  gone: boolean;
}

function countLines(out: string | null): number {
  return out ? out.split(/\r?\n/).filter(Boolean).length : 0;
}

export async function worktreeState(dir: string, rec = recordFor(dir)): Promise<WorktreeState> {
  const tag = worktreeTag(dir);
  const name = path.basename(dir);
  const main = rec?.main ?? tag?.main ?? path.dirname(dir);
  const out: WorktreeState = {
    path: dir,
    main,
    name,
    branch: rec?.branch ?? null,
    base: rec?.base ?? null,
    commits: 0,
    dirty: 0,
    toMerge: 0,
    merged: false,
    clod: Boolean(rec),
    createdAt: rec?.createdAt ?? null,
    ...(rec?.try ? { try: rec.try } : {}),
    gone: !fs.existsSync(dir),
  };
  if (out.gone) return out;
  out.branch = (await tryGit(dir, ["symbolic-ref", "--quiet", "--short", "HEAD"]))?.trim() || out.branch;
  out.dirty = countLines(await tryGit(dir, ["status", "--porcelain", "--untracked-files=all"]));
  if (!out.base) out.base = await guessBase(main);
  if (rec?.baseSha) out.commits = Number((await tryGit(dir, ["rev-list", "--count", `${rec.baseSha}..HEAD`]))?.trim()) || 0;
  if (out.base && (await branchExists(main, out.base))) {
    out.toMerge = Number((await tryGit(dir, ["rev-list", "--count", `refs/heads/${out.base}..HEAD`]))?.trim()) || 0;
    if (!rec) out.commits = out.toMerge;
    out.merged = out.commits > 0 && out.toMerge === 0;
  }
  return out;
}

/** The branch the main folder has checked out: where a worktree Claude made itself came from. */
async function guessBase(main: string): Promise<string | null> {
  return (await tryGit(main, ["symbolic-ref", "--quiet", "--short", "HEAD"]))?.trim() || null;
}

/** Every worktree of the repository a folder is in, apart from the main folder itself. */
export async function listWorktrees(cwd: string): Promise<{ main: string; worktrees: WorktreeState[] }> {
  const repo = await repoOf(cwd);
  const out = await git(repo.main, ["worktree", "list", "--porcelain"]);
  const dirs: string[] = [];
  for (const block of out.split(/\r?\n\r?\n/)) {
    const line = block.split(/\r?\n/).find((l) => l.startsWith("worktree "));
    if (!line) continue;
    const dir = path.resolve(line.slice("worktree ".length));
    if (fileKey(dir) === fileKey(repo.main) || /\nbare\b/.test(`\n${block}`)) continue;
    dirs.push(dir);
  }
  // Records whose folder vanished still show, so they can be tidied away.
  for (const r of records()) if (fileKey(r.main) === fileKey(repo.main) && !dirs.some((d) => fileKey(d) === fileKey(r.path))) dirs.push(r.path);
  const list = await Promise.all(dirs.map((d) => worktreeState(d)));
  return { main: repo.main, worktrees: list.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)) };
}

// ---- Merging back ----

export interface MergeResult {
  base: string;
  branch: string;
  commits: number;
  how: "fast-forward" | "merge";
  /** Where the base branch is checked out, so its folder's files changed. */
  into: string | null;
}

/**
 * Brings the worktree's commits into the branch it came from. Where that branch is checked out
 * (usually the main folder), git merges there, and only when that folder has nothing uncommitted
 * in the way; where it isn't, only a fast-forward is possible. A conflict is undone and named.
 */
export async function mergeBack(dir: string): Promise<MergeResult> {
  const st = await worktreeState(dir);
  if (st.gone) throw new GitError("This worktree's folder is gone.", 404);
  if (!st.branch) throw new GitError("No branch is checked out in this worktree.");
  if (!st.base) throw new GitError("Resonant doesn't know which branch this worktree came from.");
  if (st.dirty) throw new GitError(`Commit the ${st.dirty} ${st.dirty === 1 ? "file" : "files"} not committed first, or they'd be left behind.`, 409);
  if (!st.toMerge) throw new GitError(`Nothing here that ${st.base} doesn't have.`, 409);
  const repo = await repoOf(dir);
  const into = await checkedOutAt(repo.main, st.base);
  if (into) {
    const inTheWay = await tryGit(into, ["status", "--porcelain", "--untracked-files=no"]);
    if (inTheWay?.trim()) {
      throw new GitError(`${path.basename(into)} has changes on ${st.base} that aren't committed. Commit or put them away there first, then merge.`, 409);
    }
    const ff = (await tryGit(into, ["merge-base", "--is-ancestor", "HEAD", st.branch])) !== null;
    try {
      await git(into, ["merge", "--no-edit", ...(ff ? ["--ff-only"] : []), st.branch], SLOW_MS);
    } catch (err) {
      const conflicts = (await tryGit(into, ["diff", "--name-only", "--diff-filter=U"]))?.trim();
      await tryGit(into, ["merge", "--abort"]);
      if (conflicts) {
        const files = conflicts.split(/\r?\n/);
        throw new GitError(
          `${st.base} changed the same ${files.length === 1 ? "file" : "files"} (${files.slice(0, 4).join(", ")}${files.length > 4 ? ", …" : ""}), so they'd conflict. Nothing was merged. Ask Claude to merge ${st.base} into this branch first, or open a pull request.`,
          409,
        );
      }
      throw err;
    }
    return { base: st.base, branch: st.branch, commits: st.toMerge, how: ff ? "fast-forward" : "merge", into };
  }
  // Not checked out anywhere: move the branch along, which only works without a merge.
  const ff = await tryGit(repo.main, ["merge-base", "--is-ancestor", `refs/heads/${st.base}`, st.branch]);
  if (ff === null) {
    throw new GitError(`${st.base} has moved on since this worktree started, and it isn't checked out anywhere to merge in. Ask Claude to merge ${st.base} into this branch first, or open a pull request.`, 409);
  }
  const old = (await git(repo.main, ["rev-parse", `refs/heads/${st.base}`])).trim();
  const now = (await git(dir, ["rev-parse", "HEAD"])).trim();
  await git(repo.main, ["update-ref", "-m", `resonant: merge ${st.branch}`, `refs/heads/${st.base}`, now, old]);
  return { base: st.base, branch: st.branch, commits: st.toMerge, how: "fast-forward", into: null };
}

async function checkedOutAt(main: string, branch: string): Promise<string | null> {
  const out = await tryGit(main, ["worktree", "list", "--porcelain"]);
  for (const block of (out ?? "").split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/);
    if (lines.includes(`branch refs/heads/${branch}`)) return path.resolve(lines[0].slice("worktree ".length));
  }
  return null;
}

// ---- Removing ----

export interface RemoveResult {
  path: string;
  /** The branch was deleted too (it was merged, or never got a commit). */
  branchDeleted: boolean;
  branch: string | null;
}

/**
 * Removes a worktree's folder. Files not committed go only when `force` says so. Its branch goes
 * with it when everything on it is merged (or it never got a commit); otherwise the branch stays,
 * so nothing committed is lost.
 */
export async function removeWorktree(dir: string, opts: { force?: boolean } = {}): Promise<RemoveResult> {
  const rec = recordFor(dir);
  const st = await worktreeState(dir, rec);
  if (fileKey(st.path) === fileKey(st.main)) throw new GitError("That's the repository's main folder, not a worktree.", 400);
  if (st.gone) {
    await tryGit(st.main, ["worktree", "prune"]);
    const deleted = Boolean(st.branch && rec && st.commits === 0 && (await tryGit(st.main, ["branch", "-D", st.branch])) !== null);
    forget(dir);
    return { path: dir, branchDeleted: deleted, branch: st.branch };
  }
  if (st.dirty && !opts.force) {
    throw new GitError(`${st.dirty} ${st.dirty === 1 ? "file isn't" : "files aren't"} committed in ${st.name}. Removing it loses ${st.dirty === 1 ? "it" : "them"}.`, 409);
  }
  const repo = await repoOf(dir);
  await removeFolder(repo.main, dir, st.dirty > 0);
  let branchDeleted = false;
  if (st.branch && (st.merged || (rec && st.commits === 0))) {
    branchDeleted = (await tryGit(repo.main, ["branch", "-D", st.branch])) !== null;
  }
  forget(dir);
  return { path: dir, branchDeleted, branch: st.branch };
}

/**
 * `git worktree remove`, tried again on Windows: a session closed a moment ago can still hold its
 * folder there while its process exits, and the folder can't be deleted until it lets go. A retry
 * uses --force, as the first try may have deleted some files already; the choice to remove was made.
 */
async function removeFolder(main: string, dir: string, force: boolean) {
  const tries = process.platform === "win32" ? 6 : 1;
  for (let i = 1; ; i++) {
    try {
      await git(main, ["worktree", "remove", ...(force || i > 1 ? ["--force"] : []), dir], SLOW_MS);
      return;
    } catch (e) {
      if (i >= tries) throw e;
      await new Promise((r) => setTimeout(r, 250 * i));
    }
  }
}

// ---- Compare tries ----

export interface TryFile {
  path: string;
  added: number;
  removed: number;
  status: "M" | "A" | "D";
}

/** What one try changed since it started: committed or not, new files included. */
export async function tryChanges(rec: WorktreeRecord): Promise<{ files: TryFile[]; added: number; removed: number }> {
  if (!fs.existsSync(rec.path)) return { files: [], added: 0, removed: 0 };
  const files: TryFile[] = [];
  const numstat = (await tryGit(rec.path, ["diff", "--numstat", "--no-renames", rec.baseSha])) ?? "";
  const names = (await tryGit(rec.path, ["diff", "--name-status", "--no-renames", rec.baseSha])) ?? "";
  const kind = new Map(names.split(/\r?\n/).filter(Boolean).map((l) => [l.slice(2), l[0] as "M" | "A" | "D"]));
  for (const line of numstat.split(/\r?\n/).filter(Boolean)) {
    const [a, r, p] = line.split("\t");
    files.push({ path: p, added: Number(a) || 0, removed: Number(r) || 0, status: kind.get(p) ?? "M" });
  }
  const untracked = (await tryGit(rec.path, ["ls-files", "--others", "--exclude-standard"])) ?? "";
  for (const p of untracked.split(/\r?\n/).filter(Boolean).slice(0, 200)) {
    let added = 0;
    try {
      const st = fs.statSync(path.join(rec.path, p));
      if (st.size < 1_000_000) added = fs.readFileSync(path.join(rec.path, p), "utf8").split("\n").filter((l, i, all) => l || i < all.length - 1).length;
    } catch {
      // unreadable: count it as a file without lines
    }
    files.push({ path: p, added, removed: 0, status: "A" });
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { files, added: files.reduce((n, f) => n + f.added, 0), removed: files.reduce((n, f) => n + f.removed, 0) };
}

export function tryGroup(group: string): WorktreeRecord[] {
  return records()
    .filter((r) => r.try?.group === group)
    .sort((a, b) => (a.try?.index ?? 0) - (b.try?.index ?? 0));
}
