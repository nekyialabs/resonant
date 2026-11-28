import { test } from "node:test";
import assert from "node:assert/strict";
import { Transcript, revOf, type Item } from "../web/src/transcript.ts";

// The timeline redraws a row only when its items are new or were changed in place (revOf), and
// keeps a row's place across a fresh read of the conversation by its key. These check both.

let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
const user = (content: unknown, extra: object = {}) => ({ type: "user", uuid: uuid(), message: { role: "user", content }, ...extra });
const assistant = (id: string, content: unknown[], extra: object = {}) => ({
  type: "assistant",
  uuid: uuid(),
  message: { id, role: "assistant", model: "claude-fake-1", content },
  ...extra,
});
const toolUse = (id: string, name = "Bash", input: object = { command: "npm test" }) => ({ type: "tool_use", id, name, input });
const toolResult = (id: string, text = "ok", extra: object = {}) => user([{ type: "tool_result", tool_use_id: id, content: text }], extra);

function history() {
  return [
    user("Tidy the beds"),
    assistant("m1", [{ type: "text", text: "Looking." }, toolUse("t1")]),
    toolResult("t1"),
    assistant("m2", [toolUse("ag1", "Agent", { description: "Explore", prompt: "Find it" })]),
    assistant("s1", [toolUse("t2", "Read", { file_path: "/a.ts" })], { parent_tool_use_id: "ag1" }),
    toolResult("t2", "export {}", { parent_tool_use_id: "ag1" }),
    toolResult("ag1", "Found it."),
    assistant("m3", [{ type: "text", text: "Done." }]),
    { type: "result", uuid: uuid(), subtype: "success", is_error: false, duration_ms: 1200 },
  ];
}

const keys = (items: Item[]) => items.map((i) => i.key);

test("reading the same conversation again gives every row the same key", () => {
  const lines = history();
  const a = new Transcript();
  const b = new Transcript();
  for (const m of lines) a.add(m, false);
  for (const m of lines) b.add(m, false);
  assert.deepEqual(keys(a.items), keys(b.items));
  assert.equal(new Set(keys(a.items)).size, a.items.length, "keys are unique");
  // Not counters: a row keeps its key when earlier messages are added above it.
  const older = [user("Earlier"), assistant("m0", [{ type: "text", text: "Earlier reply." }])];
  const c = new Transcript();
  for (const m of [...older, ...lines]) c.add(m, false);
  assert.deepEqual(keys(c.items).slice(older.length), keys(a.items));
});

test("lines without an id still get keys of their own", () => {
  const t = new Transcript();
  t.add({ type: "user", message: { role: "user", content: "One" } }, false);
  t.add({ type: "user", message: { role: "user", content: "Two" } }, false);
  t.notice("A note");
  assert.equal(new Set(keys(t.items)).size, 3);
});

test("a tool's result, and a subagent's step, count as a change to the row that shows them", () => {
  const t = new Transcript();
  t.add(user("Go"), true);
  t.add(assistant("m1", [{ type: "text", text: "On it." }, toolUse("t1")]), true);
  const said = t.items.find((i) => i.kind === "assistant")!;
  const tool = t.tool("t1")!;
  assert.equal(revOf(tool), 0);
  t.add(toolResult("t1"), true);
  assert.equal(revOf(tool), 1, "its result came in");
  assert.equal(revOf(said), 0, "the reply above it didn't change");

  // A subagent: its steps, and their results, land under the Agent call.
  t.add(assistant("m2", [toolUse("ag1", "Agent", { description: "Explore", prompt: "Find it" })]), true);
  const agent = t.tool("ag1")!;
  const before = revOf(agent);
  t.add(assistant("s1", [toolUse("t2", "Read", { file_path: "/a.ts" })], { parent_tool_use_id: "ag1" }), true);
  assert.ok(revOf(agent) > before, "a step under it");
  const mid = revOf(agent);
  t.add(toolResult("t2", "export {}", { parent_tool_use_id: "ag1" }), true);
  assert.ok(revOf(agent) > mid, "that step's result");
  // Nested a level deeper, it still reaches the top.
  t.add(assistant("s2", [toolUse("ag2", "Agent", { description: "Deeper", prompt: "Look" })], { parent_tool_use_id: "ag1" }), true);
  const top = revOf(agent);
  t.add(assistant("s3", [toolUse("t3")], { parent_tool_use_id: "ag2" }), true);
  t.add(toolResult("t3", "fine", { parent_tool_use_id: "ag2" }), true);
  assert.ok(revOf(agent) > top);
});

test("what Claude Code saved about an agent, and a compaction finishing, count as changes", () => {
  const t = new Transcript();
  t.add(user("Go"), false);
  t.add(assistant("m1", [toolUse("ag1", "Agent", { description: "Explore", prompt: "Find it" })]), false);
  const agent = t.tool("ag1")!;
  const before = revOf(agent);
  t.setAgentFacts([{ toolUseId: "ag1", type: "Explore" }]);
  assert.ok(revOf(agent) > before);

  t.add({ type: "system", subtype: "status", status: "compacting", uuid: uuid() }, true);
  const compact = t.items.find((i) => i.kind === "compact")!;
  assert.equal(revOf(compact), 0);
  t.add({ type: "system", subtype: "compact_boundary", uuid: uuid(), compact_metadata: { trigger: "manual", pre_tokens: 1000, post_tokens: 100 } }, true);
  assert.equal(t.items.filter((i) => i.kind === "compact").length, 1);
  assert.ok(revOf(compact) > 0);
});

test("reading the conversation again keeps the old objects for messages that didn't change", () => {
  const lines = history();
  const old = new Transcript();
  for (const m of lines) old.add(m, false);
  const again = new Transcript();
  for (const m of [user("Earlier"), ...lines]) again.add(m, false);
  again.keepUnchanged(old);
  const kept = again.items.filter((i) => old.items.includes(i));
  assert.deepEqual(
    kept.map((i) => i.kind),
    ["user", "assistant", "assistant", "result"],
  );
  // Tool calls stay the new transcript's own, so a result that comes in later finds them.
  assert.equal(
    again.items.find((i) => i.kind === "tool"),
    again.tool("t1"),
  );
  assert.notEqual(again.tool("t1"), old.tool("t1"));
  // A message that did change is not kept.
  const edited = new Transcript();
  for (const m of lines.map((m) =>
    m.message && (m.message as { id?: string }).id === "m3" ? { ...m, message: { ...m.message, content: [{ type: "text", text: "Done, edited." }] } } : m,
  ))
    edited.add(m, false);
  edited.keepUnchanged(old);
  const reply = edited.items.filter((i) => i.kind === "assistant").at(-1)!;
  assert.equal(old.items.includes(reply), false);
});
