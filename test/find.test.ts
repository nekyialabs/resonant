import { test } from "node:test";
import assert from "node:assert/strict";

// Find in this conversation: what it searches (folded work and rows included), which folded
// turn and row each match sits in, and how Markdown reads.

const { findEntries, findMatches, plainMarkdown, countIn, fold } = await import("../web/src/find.ts");
type Item = import("../web/src/transcript.ts").Item;

const tool = (key: string, name: string, input: Record<string, unknown>, out: string, isError = false): Item => ({
  kind: "tool",
  key,
  id: `toolu_${key}`,
  name,
  input,
  result: { text: out, isError },
  children: [],
});

/** One finished turn: a prompt, a thought, two steps, the reply. Then a second prompt. */
const items: Item[] = [
  { kind: "user", key: "u1", text: "Why are the south beds dry?", images: [], uuid: "u-1" },
  { kind: "thinking", key: "th", text: "Look at the sensor log first.\nThe south bed reads low every afternoon." },
  tool("t1", "Bash", { command: "npm test -- water" }, "PASS src/water.test.ts\n  ✓ picks the bed dry the longest"),
  tool("t2", "Read", { file_path: "/p/src/beds.ts" }, "export const south = { moisture: 21 };"),
  { kind: "assistant", key: "a1", text: "The **south** beds get the [afternoon sun](https://example.com/sun).", uuid: "a-1" },
  { kind: "result", key: "r1", ok: true, text: "", durationMs: 4000 },
  { kind: "user", key: "u2", text: "Thanks, water the South bed then.", images: [], uuid: "u-2" },
];
const opts = { busy: false, cwd: "/p" };

test("Markdown is searched as it reads", () => {
  assert.equal(plainMarkdown("The **south** beds get the [afternoon sun](https://x.y/sun)."), "The south beds get the afternoon sun.");
  assert.equal(plainMarkdown("## Plan\n\n> a `driestBed` call, *only* once"), "Plan\n\na driestBed call, only once");
  assert.equal(plainMarkdown("```ts\nconst a = 1;\n```"), "\nconst a = 1;\n");
  // Underscores inside names stay.
  assert.equal(plainMarkdown("snake_case_name"), "snake_case_name");
});

test("case doesn't matter, and matches don't overlap", () => {
  assert.equal(countIn("South south SOUTH", fold("south")), 3);
  assert.equal(countIn("aaaa", "aa"), 2);
  assert.equal(countIn("anything", ""), 0);
});

test("matches inside a turn's folded work say which turn and row to open", () => {
  const entries = findEntries(items, opts);
  // In the Bash output only: the turn's work group opens, and the row does too.
  const [bash] = findMatches(entries, "longest");
  assert.equal(bash.entry.key, "t1");
  assert.ok(bash.entry.group, "sits in a folded turn");
  assert.equal(bash.inBody, true);
  // In the row's own label (the command): only the turn opens.
  const [label] = findMatches(entries, "water");
  assert.equal(label.entry.key, "t1");
  assert.equal(label.inBody, false);
  // A Read's output.
  const [read] = findMatches(entries, "moisture: 21");
  assert.equal(read.entry.key, "t2");
  assert.equal(read.inBody, true);
  // The thought: its first line shows on the row; the rest only when it's opened.
  const thought = findMatches(entries, "afternoon").filter((m) => m.entry.key === "th");
  assert.deepEqual(thought.map((m) => m.inBody), [true]);
  const first = findMatches(entries, "sensor log").filter((m) => m.entry.key === "th");
  assert.deepEqual(first.map((m) => [m.nth, m.inBody]), [[0, false], [1, true]]);
});

test("in reading order, prompts and replies unfolded", () => {
  const ms = findMatches(findEntries(items, opts), "south");
  assert.deepEqual(
    ms.map((m) => m.entry.key),
    ["u1", "th", "t2", "a1", "u2"],
  );
  const reply = ms.find((m) => m.entry.key === "a1")!;
  assert.equal(reply.entry.group, null);
  // The link's address isn't text on the page.
  assert.equal(findMatches(findEntries(items, opts), "example.com").length, 0);
  // Nothing to look for, nothing found.
  assert.equal(findMatches(findEntries(items, opts), "   ").length, 0);
});

test("what the conversation hides isn't found", () => {
  // Thinking hidden in this session.
  assert.equal(findMatches(findEntries(items, { ...opts, hideThinking: true }), "sensor log").length, 0);
  // "Hide successful steps": the passing Bash and Read aren't shown.
  assert.equal(findMatches(findEntries(items, { ...opts, toolCalls: "failed" }), "longest").length, 0);
  // But a step that failed is.
  const failed = [...items.slice(0, 2), tool("t1", "Bash", { command: "npm test" }, "FAIL: the bed is too dry", true), ...items.slice(3)];
  assert.equal(findMatches(findEntries(failed, { ...opts, toolCalls: "failed" }), "too dry").length, 1);
});

test("the turn still running isn't folded", () => {
  const live = items.slice(0, 4);
  const [m] = findMatches(findEntries(live, { ...opts, busy: true }), "longest");
  assert.equal(m.entry.group, null);
  assert.equal(m.inBody, true);
});
