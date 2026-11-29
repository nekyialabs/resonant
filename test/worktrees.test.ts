import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { tmp } from "./helpers.ts";

// Worktrees (SOTA chunk 8) against a real repository in a temp folder.
const root = fs.realpathSync.native(tmp);
const repo = path.join(root, "wt-repo");

const { createWorktree, worktreeState, listWorktrees, mergeBack, removeWorktree, tryChanges, worktreeTag, slugify, nameFromPrompt, recordFor, tryGroup, forgetRecords } = await import("../server/worktrees.ts");
const { gitStatus } = await import("../server/git.ts");

const env = { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com" };
const g = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env });
const put = (dir: string, rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};

function setup() {
  fs.rmSync(repo, { recursive: true, force: true });
  fs.rmSync(path.join(process.env.DATA_DIR!, "worktrees.json"), { force: true });
  fs.mkdirSync(process.env.DATA_DIR!, { recursive: true });
  forgetRecords();
  g(root, "init", "--quiet", "--initial-branch=main", repo);
  g(repo, "config", "commit.gpgsign", "false");
  // Resonant's own git calls (a merge commit) need a name: a CI runner has none.
  g(repo, "config", "user.name", "T");
  g(repo, "config", "user.email", "t@example.com");
  put(repo, "README.md", "# Seed shop\n");
  put(repo, "src/basket.ts", "export const basket = [];\n");
  g(repo, "add", "-A");
  g(repo, "commit", "--quiet", "-m", "First");
}

test("names: slugs for branches and folders", () => {
  assert.equal(slugify("Fix the login redirect!"), "fix-the-login-redirect");
  assert.equal(slugify("resonant/Tidy Basket"), "tidy-basket");
  assert.equal(slugify("Café crème"), "cafe-creme");
  assert.equal(slugify("!!!"), "work");
  assert.ok(slugify("a really long name that goes on and on past the limit of forty").length <= 40);
  assert.equal(nameFromPrompt("Make the basket typed and add a total please"), "make-the-basket-typed-and");
});

test("create: a worktree in .claude/worktrees on resonant/<name>, kept out of git status", async () => {
  setup();
  const rec = await createWorktree(path.join(repo, "src"), { name: "Typed basket", prompt: "Make the basket typed" });
  assert.equal(rec.path, path.join(repo, ".claude", "worktrees", "typed-basket"));
  assert.equal(rec.branch, "resonant/typed-basket");
  assert.equal(rec.base, "main");
  assert.equal(rec.main, repo);
  assert.ok(fs.existsSync(path.join(rec.path, "src", "basket.ts")));
  assert.equal(g(rec.path, "symbolic-ref", "--short", "HEAD").trim(), "resonant/typed-basket");
  // The main folder's status doesn't list the worktree folder.
  assert.equal(g(repo, "status", "--porcelain").trim(), "");
  assert.equal((await gitStatus(repo)).files.length, 0);
  // A second with the same name gets -2; the row tag names the repository.
  const again = await createWorktree(repo, { name: "typed basket" });
  assert.equal(again.branch, "resonant/typed-basket-2");
  assert.deepEqual(worktreeTag(rec.path), { main: repo, name: "typed-basket", branch: "resonant/typed-basket", clod: true });
  // One Claude Code made itself is recognised by its folder.
  assert.deepEqual(worktreeTag(path.join(repo, ".claude", "worktrees", "brave-otter")), { main: repo, name: "brave-otter", clod: false, gone: true });
  assert.equal(worktreeTag(repo), null);
});

test("create: refuses a folder outside git, and a repository with no commits", async () => {
  const plain = path.join(root, "wt-plain");
  fs.mkdirSync(plain, { recursive: true });
  await assert.rejects(createWorktree(plain, { name: "x" }), /isn't in a git repository/);
  const empty = path.join(root, "wt-empty");
  fs.rmSync(empty, { recursive: true, force: true });
  g(root, "init", "--quiet", empty);
  await assert.rejects(createWorktree(empty, { name: "x" }), /no commits yet/);
});

test("state, merge back (fast-forward), and remove with the branch", async () => {
  setup();
  const rec = await createWorktree(repo, { name: "total" });
  put(rec.path, "src/basket.ts", "export const basket: string[] = [];\nexport const total = 0;\n");
  let st = await worktreeState(rec.path);
  assert.equal(st.dirty, 1);
  await assert.rejects(mergeBack(rec.path), /Commit the 1 file/);
  g(rec.path, "commit", "--quiet", "-am", "Add a total");
  st = await worktreeState(rec.path);
  assert.deepEqual([st.commits, st.toMerge, st.dirty, st.merged], [1, 1, 0, false]);

  const done = await mergeBack(rec.path);
  assert.equal(done.how, "fast-forward");
  assert.equal(done.into, repo);
  assert.match(fs.readFileSync(path.join(repo, "src", "basket.ts"), "utf8"), /total/);
  st = await worktreeState(rec.path);
  assert.equal(st.merged, true);
  await assert.rejects(mergeBack(rec.path), /Nothing here that main doesn't have/);

  const list = await listWorktrees(repo);
  assert.equal(list.worktrees.length, 1);
  const gone = await removeWorktree(rec.path);
  assert.equal(gone.branchDeleted, true);
  assert.ok(!fs.existsSync(rec.path));
  assert.equal(g(repo, "branch", "--list", "resonant/total").trim(), "");
  assert.equal(recordFor(rec.path), null);
});

test("merge back: a merge commit when main moved on; a conflict is undone and named", async () => {
  setup();
  const a = await createWorktree(repo, { name: "readme" });
  put(a.path, "src/new.ts", "export const fresh = true;\n");
  g(a.path, "add", "-A");
  g(a.path, "commit", "--quiet", "-m", "New file");
  put(repo, "README.md", "# Seed shop\n\nNow with seeds.\n");
  g(repo, "commit", "--quiet", "-am", "Main moves on");
  const done = await mergeBack(a.path);
  assert.equal(done.how, "merge");
  assert.ok(fs.existsSync(path.join(repo, "src", "new.ts")));

  const b = await createWorktree(repo, { name: "clash" });
  put(b.path, "README.md", "# Seed shop\n\nFrom the worktree.\n");
  g(b.path, "commit", "--quiet", "-am", "Worktree readme");
  put(repo, "README.md", "# Seed shop\n\nFrom main.\n");
  g(repo, "commit", "--quiet", "-am", "Main readme");
  await assert.rejects(mergeBack(b.path), /README\.md.*conflict/s);
  // Undone: main is clean and not mid-merge.
  assert.equal(g(repo, "status", "--porcelain").trim(), "");
  assert.ok(!fs.existsSync(path.join(repo, ".git", "MERGE_HEAD")));

  // Uncommitted changes in the main folder stop a merge before it starts.
  const c = await createWorktree(repo, { name: "later" });
  put(c.path, "src/later.ts", "x\n");
  g(c.path, "add", "-A");
  g(c.path, "commit", "--quiet", "-m", "Later");
  put(repo, "src/basket.ts", "changed in main\n");
  await assert.rejects(mergeBack(c.path), /aren't committed/);
});

test("remove: refuses files not committed unless forced; keeps an unmerged branch", async () => {
  setup();
  const rec = await createWorktree(repo, { name: "draft" });
  put(rec.path, "notes.md", "half done\n");
  await assert.rejects(removeWorktree(rec.path), /1 file isn't committed/);
  g(rec.path, "add", "-A");
  g(rec.path, "commit", "--quiet", "-m", "Notes");
  put(rec.path, "more.md", "more\n");
  const gone = await removeWorktree(rec.path, { force: true });
  assert.equal(gone.branchDeleted, false);
  assert.equal(g(repo, "branch", "--list", "resonant/draft").trim(), "resonant/draft");
  // A worktree whose folder vanished is tidied up.
  const lost = await createWorktree(repo, { name: "lost" });
  fs.rmSync(lost.path, { recursive: true, force: true });
  assert.equal((await worktreeState(lost.path)).gone, true);
  const tidy = await removeWorktree(lost.path);
  assert.equal(tidy.branchDeleted, true);
});

test("tries: one group, what each changed since it started, new files counted", async () => {
  setup();
  const t1 = await createWorktree(repo, { name: "total-1", prompt: "Add a total", try: { group: "g1", index: 1, of: 2, label: "Opus · High" } });
  const t2 = await createWorktree(repo, { name: "total-2", prompt: "Add a total", try: { group: "g1", index: 2, of: 2, label: "Sonnet" } });
  put(t1.path, "src/basket.ts", "export const basket = [];\nexport const total = 0;\n");
  g(t1.path, "commit", "--quiet", "-am", "Total");
  put(t1.path, "src/total.test.ts", "a\nb\nc\n");
  put(t2.path, "README.md", "");
  const c1 = await tryChanges(t1);
  assert.deepEqual(
    c1.files.map((f) => [f.path, f.status, f.added, f.removed]),
    [
      ["src/basket.ts", "M", 1, 0],
      ["src/total.test.ts", "A", 3, 0],
    ],
  );
  const c2 = await tryChanges(t2);
  assert.deepEqual(c2.files.map((f) => [f.path, f.removed]), [["README.md", 1]]);
  assert.deepEqual(tryGroup("g1").map((r) => r.try?.label), ["Opus · High", "Sonnet"]);
  assert.equal(worktreeTag(t2.path)?.try?.index, 2);
});
