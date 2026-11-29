import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { tmp } from "./helpers.ts";

// Git from the page, against real repositories in a temp folder: a bare "origin" and a clone
// with a feature branch, uncommitted changes and a stand-in gh (test/fake-gh.mjs).
const root = fs.realpathSync.native(tmp);
const origin = path.join(root, "git-origin.git");
const work = path.join(root, "git-work");
const ghState = path.join(root, "gh-state.json");
process.env.RESONANT_GH_PATH = path.resolve("test", "fake-gh.mjs");
process.env.FAKE_GH_STATE = ghState;

const { gitStatus, gitChanges, commit, push, pull, createPullRequest, githubPage, toPullRequest, parseStatus, forgetGh, draftMaterial } = await import("../server/git.ts");

const g = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com" } });
const w = (rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(work, rel)), { recursive: true });
  fs.writeFileSync(path.join(work, rel), text);
};

function setup() {
  for (const d of [origin, work]) fs.rmSync(d, { recursive: true, force: true });
  fs.rmSync(ghState, { force: true });
  forgetGh();
  g(root, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  g(root, "clone", "--quiet", origin, work);
  g(work, "config", "user.name", "Test");
  g(work, "config", "user.email", "test@example.com");
  g(work, "config", "commit.gpgsign", "false");
  g(work, "switch", "--quiet", "-c", "main");
  w("README.md", "# Seed shop\n");
  w("src/basket.ts", "export const basket = [];\n");
  w("src/old.ts", "gone soon\n");
  g(work, "add", "-A");
  g(work, "commit", "--quiet", "-m", "First");
  g(work, "push", "--quiet", "-u", "origin", "main");
  g(work, "remote", "set-head", "origin", "main");
  // A remote that looks like GitHub for gh, while fetches and pushes still go to the bare one.
  g(work, "remote", "set-url", "origin", "https://github.com/seed-gardener/seed-shop.git");
  g(work, "config", `url.${origin}.insteadOf`, "https://github.com/seed-gardener/seed-shop.git");
  g(work, "switch", "--quiet", "-c", "checkout-page");
  w("src/checkout.ts", "export function pay() {}\n");
  g(work, "add", "-A");
  g(work, "commit", "--quiet", "-m", "Add checkout");
  // Not committed yet: one changed, one new, one deleted.
  w("src/basket.ts", "export const basket: string[] = [];\nexport const total = 0;\n");
  w("notes/todo.md", "- seeds\n- soil\n");
  fs.rmSync(path.join(work, "src/old.ts"));
}

test("status: branch, base, uncommitted files with line counts, GitHub page, gh", async () => {
  setup();
  const s = await gitStatus(path.join(work, "src"));
  assert.equal(s.repo, true);
  assert.equal(s.root, work);
  assert.equal(s.branch, "checkout-page");
  assert.equal(s.upstream, null);
  assert.equal(s.defaultBranch, "main");
  assert.equal(s.onDefault, false);
  assert.equal(s.aheadOfDefault, 1);
  assert.equal(s.remote, "origin");
  assert.equal(s.web, "https://github.com/seed-gardener/seed-shop");
  assert.equal(s.gh, "ready");
  assert.equal(s.pr, null);
  const byPath = Object.fromEntries(s.files.map((f) => [f.path, f]));
  assert.deepEqual(Object.keys(byPath).sort(), ["notes/todo.md", "src/basket.ts", "src/old.ts"]);
  assert.equal(byPath["src/basket.ts"].status, "M");
  assert.deepEqual([byPath["src/basket.ts"].added, byPath["src/basket.ts"].removed], [2, 1]);
  assert.equal(byPath["notes/todo.md"].status, "?");
  assert.equal(byPath["notes/todo.md"].added, 2);
  assert.equal(byPath["src/old.ts"].status, "D");
  assert.equal(byPath["src/old.ts"].removed, 1);
});

test("a folder outside any repository", async () => {
  const plain = path.join(root, "plain");
  fs.mkdirSync(plain, { recursive: true });
  const s = await gitStatus(plain);
  assert.equal(s.repo, false);
});

test("diff sources: uncommitted starts at the last commit, branch where it left main", async () => {
  setup();
  const u = await gitChanges(work, "uncommitted");
  const names = u.files.map((f) => path.relative(work, f.path).split(path.sep).join("/"));
  assert.deepEqual(names, ["notes/todo.md", "src/basket.ts", "src/old.ts"]);
  const basket = u.files.find((f) => f.path.endsWith("basket.ts"))!;
  assert.equal(basket.original, "export const basket = [];\n");
  assert.match(basket.current!, /total/);
  assert.ok(basket.stamp);
  const todo = u.files.find((f) => f.path.endsWith("todo.md"))!;
  assert.equal(todo.original, null);
  const old = u.files.find((f) => f.path.endsWith("old.ts"))!;
  assert.equal(old.current, null);
  assert.equal(old.original, "gone soon\n");

  const b = await gitChanges(work, "branch");
  assert.equal(b.base, "main");
  const bnames = b.files.map((f) => path.relative(work, f.path).split(path.sep).join("/"));
  assert.deepEqual(bnames, ["notes/todo.md", "src/basket.ts", "src/checkout.ts", "src/old.ts"]);
  assert.equal(b.files.find((f) => f.path.endsWith("checkout.ts"))!.original, null);
});

test("commit only the picked files, on a new branch when asked, leaving the rest", async () => {
  setup();
  await assert.rejects(commit(work, { files: ["src/basket.ts"], message: "  " }), /message/);
  await assert.rejects(commit(work, { files: ["../escape.txt"], message: "x" }), /isn't inside/);
  await assert.rejects(commit(work, { files: ["src/basket.ts"], message: "x", newBranch: "bad..name" }), /isn't a name/);
  await assert.rejects(commit(work, { files: ["src/basket.ts"], message: "x", newBranch: "main" }), /already a branch/);
  const done = await commit(work, { files: ["src/basket.ts", "src/old.ts"], message: "Type the basket\n\nAnd drop old.ts" });
  assert.equal(done.branch, "checkout-page");
  assert.equal(done.files, 2);
  assert.equal(g(work, "log", "-1", "--format=%B").trim(), "Type the basket\n\nAnd drop old.ts");
  assert.deepEqual(g(work, "show", "--name-only", "--format=", "HEAD").trim().split("\n").sort(), ["src/basket.ts", "src/old.ts"]);
  const s = await gitStatus(work);
  assert.deepEqual(s.files.map((f) => f.path), ["notes/todo.md"]);

  const nb = await commit(work, { files: ["notes/todo.md"], message: "Add todo", newBranch: "notes-page" });
  assert.equal(nb.branch, "notes-page");
  assert.equal((await gitStatus(work)).files.length, 0);
});

test("push sets the upstream the first time; pull refuses nothing to track; PR through gh", async () => {
  setup();
  await commit(work, { files: ["src/basket.ts", "src/old.ts", "notes/todo.md"], message: "Basket" });
  await assert.rejects(pull(work), /isn't tracking/);
  await assert.rejects(createPullRequest(work, { title: "Checkout", body: "" }), /Push the branch first/);
  const p = await push(work);
  assert.equal(p.upstream, "origin/checkout-page");
  assert.match(g(origin, "branch", "--list", "checkout-page"), /checkout-page/);
  const s = await gitStatus(work);
  assert.equal(s.upstream, "origin/checkout-page");
  assert.equal(s.ahead, 0);
  assert.equal(s.aheadOfDefault, 2);
  await assert.rejects(createPullRequest(work, { title: "  ", body: "" }), /title/);
  const pr = await createPullRequest(work, { title: "Checkout page", body: "Adds checkout.", draft: true });
  assert.ok("number" in pr);
  assert.equal(pr.number, 57);
  assert.equal(pr.draft, true);
  assert.equal(pr.base, "main");
  assert.deepEqual([pr.checks.pending, pr.checks.passed, pr.checks.failed], [2, 1, 0]);
  const again = await gitStatus(work, { fresh: true });
  assert.equal(again.pr?.url, "https://github.com/seed-gardener/seed-shop/pull/57");
  assert.equal((await pull(work)).branch, "checkout-page");
});

test("gh signed out or a repository off GitHub", async () => {
  setup();
  process.env.FAKE_GH_SIGNED_OUT = "1";
  forgetGh();
  try {
    assert.equal((await gitStatus(work)).gh, "signed-out");
  } finally {
    delete process.env.FAKE_GH_SIGNED_OUT;
    forgetGh();
  }
  g(work, "remote", "set-url", "origin", "git@gitlab.com:seed/shop.git");
  assert.equal((await gitStatus(work)).gh, "not-github");
});

test("draft material lists the picked files and their diff", async () => {
  setup();
  const m = await draftMaterial(work, "commit", ["src/basket.ts", "notes/todo.md"]);
  assert.match(m.text, /M src\/basket.ts \(\+2 -1\)/);
  assert.match(m.text, /\? notes\/todo.md/);
  assert.doesNotMatch(m.text, /old.ts/);
  assert.match(m.text, /export const total/);
  assert.match(m.text, /Recent commit subjects[\s\S]*Add checkout/);
});

test("GitHub pages from remote URLs, checks rolled up, porcelain parsing", () => {
  assert.equal(githubPage("git@github.com:a-b/c.d.git"), "https://github.com/a-b/c.d");
  assert.equal(githubPage("https://token@github.com/a/b"), "https://github.com/a/b");
  assert.equal(githubPage("ssh://git@github.com/a/b.git"), "https://github.com/a/b");
  assert.equal(githubPage("https://gitlab.com/a/b.git"), null);
  const pr = toPullRequest({
    number: 3,
    url: "u",
    state: "OPEN",
    statusCheckRollup: [{ conclusion: "FAILURE", name: "lint" }, { status: "IN_PROGRESS", name: "test" }, { state: "SUCCESS", context: "ci" }, { conclusion: "SKIPPED", name: "x" }],
  });
  assert.deepEqual([pr.checks.failed, pr.checks.pending, pr.checks.passed, pr.checks.skipped], [1, 1, 1, 1]);
  const p = parseStatus(["# branch.oid abcdef1234", "# branch.head feat", "# branch.upstream origin/feat", "# branch.ab +2 -1", "2 R. N... 100644 100644 100644 a b R100 new name.ts", "old name.ts", ""].join("\0"), "/r");
  assert.deepEqual(p.branch, { branch: "feat", head: "abcdef1", upstream: "origin/feat", ahead: 2, behind: 1 });
  assert.deepEqual([p.files[0].path, p.files[0].from, p.files[0].status], ["new name.ts", "old name.ts", "R"]);
});
