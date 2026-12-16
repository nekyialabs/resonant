import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { writeSession, writeSubagent } from "./helpers.ts";

const { sessionHistory } = await import("../server/sessions.ts");

// A session whose main transcript started two subagents: one Claude Code linked to its
// call in a sidecar file, one from an older version that only shares the prompt.
const SESSION = "33333333-3333-4333-8333-333333333333";
const PROJECT = "C--work-agents";
const CWD = "C:\\work\\agents";
let n = 0;
const line = (type: "user" | "assistant", content: unknown, parentUuid: string | null, extra: object = {}) => ({
  type,
  uuid: `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
  parentUuid,
  sessionId: SESSION,
  cwd: CWD,
  timestamp: `2026-11-26T10:00:${String(n).padStart(2, "0")}Z`,
  message: { role: type, content },
  ...extra,
});

const u1 = line("user", "look around", null);
const a1 = line(
  "assistant",
  [
    { type: "tool_use", id: "toolu_new", name: "Agent", input: { description: "Explore", prompt: "Find the reconnect code" } },
    { type: "tool_use", id: "toolu_old", name: "Task", input: { description: "Old style", prompt: "List the tests" } },
  ],
  u1.uuid,
);
const r1 = line(
  "user",
  [
    { type: "tool_result", tool_use_id: "toolu_new", content: "found it" },
    { type: "tool_result", tool_use_id: "toolu_old", content: "3 tests" },
  ],
  a1.uuid,
);
const a2 = line("assistant", [{ type: "text", text: "Done." }], r1.uuid);
writeSession(PROJECT, SESSION, [u1, a1, r1, a2]);

function agent(name: string, prompt: string, meta: object | null) {
  const s = { agentId: name, isSidechain: true };
  const p = line("user", prompt, null, s);
  const t = line("assistant", [{ type: "tool_use", id: `toolu_${name}_read`, name: "Read", input: { file_path: "C:\\work\\agents\\a.ts" } }], p.uuid, s);
  const r = line("user", [{ type: "tool_result", tool_use_id: `toolu_${name}_read`, content: "1\tline" }], t.uuid, s);
  const d = line("assistant", [{ type: "text", text: `${name} done` }], r.uuid, s);
  writeSubagent(PROJECT, SESSION, `agent-${name}`, [p, t, r, d]);
  if (meta) {
    const dir = path.join(process.env.CLAUDE_CONFIG_DIR!, "projects", PROJECT, SESSION, "subagents");
    fs.writeFileSync(path.join(dir, `agent-${name}.meta.json`), JSON.stringify(meta));
  }
}
agent("aaa111", "Find the reconnect code", { toolUseId: "toolu_new", agentType: "Explore" });
agent("bbb222", "List the tests", null);
agent("ccc333", "Something from a call that isn't loaded", { toolUseId: "toolu_gone" });

test("subagent messages come back linked to the Agent call that started them", async () => {
  const h = await sessionHistory(SESSION, undefined);
  assert.equal(h.messages.length, 4);
  const parents = new Map<string, number>();
  for (const m of h.subagents) parents.set(m.parent_tool_use_id!, (parents.get(m.parent_tool_use_id!) ?? 0) + 1);
  assert.equal(parents.get("toolu_new"), 4, "linked through the sidecar file");
  assert.equal(parents.get("toolu_old"), 4, "linked by matching the prompt");
  assert.equal(parents.has("toolu_gone"), false, "agents whose call isn't loaded are left out");
});

test("asked again, the same history comes back; a line added since shows up", async () => {
  const first = await sessionHistory(SESSION, undefined);
  const again = await sessionHistory(SESSION, undefined);
  assert.deepEqual(again, first);
  const file = path.join(process.env.CLAUDE_CONFIG_DIR!, "projects", PROJECT, `${SESSION}.jsonl`);
  const u2 = line("user", "and the next thing", a2.uuid);
  fs.appendFileSync(file, JSON.stringify(u2) + "\n");
  const after = await sessionHistory(SESSION, undefined);
  assert.equal(after.messages.length, first.messages.length + 1);
  assert.equal(after.messages.at(-1)?.uuid, u2.uuid);
});
