import { test } from "node:test";
import assert from "node:assert/strict";

// Turns nobody typed in the chat (a routine at night, Claude Code's own wake-up, a background
// task's notice) each open a turn of their own, instead of folding into the turn before.
const { Transcript, toBlocks } = await import("../web/src/transcript.ts");
const { exportParts, toMarkdown } = await import("../web/src/exportSession.ts");

let n = 0;
const reply = (id: string, text: string, extra: Record<string, unknown> = {}, timestamp = "2026-11-28T04:30:05Z") => ({
  type: "assistant",
  uuid: `a${n++}`,
  timestamp,
  message: { id, role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text }] },
  ...extra,
});
const toolCall = (id: string, toolId: string) => ({
  type: "assistant",
  uuid: `a${n++}`,
  message: { id, role: "assistant", content: [{ type: "tool_use", id: toolId, name: "Bash", input: { command: "date" } }] },
});
const toolResult = (toolId: string) => ({ type: "user", uuid: `r${n++}`, message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: "ok" }] } });
const prompt = (text: string, extra: Record<string, unknown> = {}) => ({ type: "user", uuid: `u${n++}`, timestamp: "2026-11-28T03:00:00Z", message: { role: "user", content: text }, ...extra });
const answers = (t: InstanceType<typeof Transcript>) =>
  toBlocks(t.items, false).flatMap((b) => (b.kind === "answer" ? [b.item.text] : []));

test("saved history: replies with no prompt between them are separate turns", () => {
  const t = new Transcript();
  t.add(prompt("Good night"), false);
  t.add(reply("m1", "Night, love.", {}, "2026-11-27T23:41:00Z"), false);
  // 3am: the prompt is one the chat never shows (Claude Code kept it to itself).
  t.add({ ...toolCall("m2", "t1"), timestamp: "2026-11-28T03:00:01Z" }, false);
  t.add(toolResult("t1"), false);
  t.add(reply("m3", "3am: you're asleep.", {}, "2026-11-28T03:00:09Z"), false);
  // 4:30, the same.
  t.add(reply("m4", "4:30: still quiet.", {}, "2026-11-28T04:30:05Z"), false);
  assert.deepEqual(
    t.items.map((i) => i.kind),
    ["user", "assistant", "wake", "tool", "assistant", "wake", "assistant"],
  );
  assert.deepEqual(answers(t), ["Night, love.", "3am: you're asleep.", "4:30: still quiet."]);
  const wake = t.items[2];
  assert.ok(wake.kind === "wake" && wake.source === "unseen" && !wake.prompt);
});

test("a tool's result in between keeps it one turn", () => {
  const t = new Transcript();
  t.add(prompt("Check the date"), false);
  t.add(toolCall("m1", "t1"), false);
  t.add(toolResult("t1"), false);
  t.add(reply("m2", "It's Saturday."), false);
  assert.equal(t.items.some((i) => i.kind === "wake"), false);
  // Several blocks of one message (Claude Code saves each block on its own line) are one reply.
  const t2 = new Transcript();
  t2.add(prompt("Hi"), false);
  t2.add(reply("m1", "Part one"), false);
  t2.add(reply("m1", "Part two"), false);
  assert.equal(t2.items.some((i) => i.kind === "wake"), false);
  // Claude Code going on inside a turn with no tool result (a long reply, a web search): a new
  // message moments later is still the same turn.
  const t3 = new Transcript();
  t3.add(prompt("Look it up"), false);
  t3.add(reply("m1", "Searching", {}, "2026-11-28T09:00:00Z"), false);
  t3.add(reply("m2", "Found it", {}, "2026-11-28T09:00:20Z"), false);
  assert.equal(t3.items.some((i) => i.kind === "wake"), false);
});

test("live: a turn after the last one ended gets its own wake line", () => {
  const t = new Transcript();
  t.add({ type: "user", local: true, uuid: "e1", message: { role: "user", content: "Hi" } }, true);
  // The SDK's replay of our own prompt: already shown, so nothing new.
  t.add({ type: "user", uuid: "e1-replay", message: { role: "user", content: "Hi" } }, true);
  t.add(reply("m1", "Hello"), true);
  t.add({ type: "result", subtype: "success", duration_ms: 1200 }, true);
  assert.equal(t.items.some((i) => i.kind === "wake"), false);
  // Claude Code's own scheduled wake-up: its prompt is replayed, with no echo of ours before it.
  t.add({ type: "user", uuid: "cron1", message: { role: "user", content: "Check on Robin" } }, true);
  t.add(reply("m2", "She's asleep. Writing a note for the morning."), true);
  t.add({ type: "result", subtype: "success", duration_ms: 3000 }, true);
  const wake = t.items.find((i) => i.kind === "wake");
  assert.ok(wake?.kind === "wake" && wake.source === "unseen" && wake.prompt === "Check on Robin");
  assert.deepEqual(answers(t), ["Hello", "She's asleep. Writing a note for the morning."]);
});

test("Resonant's routines show as wake lines, not as the person's message", () => {
  const t = new Transcript();
  t.add(prompt('[Resonant · "Night wake" · scheduled run]\n\nLook in on Robin. If they are asleep, leave a note.'), false);
  t.add(reply("m1", "Left a note."), false);
  const [wake] = t.items;
  assert.ok(wake.kind === "wake");
  assert.equal(wake.source, "routine");
  assert.equal(wake.name, "Night wake");
  assert.equal(wake.why, "scheduled run");
  assert.equal(wake.prompt, "Look in on Robin. If they are asleep, leave a note.");
  assert.equal(t.items.some((i) => i.kind === "user"), false);
  // Live, from the echo, the same; the SDK's replay doesn't add a second.
  const live = new Transcript();
  live.add({ type: "user", local: true, uuid: "e1", message: { role: "user", content: '[Resonant · "Morning" · watcher: away 6h]\n\nSay good morning.' } }, true);
  live.add({ type: "user", uuid: "e1b", message: { role: "user", content: '[Resonant · "Morning" · watcher: away 6h]\n\nSay good morning.' } }, true);
  live.add(reply("m1", "Good morning."), true);
  assert.deepEqual(live.items.map((i) => i.kind), ["wake", "assistant"]);
  // A turn that starts from a routine can be regenerated: it's the last turn's start.
  assert.equal(live.dropLastTurn(), true);
  assert.equal(live.items.length, 0);
});

test("a background task's notice and a slash command say what started the turn", () => {
  const t = new Transcript();
  t.add(prompt("Run the build in the background"), false);
  t.add(reply("m1", "Started it."), false);
  t.add(prompt("<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Background command \"npm run build\" completed</summary>\n</task-notification>"), false);
  t.add(reply("m2", "The build passed."), false);
  t.add(prompt("<command-name>/review</command-name>\n<command-message>review</command-message>\n<command-args>the login page</command-args>"), false);
  t.add(reply("m3", "Looks fine."), false);
  const wakes = t.items.filter((i) => i.kind === "wake");
  assert.equal(wakes.length, 2);
  assert.ok(wakes[0].kind === "wake" && wakes[0].source === "task" && wakes[0].name === 'Background command "npm run build" completed');
  assert.ok(wakes[1].kind === "wake" && wakes[1].source === "command" && wakes[1].name === "/review" && wakes[1].prompt === "the login page");
  assert.deepEqual(answers(t), ["Started it.", "The build passed.", "Looks fine."]);
});

test("no wake line where the turn is already open: compaction, a background agent, a steered message", () => {
  const t = new Transcript();
  t.add(prompt("Long task"), false);
  t.add(reply("m1", "Working"), false);
  t.add({ type: "user", uuid: "cs", isCompactSummary: true, message: { role: "user", content: "This session is being continued from a previous conversation..." } }, false);
  t.add(reply("m2", "Carrying on"), false);
  assert.equal(t.items.some((i) => i.kind === "wake"), false);
});

test("exports name the wake and keep its prompt", () => {
  const t = new Transcript();
  t.add(prompt('[Resonant · "Night wake" · scheduled run]\n\nLook in on Robin.'), false);
  t.add(reply("m1", "Left a note."), false);
  const meta = { title: "Night", cwd: null, agent: "Wren", verb: () => "Ran" };
  assert.deepEqual(exportParts(t.items, meta)[0], { kind: "wake", title: "Night wake · scheduled run", text: "Look in on Robin.", at: Date.parse("2026-11-28T03:00:00Z") });
  assert.match(toMarkdown(t.items, meta), /### Night wake · scheduled run · .*\n\n> Look in on Robin\./);
});

test("a turn with several replies shows each one, with its work folded above it", () => {
  const t = new Transcript();
  t.add(prompt("Tidy the journal"), false);
  t.add(toolCall("m1", "t1"), false);
  t.add(toolResult("t1"), false);
  t.add(reply("m2", "Found three entries to merge."), false);
  t.add(toolCall("m3", "t2"), false);
  t.add(toolResult("t2"), false);
  t.add(toolCall("m4", "t3"), false);
  t.add(toolResult("t3"), false);
  t.add(reply("m5", "Merged. All tidy."), false);
  const shapes = (blocks: ReturnType<typeof toBlocks>) =>
    blocks.map((b) => (b.kind === "work" ? `work:${b.items.length}` : b.kind === "answer" ? `answer:${b.item.text}` : b.item.kind));
  assert.deepEqual(shapes(toBlocks(t.items, false)), ["user", "work:1", "answer:Found three entries to merge.", "work:2", "answer:Merged. All tidy."]);
  // "Final reply only" keeps just the last reply.
  assert.deepEqual(shapes(toBlocks(t.items, false, { toolCalls: "final" })), ["user", "answer:Merged. All tidy."]);
  // While the turn runs, it stays open in order.
  assert.deepEqual(shapes(toBlocks(t.items, true)), ["user", "work:5"]);
});
