import { test } from "node:test";
import assert from "node:assert/strict";

const { groupByMachine, OTHER } = await import("../web/src/sidebarGroups.ts");

const row = (machine: string, cwd: string | null, t: number, home = false) => ({ machine, cwd, lastModified: t, home, id: `${machine}-${cwd}-${t}` });

test("each machine gets a section, in the machine list's order", () => {
  const rows = [row("vps", "/home/ubuntu", 9), row("local", "C:/AI/notes", 8), row("vps", "/home/ubuntu", 7)];
  const groups = groupByMachine(rows, ["local", "vps"], "local");
  assert.deepEqual(
    groups.map((g) => [g.machine, g.count]),
    [
      ["local", 1],
      ["vps", 2],
    ],
  );
  // The same path on two machines stays two folders; this machine's keep the bare path as key.
  assert.equal(groups[0].folders[0].key, "C:/AI/notes");
  assert.equal(groups[1].folders[0].key, "vps:/home/ubuntu");
});

test("home sessions come out of their folder and sit first", () => {
  const rows = [row("vps", "/home/ubuntu", 9), row("vps", "/home/ubuntu", 8, true), row("vps", "/home/ubuntu", 7)];
  const [g] = groupByMachine(rows, ["vps"], "local");
  assert.equal(g.home.length, 1);
  assert.equal(g.folders[0].list.length, 2);
  assert.equal(g.count, 3);
});

test("one-off folders and no-folder sessions gather in Other folders", () => {
  const rows = [
    row("local", "C:/a/serene-jennings", 9),
    row("local", "C:/AI/notes", 8),
    row("local", null, 7),
    row("local", "C:/AI/notes", 6),
    row("local", "C:/a/sad-sutherland", 5),
  ];
  const [g] = groupByMachine(rows, ["local"], "local");
  assert.deepEqual(
    g.folders.map((f) => f.cwd),
    ["C:/AI/notes"],
  );
  assert.ok(g.other);
  assert.equal(g.other.key, `local${OTHER}`);
  assert.deepEqual(
    g.other.list.map((r) => r.lastModified),
    [9, 7, 5],
  );
});

test("a single one-off folder stays a folder", () => {
  const rows = [row("local", "C:/garden-app", 9), row("local", "C:/greenhouse", 8), row("local", "C:/greenhouse", 7)];
  const [g] = groupByMachine(rows, ["local"], "local");
  assert.equal(g.other, null);
  assert.equal(g.folders.length, 2);
});

test("a machine with nothing open still gets its (empty) section", () => {
  const groups = groupByMachine([row("local", "C:/x", 1)], ["local", "vps"], "local");
  assert.equal(groups[1].count, 0);
});

test("worktree sessions sit in their repository's folder", () => {
  const rows = [
    { ...row("local", "C:/AI/clod/.claude/worktrees/tidy-basket-1", 9), worktree: { main: "C:/AI/clod" } },
    { ...row("local", "C:/AI/clod/.claude/worktrees/tidy-basket-2", 8), worktree: { main: "C:/AI/clod" } },
    row("local", "C:/AI/clod", 7),
    row("local", "C:/AI/notes", 6),
    row("local", "C:/AI/notes", 5),
  ];
  const [g] = groupByMachine(rows, ["local"], "local");
  assert.deepEqual(
    g.folders.map((f) => [f.cwd, f.list.length]),
    [
      ["C:/AI/clod", 3],
      ["C:/AI/notes", 2],
    ],
  );
  assert.equal(g.other, null);
});
