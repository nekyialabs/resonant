import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { tmp, writeSession, writeSubagent } from "./helpers.ts";

// Subagents: what the saved transcript says about each one (agent-facts), the live task list
// (agent-tasks), how the page shows them (transcript + agents), and a background agent end to
// end with the stand-in Claude Code: it starts, the server tracks it, it reports back, and
// Claude answers on its own; Stop ends one.
process.env.RESONANT_CLAUDE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-claude", "claude.mjs");

const { agentFacts } = await import("../server/agent-facts.ts");
const { parseNotification } = await import("../server/task-notification.ts");
const { AgentTasks } = await import("../server/agent-tasks.ts");
const { Transcript, toBlocks } = await import("../web/src/transcript.ts");
const { agentView, clock } = await import("../web/src/agents.ts");

const SESSION = "44444444-4444-4444-8444-444444444444";
const PROJECT = "C--work-agents-facts";
let n = 0;
const at = (s: number) => `2026-11-27T10:00:${String(s).padStart(2, "0")}Z`;
const line = (type: string, content: unknown, extra: object = {}) => ({
  type,
  uuid: `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
  sessionId: SESSION,
  timestamp: at(n),
  message: { role: type, content },
  ...extra,
});
const REPORT = "**One real issue.** Challenges never expire.";
const ask = line("user", "look at reconnects and passkeys");
const calls = line("assistant", [
  { type: "tool_use", id: "toolu_fg", name: "Agent", input: { description: "Map the reconnect code", prompt: "Find it", subagent_type: "Explore" } },
  { type: "tool_use", id: "toolu_bg", name: "Agent", input: { description: "Review passkeys", prompt: "Review it", subagent_type: "security-reviewer" } },
]);
const launched = line("user", [{ type: "tool_result", tool_use_id: "toolu_bg", content: "Async agent launched successfully.\nagentId: abg (internal ID)" }], {
  toolUseResult: { isAsync: true, status: "async_launched", agentId: "abg", description: "Review passkeys", resolvedModel: "claude-sonnet-5-5" },
});
const done = line("user", [{ type: "tool_result", tool_use_id: "toolu_fg", content: [{ type: "text", text: "Three places." }] }], {
  toolUseResult: { status: "completed", agentId: "afg", agentType: "Explore", resolvedModel: "claude-haiku-5-5", totalToolUseCount: 4, totalDurationMs: 38_400, totalTokens: 41_250, content: [{ type: "text", text: "Three places." }] },
});
const reply = line("assistant", [{ type: "text", text: "Found it. Waiting on the reviewer." }]);
const NOTE = `<task-notification>\n<task-id>abg</task-id>\n<tool-use-id>toolu_bg</tool-use-id>\n<status>completed</status>\n<summary>Agent "Review passkeys" finished</summary>\n<result>${REPORT}</result>\n<usage><subagent_tokens>58824</subagent_tokens><tool_uses>3</tool_uses><duration_ms>94000</duration_ms></usage>\n</task-notification>`;
const queued = { type: "queue-operation", operation: "enqueue", timestamp: at(++n), sessionId: SESSION, content: NOTE };
const attached = { type: "attachment", uuid: `att-${++n}`, timestamp: at(n), sessionId: SESSION, attachment: { type: "queued_command", prompt: NOTE } };
const answer = line("assistant", [{ type: "text", text: "The reviewer found one issue." }]);
writeSession(PROJECT, SESSION, [ask, calls, launched, done, reply, queued, attached, answer]);
writeSubagent(PROJECT, SESSION, "agent-abg", [line("user", "Review it", { isSidechain: true, agentId: "abg" })]);
const subDir = path.join(process.env.CLAUDE_CONFIG_DIR!, "projects", PROJECT, SESSION, "subagents");
fs.writeFileSync(path.join(subDir, "agent-abg.meta.json"), JSON.stringify({ agentType: "security-reviewer", toolUseId: "toolu_bg", requestShape: "background", model: "sonnet" }));

test("the transcript's facts: type, model, background, report, tokens, and when it reported back", async () => {
  const facts = new Map((await agentFacts(SESSION)).map((f) => [f.toolUseId, f]));
  const fg = facts.get("toolu_fg")!;
  assert.equal(fg.type, "Explore");
  assert.equal(fg.model, "claude-haiku-5-5");
  assert.equal(fg.background, undefined);
  assert.equal(fg.report, "Three places.");
  assert.deepEqual([fg.tools, fg.durationMs, fg.tokens], [4, 38_400, 41_250]);
  const bg = facts.get("toolu_bg")!;
  assert.equal(bg.background, true);
  assert.equal(bg.type, "security-reviewer");
  assert.equal(bg.status, "completed");
  assert.equal(bg.report, REPORT);
  assert.deepEqual([bg.tools, bg.durationMs, bg.tokens], [3, 94_000, 58_824]);
  assert.equal(bg.backAt, queued.timestamp, "the first time the notice was written");
  assert.equal(bg.agentId, "abg");
});

test("a notification whose report went another way leaves the report out", () => {
  const n = parseNotification("<task-notification><tool-use-id>t</tool-use-id><status>stopped</status><result>This agent's report was delivered to you as a message.</result></task-notification>");
  assert.equal(n?.status, "stopped");
  assert.equal(n?.report, undefined);
  assert.equal(parseNotification("no notice here"), null);
});

test("saved history: one report, a reported-back line between the turns, and Claude's answer as its own turn", async () => {
  const facts = await agentFacts(SESSION);
  const t = new Transcript();
  t.setAgentFacts(facts);
  // What the Agent SDK's history gives: no queue entries, attachments or toolUseResult.
  for (const m of [ask, calls, launched, done, reply, answer]) {
    const { toolUseResult: _r, ...rest } = m as Record<string, unknown>;
    t.add({ ...rest, parent_tool_use_id: null }, false);
  }
  t.flushAgentBacks();
  const kinds = t.items.map((i) => i.kind);
  assert.deepEqual(kinds, ["user", "tool", "tool", "assistant", "agent_back", "assistant"]);
  const blocks = toBlocks(t.items, false);
  assert.deepEqual(
    blocks.map((b) => (b.kind === "item" ? b.item.kind : b.kind)),
    ["user", "work", "answer", "agent_back", "answer"],
    "the line starts a turn of its own, so the first reply isn't folded away",
  );
  const [fg, bg] = t.items.filter((i) => i.kind === "tool") as import("../web/src/transcript.ts").ToolItem[];
  const vf = agentView(fg, null, false);
  assert.equal(vf.state, "done");
  assert.equal(vf.report, "Three places.");
  assert.equal(vf.model, "haiku");
  const vb = agentView(bg, null, false);
  assert.equal(vb.state, "done");
  assert.equal(vb.background, true);
  assert.equal(vb.report, REPORT, "the notification's report, not the launch note");
  assert.equal(vb.type, "security-reviewer");
  assert.equal(clock(vb.durationMs!), "1:34");
});

test("a background agent counts as running only while its task does", () => {
  const t = new Transcript();
  t.add({ type: "assistant", uuid: "x1", message: { content: [{ type: "tool_use", id: "toolu_live", name: "Agent", input: { description: "Check", prompt: "p" } }] } }, true);
  t.add({ type: "user", uuid: "x2", message: { content: [{ type: "tool_result", tool_use_id: "toolu_live", content: "Async agent launched successfully." }] }, tool_use_result: { isAsync: true, status: "async_launched", agentId: "alive" } }, true);
  const tool = t.items.find((i) => i.kind === "tool") as import("../web/src/transcript.ts").ToolItem;
  const task = { taskId: "alive", toolUseId: "toolu_live", description: "Check", type: "Explore", background: true, status: "running" as const, startedAt: 0, endedAt: null, tokens: 0, tools: 2, lastTool: "Read", summary: null, parentTaskId: null };
  const v = agentView(tool, task, false);
  assert.equal(v.state, "running");
  assert.equal(v.report, null);
  assert.equal(v.now, "Using Read");
  assert.equal(agentView(tool, { ...task, status: "stopped", endedAt: 5000 }, false).state, "stopped");
  assert.equal(agentView(tool, null, false).state, "done", "an old launch with no word since isn't shown as still going");
});

test("the task list follows start, progress, the move to the background and the end", () => {
  const tasks = new AgentTasks();
  const ev = (subtype: string, extra: object) => ({ type: "system", subtype, task_id: "t1", session_id: "s", uuid: "u", ...extra });
  assert.equal(tasks.note(ev("task_started", { task_type: "local_bash", description: "npm test" })), false, "shells aren't agents");
  assert.equal(tasks.note(ev("task_started", { task_type: "local_agent", tool_use_id: "toolu_1", description: "Map it", subagent_type: "Explore" }), 1000), true);
  tasks.note(ev("task_progress", { usage: { total_tokens: 900, tool_uses: 2, duration_ms: 10 }, last_tool_name: "Grep" }));
  tasks.note(ev("task_updated", { patch: { is_backgrounded: true } }));
  let [t] = tasks.list();
  assert.deepEqual([t.status, t.tools, t.tokens, t.lastTool, t.background, t.type], ["running", 2, 900, "Grep", true, "Explore"]);
  assert.equal(tasks.running.length, 1);
  tasks.note(ev("task_notification", { status: "completed", usage: { total_tokens: 1200, tool_uses: 3, duration_ms: 20 } }), 5000);
  [t] = tasks.list();
  assert.deepEqual([t.status, t.tools, t.endedAt], ["completed", 3, 5000]);
  assert.equal(tasks.running.length, 0);
  assert.equal(tasks.note(ev("task_started", { task_type: "local_agent", ambient: true })), false, "housekeeping tasks stay out");
});

// ---- end to end, with the stand-in Claude Code ----

const express = (await import("express")).default;
const auth = await import("../server/auth.ts");
const { WebSocketServer, WebSocket } = await import("ws");
const { Hub } = await import("../server/hub.ts");

const work = path.join(tmp, "agents-work");
fs.mkdirSync(work, { recursive: true });
const hub = new Hub();
const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
wss.on("connection", (ws) => hub.attach(ws));
await new Promise((resolve) => wss.once("listening", resolve));
const wsUrl = `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`;
const app = express();
app.use(express.json());
void auth;
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
after(() => {
  hub.shutdown();
  wss.close();
  server.close();
});

type Msg = { type: string; [key: string]: unknown };
async function page() {
  const ws = new WebSocket(wsUrl);
  const seen: Msg[] = [];
  const waiters: { match: (m: Msg) => boolean; resolve: (m: Msg) => void }[] = [];
  ws.on("message", (raw) => {
    const m = JSON.parse(String(raw)) as Msg;
    seen.push(m);
    for (const w of [...waiters]) if (w.match(m)) (waiters.splice(waiters.indexOf(w), 1), w.resolve(m));
  });
  await new Promise((resolve) => ws.once("open", resolve));
  after(() => ws.close());
  let from = 0;
  return {
    send: (m: object) => ws.send(JSON.stringify(m)),
    next(match: (m: Msg) => boolean, what: string, ms = 15_000): Promise<Msg> {
      const earlier = seen.slice(from).find(match);
      if (earlier) return Promise.resolve(earlier);
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`Timed out waiting for ${what}. Seen: ${seen.map((s) => s.type).join(", ")}`)), ms);
        waiters.push({ match, resolve: (m) => (clearTimeout(t), resolve(m)) });
      });
    },
    mark: () => void (from = seen.length),
  };
}
type Task = { taskId: string; toolUseId: string; status: string; tools: number; background: boolean };
const agentsWith = (pred: (list: Task[]) => boolean) => (m: Msg) => m.type === "agents" && pred(m.agents as Task[]);
const said = (text: string) => (m: Msg) => {
  const msg = m.message as { type?: string; message?: { content?: { text?: string }[] } };
  return m.type === "sdk" && msg?.type === "assistant" && (msg.message?.content ?? []).some((b) => b.text?.includes(text));
};

test("a background agent: tracked while it works, reports back, and Claude answers on its own", async () => {
  const p = await page();
  p.send({ type: "start", clientRef: "ag-1", cwd: work, text: "background agent for 1 seconds to check the soil" });
  const sid = String((await p.next((m) => m.type === "session_started" && m.clientRef === "ag-1", "session_started")).sessionId);
  const started = await p.next(agentsWith((l) => l.some((t) => t.status === "running")), "a running agent");
  const task = (started.agents as Task[])[0];
  assert.equal(task.background, true);
  await p.next((m) => m.type === "status" && m.status === "idle", "the turn ending while the agent works");
  await p.next(agentsWith((l) => l.some((t) => t.status === "running" && t.tools > 0)), "progress");
  await p.next(agentsWith((l) => l.some((t) => t.status === "completed")), "the agent ending");
  // A turn nobody typed: the session says it's working, then idle again.
  await p.next(said("the soil is fine"), "Claude's own answer to the report");
  await p.next((m) => m.type === "status" && m.status === "running", "working on the report");

  // A page that opens now still gets the list, and the saved facts have the report.
  const late = await page();
  late.send({ type: "subscribe", sessionId: sid });
  const snap = await late.next((m) => m.type === "snapshot", "snapshot");
  assert.equal((snap.agents as Task[])[0]?.status, "completed");
  const facts = (await agentFacts(sid)).find((f) => f.toolUseId === task.toolUseId)!;
  assert.equal(facts.background, true);
  assert.match(facts.report ?? "", /soil is fine/);
  assert.equal(facts.type, "Explore");
});

test("Stop ends one agent and Claude carries on", async () => {
  const p = await page();
  p.send({ type: "start", clientRef: "ag-2", cwd: work, text: "background agent for 30 seconds to water the beds" });
  const sid = String((await p.next((m) => m.type === "session_started" && m.clientRef === "ag-2", "session_started")).sessionId);
  const started = await p.next(agentsWith((l) => l.some((t) => t.status === "running")), "a running agent");
  const task = (started.agents as Task[])[0];
  p.send({ type: "stop_agent", sessionId: sid, taskId: task.taskId });
  await p.next(agentsWith((l) => l.some((t) => t.taskId === task.taskId && t.status === "stopped")), "the agent stopped");
  await p.next(said("stopped before it finished"), "Claude's answer");
});
