import { test, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { writeSession, writeSubagent } from "./helpers.ts";

// The ready-made message feed (server/feed.ts): rows an app draws as they are, from saved
// history (feed-routes.ts, page by page) and from live events (feed-live.ts).

const { toRows, FEED_VERSION, OUTPUT_CHARS } = await import("../server/feed.ts");
const { LiveFeed } = await import("../server/feed-live.ts");
const { Transcript } = await import("../server/transcript-items.ts");
const { registerFeed } = await import("../server/feed-routes.ts");
const auth = await import("../server/auth.ts");
const express = (await import("express")).default;

const SESSION = "44444444-4444-4444-8444-444444444444";
const PROJECT = "C--work-feed";
const CWD = "C:\\work\\feed";
let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
// Claude Code chains saved messages by parentUuid: the main thread and each subagent its own chain.
const chains = new Map<string, string | null>();
const line = (type: "user" | "assistant", content: unknown, extra: { agentId?: string } & object = {}) => ({
  type,
  ...chained(extra.agentId ?? "main"),
  sessionId: SESSION,
  cwd: CWD,
  timestamp: `2026-12-20T10:${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}Z`,
  message: { role: type, content, ...(type === "assistant" ? { id: `msg_${n}`, model: "claude-opus-5-5" } : {}) },
  ...extra,
});
function chained(chain: string) {
  const id = uuid();
  const parentUuid = chains.get(chain) ?? null;
  chains.set(chain, id);
  return { uuid: id, parentUuid };
}
const tool = (id: string, name: string, input: object) => ({ type: "tool_use", id, name, input });
const result = (id: string, content: unknown, isError = false) => ({ type: "tool_result", tool_use_id: id, content, ...(isError ? { is_error: true } : {}) });

const FILE_ID = "0123456789abcdef01234567";
const VOICE = [
  "A voice message (0:12).",
  "What Resonant heard: someone talking calmly, birds behind",
  "Words (Whisper base, en): the tomatoes are in",
  "Saved on this machine at /data/chat-audio/0123456789ab.m4a.",
].join("\n");

// One turn of everything a conversation can hold.
const conversation = [
  line("user", [
    { type: "text", text: "Wren, how is the garden?" },
    { type: "document", title: "note.m4a · heard", source: { type: "text", media_type: "text/plain", data: VOICE } },
  ]),
  line("assistant", [{ type: "thinking", thinking: "They want a garden update.\nCheck the notes first." }]),
  line("assistant", [tool("toolu_bash", "Bash", { command: "ls garden\necho done", description: "List the garden notes" })]),
  line("user", [result("toolu_bash", "x".repeat(OUTPUT_CHARS + 50))]),
  line("assistant", [tool("toolu_fail", "Read", { file_path: `${CWD}\\missing.md` })]),
  line("user", [result("toolu_fail", "File does not exist.", true)]),
  line("assistant", [tool("toolu_plan", "TodoWrite", { todos: [{ content: "Water the beans", status: "in_progress" }] })]),
  line("user", [result("toolu_plan", "Todos have been modified")]),
  line("assistant", [tool("toolu_send", "mcp__resonant__send_file", { path: "photo.png", note: "This morning" })]),
  line("user", [
    result(
      "toolu_send",
      `Sent photo.png (1 KB) to the person.\n[resonant-file] ${JSON.stringify({ id: FILE_ID, name: "photo.png", mime: "image/png", bytes: 1234 })}`,
    ),
  ]),
  line("assistant", [
    tool("toolu_art", "mcp__resonant__artifact", { id: "garden-plan", title: "Garden plan", type: "markdown", mode: "keep", content: "# Plan" }),
  ]),
  line("user", [result("toolu_art", "Kept.")]),
  line("assistant", [tool("toolu_react", "mcp__resonant__react", { emoji: "🌱" })]),
  line("user", [result("toolu_react", "Reacted.")]),
  line("assistant", [
    tool("toolu_q", "AskUserQuestion", {
      questions: [{ question: "Which bed next?", header: "Bed", multiSelect: false, options: [{ label: "North" }, { label: "South" }] }],
    }),
  ]),
  line("user", [result("toolu_q", 'User has answered your questions: "Which bed next?"="South"')]),
  line("assistant", [tool("toolu_agent", "Agent", { description: "Check the weather", prompt: "Will it rain tomorrow?", subagent_type: "Explore" })]),
  line("user", [result("toolu_agent", "No rain until Friday.")]),
  line("assistant", [{ type: "text", text: "The garden is doing well." }]),
];
writeSession(PROJECT, SESSION, conversation);
const sub = { isSidechain: true, agentId: "abc123" };
writeSubagent(PROJECT, SESSION, "agent-abc123", [
  line("user", "Will it rain tomorrow?", sub),
  line("assistant", [tool("toolu_sub", "WebSearch", { query: "rain tomorrow" })], sub),
  line("user", [result("toolu_sub", "Dry")], sub),
  line("assistant", [{ type: "text", text: "No rain until Friday." }], sub),
]);

const rowsOf = (messages: object[], subagents: object[] = []) => {
  const t = new Transcript();
  for (const m of messages) t.add(m, false);
  for (const m of subagents) t.add(m, false);
  return toRows(t.items);
};

test("each kind of message becomes one row, tool calls folded to a line", () => {
  const rows = rowsOf(conversation);
  const kinds = rows.map((r) => r.kind);
  assert.deepEqual(kinds, ["you", "thinking", "tool", "tool", "plan", "file", "artifact", "question", "tool", "agent"]);

  const you = rows[0] as Extract<(typeof rows)[number], { kind: "you" }>;
  assert.equal(you.text, "Wren, how is the garden?");
  assert.equal(you.uuid, conversation[0].uuid);
  assert.deepEqual(you.heard, [
    {
      name: "note.m4a",
      summary: "someone talking calmly, birds behind",
      ok: true,
      voice: true,
      seconds: 12,
      words: [{ at: null, text: "the tomatoes are in" }],
      path: "/chat-audio/0123456789ab.m4a",
    },
  ]);

  const thinking = rows[1] as Extract<(typeof rows)[number], { kind: "thinking" }>;
  assert.equal(thinking.line, "They want a garden update.");

  const bash = rows[2] as Extract<(typeof rows)[number], { kind: "tool" }>;
  assert.equal(bash.summary, "ls garden");
  assert.equal(bash.state, "done");
  assert.equal(bash.output!.length, OUTPUT_CHARS);
  assert.equal(bash.cut, true);
  assert.equal((rows[3] as { state: string }).state, "failed");

  assert.deepEqual((rows[4] as { todos: unknown }).todos, [{ content: "Water the beans", status: "in_progress" }]);
  const file = rows[5] as Extract<(typeof rows)[number], { kind: "file" }>;
  assert.deepEqual(
    { name: file.name, fileKind: file.fileKind, path: file.path, voice: file.voice, note: file.note },
    { name: "photo.png", fileKind: "image", path: `/sent/${FILE_ID}/photo.png`, voice: false, note: "This morning" },
  );
  assert.deepEqual((rows[6] as { artifactId: string; mode: string }).artifactId, "garden-plan");
  const q = rows[7] as Extract<(typeof rows)[number], { kind: "question" }>;
  assert.equal(q.questions[0].question, "Which bed next?");
  assert.match(q.answer!, /South/);

  const reply = rows[9] as Extract<(typeof rows)[number], { kind: "agent" }>;
  assert.equal(reply.text, "The garden is doing well.");
  assert.equal(reply.modelName, "Opus 5.5");
  // Every row after the prompt belongs to its turn.
  assert.ok(rows.every((r) => r.turn === you.id));
});

test("an agent's row counts its steps and carries its report", () => {
  const subagents = [
    { ...line("user", "Will it rain tomorrow?", sub), parent_tool_use_id: "toolu_agent" },
    { ...line("assistant", [tool("toolu_sub2", "WebSearch", { query: "rain" })], sub), parent_tool_use_id: "toolu_agent" },
  ];
  const rows = rowsOf(conversation, subagents);
  const agent = rows.find((r) => r.kind === "tool" && r.toolId === "toolu_agent") as Extract<(typeof rows)[number], { kind: "tool" }>;
  assert.equal(agent.agent?.type, "Explore");
  assert.equal(agent.agent?.state, "done");
  assert.equal(agent.agent?.steps, 1);
  assert.equal(agent.output, "No rain until Friday.");
  // The subagent's own steps stay folded in it.
  assert.ok(!rows.some((r) => r.kind === "tool" && r.toolId === "toolu_sub2"));
});

// The route, with a stand-in for the hub: nothing running, no background picture.
const app = express();
app.use(express.json());
app.post("/api/login", (req, res) => {
  auth.setSessionCookie(req, res);
  res.json({ ok: true });
});
const hub = { registry: { get: () => undefined }, backdrops: { get: () => null } };
registerFeed(app, hub as never);
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());
const cookie = (await fetch(`${base}/api/login`, { method: "POST" })).headers.get("set-cookie")!.split(";")[0]!;
const get = (p: string) => fetch(base + p, { headers: { cookie } });

test("the history needs a login and a real session", async () => {
  assert.equal((await fetch(`${base}/api/sessions/${SESSION}/feed`)).status, 401);
  assert.equal((await get(`/api/sessions/not-a-session/feed`)).status, 404);
  assert.equal((await get(`/api/sessions/${SESSION}/feed?before=-1`)).status, 400);
});

test("the newest page holds the rows, the subagent's steps folded in", async () => {
  const page = await (await get(`/api/sessions/${SESSION}/feed`)).json();
  assert.equal(page.v, FEED_VERSION);
  assert.equal(page.total, conversation.length);
  assert.equal(page.from, 0);
  assert.equal(page.more, false);
  assert.equal(page.busy, false);
  assert.equal(page.backdrop, null);
  assert.deepEqual(page.reactions, {});
  assert.equal(page.rows.at(-1).text, "The garden is doing well.");
  const agent = page.rows.find((r: { toolId?: string }) => r.toolId === "toolu_agent");
  assert.equal(agent.agent.steps, 1);
});

test("earlier pages follow on from `from`, with the same ids for the same messages", async () => {
  const all = await (await get(`/api/sessions/${SESSION}/feed`)).json();
  const last = await (await get(`/api/sessions/${SESSION}/feed?limit=4`)).json();
  assert.equal(last.from, conversation.length - 4);
  assert.equal(last.more, true);
  const earlier = await (await get(`/api/sessions/${SESSION}/feed?limit=100&before=${last.from}`)).json();
  assert.equal(earlier.from, 0);
  assert.equal(earlier.more, false);
  const ids = (p: { rows: { id: string }[] }) => p.rows.map((r) => r.id);
  // Together the two pages are the whole conversation; a tool call cut from its result shows as running.
  for (const id of [...ids(earlier), ...ids(last)]) assert.ok(ids(all).includes(id), id);
  assert.equal(new Set([...ids(earlier), ...ids(last)]).size, ids(earlier).length + ids(last).length);
});

test("live: the prompt, the reply as it streams, a tool waiting on the person, and the end", () => {
  const feed = new LiveFeed();
  const prompt = {
    type: "user",
    local: true,
    uuid: uuid(),
    timestamp: new Date().toISOString(),
    message: { role: "user", content: "water the beans" },
    parent_tool_use_id: null,
  };
  const first = feed.take({ type: "sdk", sessionId: SESSION, message: prompt })!;
  assert.equal(first.rows![0].kind, "you");
  assert.equal(first.rows![0].id, `${prompt.uuid}:u`);

  const stream = (event: object) => feed.take({ type: "sdk", sessionId: SESSION, message: { type: "stream_event", event, parent_tool_use_id: null } });
  assert.deepEqual(stream({ type: "message_start" }), { v: FEED_VERSION, draft: { reset: true } });
  assert.deepEqual(stream({ type: "content_block_delta", delta: { type: "text_delta", text: "On it" } }), { v: FEED_VERSION, draft: { append: "On it" } });

  const call = {
    type: "assistant",
    uuid: uuid(),
    message: { id: "msg_live", model: "claude-opus-5-5", content: [tool("toolu_live", "Bash", { command: "water --beans" })] },
    parent_tool_use_id: null,
  };
  const running = feed.take({ type: "sdk", sessionId: SESSION, message: call })!;
  assert.deepEqual(running.draft, { reset: true });
  assert.deepEqual(
    running.rows!.map((r) => [r.kind, (r as { state?: string }).state]),
    [["tool", "running"]],
  );

  const request = { requestId: "req-1", toolName: "Bash", input: {}, title: null, reason: null, toolUseId: "toolu_live" };
  const waiting = feed.take({ type: "permission_request", sessionId: SESSION, request })!;
  assert.deepEqual(
    waiting.rows!.map((r) => [(r as { state?: string }).state, (r as { ask?: string }).ask]),
    [["waiting", "req-1"]],
  );
  const resolved = feed.take({ type: "permission_resolved", sessionId: SESSION, requestId: "req-1" })!;
  assert.equal((resolved.rows![0] as { state: string }).state, "running");

  const done = feed.take({
    type: "sdk",
    sessionId: SESSION,
    message: { type: "user", uuid: uuid(), message: { role: "user", content: [result("toolu_live", "watered")] }, parent_tool_use_id: null },
  })!;
  assert.equal(done.rows![0].id, "t:toolu_live");
  assert.equal((done.rows![0] as { state: string }).state, "done");

  const end = feed.take({ type: "sdk", sessionId: SESSION, message: { type: "result", subtype: "success", uuid: uuid(), duration_ms: 4200 } })!;
  assert.equal(end.rows![0].kind, "end");
  assert.deepEqual(end.draft, { reset: true });

  // Nothing new: nothing sent.
  assert.equal(feed.take({ type: "backdrop", sessionId: SESSION, backdrop: null }), null);
  // A page joining now gets the whole turn.
  assert.deepEqual(
    feed.all().rows!.map((r) => r.kind),
    ["you", "tool", "end"],
  );

  // Regenerate drops the turn.
  const dropped = feed.take({ type: "rewound", sessionId: SESSION })!;
  assert.deepEqual(dropped.removed!.sort(), [`${prompt.uuid}:u`, "t:toolu_live", end.rows![0].id].sort());
  assert.deepEqual(feed.all().rows, []);
});

test("live: a background agent that ends reports back", () => {
  const prompt = { type: "user", local: true, uuid: uuid(), message: { role: "user", content: "check the weather" }, parent_tool_use_id: null };
  const call = {
    type: "assistant",
    uuid: uuid(),
    message: { id: "msg_bg", content: [tool("toolu_bg", "Agent", { description: "Weather", prompt: "Rain?", run_in_background: true })] },
    parent_tool_use_id: null,
  };
  const launched = {
    type: "user",
    uuid: uuid(),
    message: { role: "user", content: [result("toolu_bg", "Async agent launched successfully.")] },
    parent_tool_use_id: null,
  };
  const task = {
    taskId: "task-1",
    toolUseId: "toolu_bg",
    description: "Weather",
    type: null,
    background: true,
    startedAt: 1,
    endedAt: null,
    tokens: 0,
    tools: 0,
    lastTool: null,
    summary: null,
    parentTaskId: null,
  };
  const feed = new LiveFeed({ turnMessages: [prompt, call, launched], status: "idle", permissions: [], agents: [{ ...task, status: "running" }] });
  const back = feed.take({ type: "agents", sessionId: SESSION, agents: [{ ...task, status: "completed", endedAt: 2 }] })!;
  const row = back.rows!.find((r) => r.kind === "agent_back") as { toolId: string; status: string } | undefined;
  assert.deepEqual([row?.toolId, row?.status], ["toolu_bg", "completed"]);
});

test("live: a socket that joins mid-reply gets the words so far", () => {
  const said = (event: object) => ({ type: "stream_event", event, parent_tool_use_id: null });
  const words = (text: string) => said({ type: "content_block_delta", delta: { type: "text_delta", text } });
  const live = (feed: InstanceType<typeof LiveFeed>, message: object) => feed.take({ type: "sdk", sessionId: SESSION, message });

  // Already following when it was written, and started from the turn so far: the same words.
  const following = new LiveFeed();
  for (const m of [said({ type: "message_start" }), words("The beans "), words("are fine")]) live(following, m);
  const joined = new LiveFeed({
    turnMessages: [said({ type: "message_start" }), words("The beans "), words("are fine")],
    status: "running",
    permissions: [],
    agents: [],
  });
  for (const feed of [following, joined]) assert.deepEqual(feed.all().draft, { reset: true, append: "The beans are fine" });

  // Its row is here: nothing is left half-written.
  const reply = {
    type: "assistant",
    uuid: uuid(),
    message: { id: "msg_whole", content: [{ type: "text", text: "The beans are fine." }] },
    parent_tool_use_id: null,
  };
  assert.deepEqual(live(following, reply)!.draft, { reset: true });
  assert.deepEqual(following.all().draft, { reset: true });
});

test("the files the page shares with the server import nothing from Node or a package", async () => {
  const fs = await import("node:fs");
  for (const file of ["server/transcript-items.ts", "server/agent-view.ts", "server/sent-ref.ts"]) {
    const imports = [...fs.readFileSync(file, "utf8").matchAll(/^import(?: type)? [^;]*? from "([^"]+)";/gm)].map((m) => m[1]);
    for (const from of imports) assert.match(from, /^\.\/[\w-]+\.js$/, `${file} imports ${from}`);
  }
});
