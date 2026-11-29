import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp, writeSession } from "./helpers.ts";

const { sessionChanges, revertFile } = await import("../server/changes.ts");

// A session that edited three files in a real folder: one where Claude Code saved the
// file's earlier version, one from an older version where Resonant has to work backwards,
// and one the session created.
const SESSION = "55555555-5555-4555-8555-555555555555";
const work = path.join(tmp, "work");
const f = (p: string) => path.join(work, p);
const before = "a\nb\nc\n";
const now = "a\nB!\nc\n";
const older = "one\r\ntwo\r\n";
const olderNow = "one\r\nTWO\r\n";

function setup() {
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  fs.writeFileSync(f("saved.txt"), now);
  fs.writeFileSync(f("older.txt"), olderNow);
  fs.writeFileSync(f("new.md"), "# hi\n");
  let n = 0;
  const at = () => `2026-11-26T10:00:${String(++n).padStart(2, "0")}Z`;
  const call = (id: string, name: string, input: object) => ({ type: "assistant", uuid: `a${id}`, timestamp: at(), message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] } });
  const result = (id: string, text: string, toolUseResult?: object) => ({ type: "user", uuid: `r${id}`, timestamp: at(), message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text }] }, ...(toolUseResult ? { toolUseResult } : {}) });
  writeSession("C--work-changes", SESSION, [
    call("e1", "Edit", { file_path: f("saved.txt"), old_string: "b\n", new_string: "B!\n" }),
    result("e1", "updated", { originalFile: before }),
    call("e2", "Edit", { file_path: f("older.txt"), old_string: "two", new_string: "TWO" }),
    result("e2", "updated"),
    call("e3", "Write", { file_path: f("new.md"), content: "# hi\n" }),
    result("e3", `File created successfully at: ${f("new.md")}`),
    call("e4", "Edit", { file_path: f("saved.txt"), old_string: "zzz", new_string: "y" }),
    { ...result("e4", "String not found"), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "e4", content: "String not found", is_error: true }] } },
  ]);
}

test("each changed file comes back with its version from before the session", async () => {
  setup();
  const files = await sessionChanges(SESSION);
  const by = (name: string) => files.find((x) => x.path.endsWith(name))!;
  assert.equal(files.length, 3);
  assert.equal(by("saved.txt").original, before);
  assert.equal(by("saved.txt").edits, 1, "the failed edit doesn't count");
  assert.equal(by("older.txt").original, older, "worked out backwards, CRLF and all");
  assert.equal(by("new.md").original, null, "created by the session");
  assert.ok(files.every((x) => x.known && !x.drifted));
});

test("revert puts files back, deletes created ones, and checks for later changes", async () => {
  setup();
  for (const name of ["saved.txt", "older.txt", "new.md"]) assert.deepEqual(await revertFile(SESSION, f(name), false), { ok: true });
  assert.equal(fs.readFileSync(f("saved.txt"), "utf8"), before);
  assert.equal(fs.readFileSync(f("older.txt"), "utf8"), older);
  assert.equal(fs.existsSync(f("new.md")), false);

  setup();
  fs.writeFileSync(f("saved.txt"), now + "someone else\n");
  const r = await revertFile(SESSION, f("saved.txt"), false);
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.drifted, true);
  assert.equal(fs.readFileSync(f("saved.txt"), "utf8"), now + "someone else\n", "nothing written without force");
  assert.deepEqual(await revertFile(SESSION, f("saved.txt"), true), { ok: true });
  assert.equal(fs.readFileSync(f("saved.txt"), "utf8"), before);
});

test("files the session didn't change can't be reverted", async () => {
  setup();
  const r = await revertFile(SESSION, f("other.txt"), true);
  assert.equal(r.ok, false);
});

test("a growing transcript is read from where it left off, and a rewritten one from the top", async () => {
  setup();
  const file = path.join(process.env.CLAUDE_CONFIG_DIR!, "projects", "C--work-changes", `${SESSION}.jsonl`);
  assert.equal((await sessionChanges(SESSION)).length, 3);
  // Claude writes another file: half a line first, then the rest.
  fs.writeFileSync(f("more.txt"), "x\n");
  const use = JSON.stringify({ type: "assistant", uuid: "a9", timestamp: "2026-11-26T10:01:00Z", message: { role: "assistant", content: [{ type: "tool_use", id: "e9", name: "Write", input: { file_path: f("more.txt"), content: "x\n" } }] } });
  const res = JSON.stringify({ type: "user", uuid: "r9", timestamp: "2026-11-26T10:01:01Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "e9", content: "File created successfully" }] } });
  fs.appendFileSync(file, use + "\n" + res.slice(0, 40));
  const mid = await sessionChanges(SESSION);
  assert.equal(mid.length, 4, "the new call counts before its result arrives");
  fs.appendFileSync(file, res.slice(40) + "\n");
  const after = await sessionChanges(SESSION);
  assert.equal(after.length, 4);
  assert.equal(after.find((x) => x.path.endsWith("more.txt"))!.original, null, "its result was read once complete");
  // A different, shorter transcript under the same name starts over.
  setup();
  assert.equal((await sessionChanges(SESSION)).length, 3);
});

test("last turn: only what changed since the person's last message, from where it stood then", async () => {
  setup();
  const file = path.join(process.env.CLAUDE_CONFIG_DIR!, "projects", "C--work-changes", `${SESSION}.jsonl`);
  const later = "one\r\nTHREE\r\n";
  fs.writeFileSync(f("older.txt"), later);
  const lines = [
    { type: "user", uuid: "p2", timestamp: "2026-11-26T10:05:00Z", message: { role: "user", content: "Now make it three" } },
    { type: "assistant", uuid: "a9", timestamp: "2026-11-26T10:05:01Z", message: { role: "assistant", content: [{ type: "tool_use", id: "e9", name: "Edit", input: { file_path: f("older.txt"), old_string: "TWO", new_string: "THREE" } }] } },
    { type: "user", uuid: "r9", timestamp: "2026-11-26T10:05:02Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "e9", content: "updated" }] }, toolUseResult: { originalFile: olderNow } },
  ];
  fs.appendFileSync(file, lines.map((l) => JSON.stringify(l) + "\n").join(""));
  const turn = await sessionChanges(SESSION, { lastTurn: true });
  assert.deepEqual(turn.map((x) => path.basename(x.path)), ["older.txt"]);
  assert.equal(turn[0].original, olderNow);
  assert.equal(turn[0].current, later);
  assert.ok(turn[0].stamp);
  assert.equal((await sessionChanges(SESSION)).length, 3, "the whole session still has all three");
});
