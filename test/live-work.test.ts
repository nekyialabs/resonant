import { test } from "node:test";
import assert from "node:assert/strict";

// Seeing Claude work as it happens: tool input read while it's still arriving, what runs in
// the background, running clocks, and the "Tool calls in chat" setting.

const { partialJson } = await import("../web/src/live.ts");
const { Transcript, toBlocks } = await import("../web/src/transcript.ts");
const { BackgroundTasks } = await import("../server/background.ts");

test("partial tool input reads as far as it has arrived", () => {
  assert.deepEqual(partialJson(""), {});
  assert.deepEqual(partialJson('{"file_pa'), {});
  assert.deepEqual(partialJson('{"file_path":"src/a.ts"'), { file_path: "src/a.ts" });
  assert.deepEqual(partialJson('{"file_path":"src/a.ts","new_string":"con'), { file_path: "src/a.ts", new_string: "con" });
  assert.deepEqual(partialJson('{"file_path":"src/a.ts","new_'), { file_path: "src/a.ts" });
  assert.deepEqual(partialJson('{"file_path":"src/a.ts","replace_all":'), { file_path: "src/a.ts" });
  assert.deepEqual(partialJson('{"file_path":"src/a.ts","replace_all":tr'), { file_path: "src/a.ts" });
  // A half-written escape doesn't break the string.
  assert.deepEqual(partialJson('{"content":"line one\\nline \\'), { content: "line one\nline " });
  assert.deepEqual(partialJson('{"content":"caf\\u00'), { content: "caf" });
  assert.deepEqual(partialJson('{"edits":[{"old_string":"a","new_string":"b"},{"old_string":"c'), {
    edits: [{ old_string: "a", new_string: "b" }, { old_string: "c" }],
  });
  assert.deepEqual(partialJson('{"a":1}'), { a: 1 });
});

test("as each delta arrives, the input only grows", () => {
  const whole = JSON.stringify({ file_path: "/p/src/water.ts", content: 'export const x = "a\\"b";\n\tdone();\n' });
  let last = "";
  for (let i = 1; i <= whole.length; i++) {
    const got = partialJson(whole.slice(0, i));
    const content = typeof got.content === "string" ? got.content : "";
    assert.ok(content.startsWith(last.slice(0, Math.max(0, last.length - 1))), `at ${i}: ${JSON.stringify(content)} after ${JSON.stringify(last)}`);
    last = content;
  }
  assert.deepEqual(partialJson(whole), JSON.parse(whole));
});

test("background shells: the set replaces, task_started fills in the call, agents stay out", () => {
  const bg = new BackgroundTasks();
  assert.equal(
    bg.note({ type: "system", subtype: "task_started", task_id: "b1", tool_use_id: "toolu_1", description: "Start the dev server", task_type: "local_bash" }),
    false,
  );
  assert.equal(
    bg.note({
      type: "system",
      subtype: "background_tasks_changed",
      tasks: [
        { task_id: "b1", task_type: "local_bash", description: "Start the dev server" },
        { task_id: "a1", task_type: "local_agent", description: "Check the soil", subagent_type: "Explore" },
        { task_id: "m1", task_type: "monitor", description: "Watch the sensors", ambient: true },
      ],
    }),
    true,
  );
  assert.deepEqual(
    bg.list.map((t) => [t.taskId, t.type, t.toolUseId, t.ambient]),
    [
      ["b1", "local_bash", "toolu_1", undefined],
      ["m1", "monitor", undefined, true],
    ],
  );
  const started = bg.list[0].startedAt;
  bg.note({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "b1", task_type: "local_bash", description: "Start the dev server" }] });
  assert.equal(bg.list.length, 1);
  assert.equal(bg.list[0].startedAt, started, "keeps its start when the set is sent again");
  assert.equal(bg.clear(), true);
  assert.deepEqual(bg.list, []);
  assert.equal(bg.note({ type: "assistant" }), false);
});

function turn() {
  const t = new Transcript();
  const at = (s: number) => new Date(Date.UTC(2026, 10, 27, 12, 0, s)).toISOString();
  t.add({ type: "user", uuid: "u1", timestamp: at(0), message: { content: "Water the beds" } }, false);
  t.add(
    {
      type: "assistant",
      uuid: "a1",
      timestamp: at(1),
      message: { content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "/p/beds.ts" } }] },
    },
    false,
  );
  t.add({ type: "user", uuid: "r1", timestamp: at(2), message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } }, false);
  t.add(
    { type: "assistant", uuid: "a2", timestamp: at(3), message: { content: [{ type: "tool_use", id: "t2", name: "Bash", input: { command: "npm test" } }] } },
    false,
  );
  t.add(
    { type: "user", uuid: "r2", timestamp: at(15), message: { content: [{ type: "tool_result", tool_use_id: "t2", content: "1 failed", is_error: true }] } },
    false,
  );
  t.add({ type: "assistant", uuid: "a3", timestamp: at(16), message: { content: [{ type: "text", text: "One test fails; here's why." }] } }, false);
  t.add({ type: "result", subtype: "success", duration_ms: 16000 }, false);
  return t;
}

test("each tool call knows when it started and ended", () => {
  const t = turn();
  const bash = t.tool("t2")!;
  assert.equal(bash.endedAt! - bash.startedAt!, 12_000);
});

test("tool_progress corrects a running tool's start, quietly", () => {
  const t = new Transcript();
  t.add({ type: "assistant", uuid: "a1", message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "sleep 60" } }] } }, true);
  t.progress({ type: "tool_progress", tool_use_id: "t1", elapsed_time_seconds: 42 });
  assert.ok(Math.abs(Date.now() - 42_000 - t.tool("t1")!.startedAt!) < 1000);
  t.progress({ type: "tool_progress", tool_use_id: "nope", elapsed_time_seconds: 1 });
});

test("Tool calls in chat: Show all, Hide successful, Final reply only", () => {
  const t = turn();
  const work = (mode: "all" | "failed" | "final", busy = false) => toBlocks(t.items, busy, { toolCalls: mode }).filter((b) => b.kind === "work");
  assert.deepEqual(
    work("all").map((b) => b.kind === "work" && b.items.map((i) => i.key)),
    [[t.tool("t1")!.key, t.tool("t2")!.key]],
  );
  const failed = work("failed");
  assert.equal(failed.length, 1);
  assert.deepEqual(failed[0].kind === "work" && failed[0].items.map((i) => i.key), [t.tool("t2")!.key]);
  assert.equal(failed[0].kind === "work" && failed[0].hidden, 1);
  assert.deepEqual(work("final"), []);
  // The answer stays in every mode.
  for (const mode of ["all", "failed", "final"] as const) {
    assert.ok(
      toBlocks(t.items, false, { toolCalls: mode }).some((b) => b.kind === "answer"),
      mode,
    );
  }
});

test("Final reply only shows one line for what's happening now while Claude works", () => {
  const t = new Transcript();
  t.add({ type: "user", uuid: "u1", message: { content: "Go" } }, false);
  t.add(
    {
      type: "assistant",
      uuid: "a1",
      message: {
        content: [
          { type: "text", text: "Let me look." },
          { type: "tool_use", id: "t1", name: "Read", input: { file_path: "a" } },
        ],
      },
    },
    false,
  );
  t.add({ type: "user", uuid: "r1", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } }, false);
  t.add({ type: "assistant", uuid: "a2", message: { content: [{ type: "tool_use", id: "t2", name: "Bash", input: { command: "npm test" } }] } }, false);
  const blocks = toBlocks(t.items, true, { toolCalls: "final" });
  const work = blocks.filter((b) => b.kind === "work");
  assert.equal(work.length, 1);
  assert.deepEqual(work[0].kind === "work" && work[0].items.map((i) => i.key), [t.tool("t2")!.key]);
  // Hide successful keeps the running one and the in-between words.
  const quiet = toBlocks(t.items, true, { toolCalls: "failed" }).filter((b) => b.kind === "work");
  assert.deepEqual(quiet[0].kind === "work" && quiet[0].items.map((i) => i.kind), ["assistant", "tool"]);
});
