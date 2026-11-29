import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { SESSION_B, tmp, user, writeSession } from "./helpers.ts";

// The live side of Resonant (hub.ts routing pages to sessions, runner.ts driving one session),
// end to end over a real WebSocket, with a stand-in Claude Code (test/fake-claude/claude.mjs)
// in place of the real one: same protocol, scripted answers, nothing signed in or spent.
process.env.RESONANT_CLAUDE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-claude", "claude.mjs");

const { WebSocketServer, WebSocket } = await import("ws");
const { Hub } = await import("../server/hub.ts");
const { sessionEnv } = await import("../server/runner.ts");

const work = path.join(tmp, "work");
fs.mkdirSync(work, { recursive: true });

const hub = new Hub();
const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
wss.on("connection", (ws) => hub.attach(ws));
await new Promise((resolve) => wss.once("listening", resolve));
const url = `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`;
after(() => {
  hub.shutdown();
  wss.close();
});

type Msg = { type: string; [key: string]: unknown };

/** A page: everything the server sent it, and a way to wait for the next thing that matches. */
async function page() {
  const ws = new WebSocket(url);
  const seen: Msg[] = [];
  const waiters: { match: (m: Msg) => boolean; resolve: (m: Msg) => void }[] = [];
  ws.on("message", (raw) => {
    const m = JSON.parse(String(raw)) as Msg;
    seen.push(m);
    for (const w of [...waiters]) {
      if (w.match(m)) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve(m);
      }
    }
  });
  await new Promise((resolve) => ws.once("open", resolve));
  after(() => ws.close());
  let from = 0;
  return {
    seen,
    send: (m: object) => ws.send(JSON.stringify(m)),
    /** The first message from now on that matches (or one already seen since the last mark). */
    next(match: (m: Msg) => boolean, what = "a message", ms = 15_000): Promise<Msg> {
      const earlier = seen.slice(from).find(match);
      if (earlier) return Promise.resolve(earlier);
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`Timed out waiting for ${what}. Seen: ${seen.map((s) => s.type).join(", ")}`)), ms);
        waiters.push({ match, resolve: (m) => (clearTimeout(t), resolve(m)) });
      });
    },
    /** Only look at messages after this point from now on. */
    mark: () => void (from = seen.length),
  };
}

/** The text of an assistant message streamed as "sdk". */
const said = (m: Msg) => {
  if (m.type !== "sdk") return "";
  const msg = m.message as { type?: string; message?: { content?: { type: string; text?: string }[] } };
  if (msg.type !== "assistant") return "";
  return (msg.message?.content ?? []).map((b) => b.text ?? "").join("");
};
const saysText = (text: string) => (m: Msg) => said(m).includes(text);
const isStatus = (status: string) => (m: Msg) => m.type === "status" && m.status === status;

let started = "";

test("a new session starts in a folder and answers", async () => {
  const p = await page();
  p.send({ type: "start", clientRef: "ref-1", cwd: work, text: "hello there" });
  const s = await p.next((m) => m.type === "session_started" && m.clientRef === "ref-1", "session_started");
  started = String(s.sessionId);
  assert.match(started, /^[0-9a-f-]{36}$/);
  await p.next(saysText("You said: hello there"), "the reply");
  await p.next(isStatus("idle"), "idle");
  // Claude Code wrote the conversation down, so it can be listed and resumed later.
  const projects = path.join(process.env.CLAUDE_CONFIG_DIR!, "projects");
  const files = fs.readdirSync(projects, { recursive: true }).map(String);
  assert.ok(files.some((f) => f.endsWith(`${started}.jsonl`)));
});

test("a tool asks first, and Allow lets it run", async () => {
  const p = await page();
  p.send({ type: "subscribe", sessionId: started });
  p.send({ type: "send", sessionId: started, text: "this needs permission" });
  const ask = await p.next((m) => m.type === "permission_request", "permission_request");
  const request = ask.request as { requestId: string; toolName: string; input: { command: string } };
  assert.equal(request.toolName, "Bash");
  assert.equal(request.input.command, "echo hello from the fake");
  await p.next(isStatus("waiting"), "waiting");
  p.send({ type: "permission", sessionId: started, requestId: request.requestId, allow: true });
  await p.next((m) => m.type === "permission_resolved" && m.requestId === request.requestId, "permission_resolved");
  await p.next(saysText("Ran it"), "the tool's result");
  await p.next(isStatus("idle"), "idle");
});

test("Deny tells Claude no", async () => {
  const p = await page();
  p.send({ type: "subscribe", sessionId: started });
  p.send({ type: "send", sessionId: started, text: "permission please" });
  const ask = await p.next((m) => m.type === "permission_request", "permission_request");
  p.send({ type: "permission", sessionId: started, requestId: (ask.request as { requestId: string }).requestId, allow: false });
  await p.next(saysText("didn't run it"), "the refusal");
  await p.next(isStatus("idle"), "idle");
});

test("Allow always offers Claude Code's rule in words, and sends it back where the person chose", async () => {
  const p = await page();
  p.send({ type: "subscribe", sessionId: started });
  p.send({ type: "send", sessionId: started, text: "permission, always" });
  const ask = await p.next((m) => m.type === "permission_request", "permission_request");
  const request = ask.request as { requestId: string; always: { what: string[]; scope: string; scopes: string[] } | null; agent: unknown };
  assert.deepEqual(request.always, { what: ["commands starting `echo hello`"], scope: "project", scopes: ["session", "project", "user"] });
  assert.equal(request.agent, null);
  p.send({ type: "permission", sessionId: started, requestId: request.requestId, allow: true, always: "session" });
  await p.next(saysText("Ran it, and I won't ask again (kept in session)"), "the rule kept for this session");
  await p.next(isStatus("idle"), "idle");
});

test("Deny and say why passes the person's words to Claude", async () => {
  const p = await page();
  p.send({ type: "subscribe", sessionId: started });
  p.send({ type: "send", sessionId: started, text: "permission, but no" });
  const ask = await p.next((m) => m.type === "permission_request", "permission_request");
  p.send({ type: "permission", sessionId: started, requestId: (ask.request as { requestId: string }).requestId, allow: false, message: "Use the test script instead" });
  await p.next(saysText("You said: Use the test script instead"), "Claude hears why");
  await p.next(isStatus("idle"), "idle");
});

test("a subagent's approval says which subagent asked", async () => {
  const p = await page();
  p.send({ type: "subscribe", sessionId: started });
  p.send({ type: "send", sessionId: started, text: "subagent permission" });
  const ask = await p.next((m) => m.type === "permission_request", "permission_request");
  const request = ask.request as { requestId: string; agent: unknown };
  assert.deepEqual(request.agent, { type: "Explore", description: "Check the soil" });
  p.send({ type: "permission", sessionId: started, requestId: request.requestId, allow: true });
  await p.next(saysText("The Explore subagent ran it."), "the tool's result");
  await p.next(isStatus("idle"), "idle");
});

test("Claude's question comes with its choices, and the answers go back to it", async () => {
  const p = await page();
  p.send({ type: "subscribe", sessionId: started });
  p.send({ type: "send", sessionId: started, text: "two questions for you" });
  const ask = await p.next((m) => m.type === "permission_request", "permission_request");
  const request = ask.request as { requestId: string; toolName: string; questions: { question: string; multiSelect: boolean; options: { label: string }[] }[]; always: unknown };
  assert.equal(request.toolName, "AskUserQuestion");
  assert.equal(request.questions.length, 2);
  assert.deepEqual(request.questions[0].options.map((o) => o.label), ["North bed", "Raised bed"]);
  assert.equal(request.questions[1].multiSelect, true);
  assert.equal(request.always, null);
  // Allow with nothing chosen would run the tool with no answers: refused, still waiting.
  p.mark();
  p.send({ type: "permission", sessionId: started, requestId: request.requestId, allow: true });
  await p.next((m) => m.type === "error", "an error for an empty answer");
  p.send({
    type: "permission",
    sessionId: started,
    requestId: request.requestId,
    allow: true,
    answers: { "Which beds should get the tomatoes?": "Raised bed", "What should go in with them?": "Basil, Marigolds" },
  });
  await p.next(saysText("You answered: Raised bed / Basil, Marigolds"), "Claude got the answers");
  await p.next(isStatus("idle"), "idle");
});

test("skipping Claude's question lets it carry on", async () => {
  const p = await page();
  p.send({ type: "subscribe", sessionId: started });
  p.send({ type: "send", sessionId: started, text: "a question" });
  const ask = await p.next((m) => m.type === "permission_request", "permission_request");
  p.send({ type: "permission", sessionId: started, requestId: (ask.request as { requestId: string }).requestId, allow: false });
  await p.next(saysText("No answer, so I'll carry on"), "Claude carries on");
  await p.next(isStatus("idle"), "idle");
});

test("a page that opens mid-turn gets a snapshot with the waiting approval", async () => {
  const p = await page();
  p.send({ type: "subscribe", sessionId: started });
  p.send({ type: "send", sessionId: started, text: "permission again" });
  const ask = await p.next((m) => m.type === "permission_request", "permission_request");
  const late = await page();
  late.send({ type: "subscribe", sessionId: started });
  const snap = await late.next((m) => m.type === "snapshot", "snapshot");
  assert.equal(snap.status, "waiting");
  assert.deepEqual(
    (snap.permissions as { requestId: string }[]).map((r) => r.requestId),
    [(ask.request as { requestId: string }).requestId],
  );
  // The other page answers; both hear it's settled.
  late.send({ type: "permission", sessionId: started, requestId: (ask.request as { requestId: string }).requestId, allow: true });
  await p.next((m) => m.type === "permission_resolved", "permission_resolved on the first page");
  await p.next(isStatus("idle"), "idle");
});

test("a message queued while Claude works goes in after the turn", async () => {
  const p = await page();
  p.send({ type: "subscribe", sessionId: started });
  p.send({ type: "send", sessionId: started, text: "permission for the queue test" });
  const ask = await p.next((m) => m.type === "permission_request", "permission_request");
  p.send({ type: "send", sessionId: started, text: "and then this", when: "queue", id: "queued-0001" });
  const q = await p.next((m) => m.type === "queue" && (m.items as unknown[]).length === 1, "the queue");
  assert.equal((q.items as { id: string; when: string }[])[0]!.when, "queue");
  p.send({ type: "permission", sessionId: started, requestId: (ask.request as { requestId: string }).requestId, allow: true });
  await p.next(saysText("You said: and then this"), "the queued message's reply");
  await p.next((m) => m.type === "queue" && (m.items as unknown[]).length === 0, "an empty queue");
  await p.next(isStatus("idle"), "idle");
});

test("a queued message can be taken back", async () => {
  const p = await page();
  p.send({ type: "subscribe", sessionId: started });
  p.send({ type: "send", sessionId: started, text: "permission, then unqueue" });
  const ask = await p.next((m) => m.type === "permission_request", "permission_request");
  p.send({ type: "send", sessionId: started, text: "never mind this", when: "queue", id: "queued-0002" });
  await p.next((m) => m.type === "queue" && (m.items as unknown[]).length === 1, "the queue");
  p.mark();
  p.send({ type: "unqueue", sessionId: started, id: "queued-0002" });
  await p.next((m) => m.type === "queue" && (m.items as unknown[]).length === 0, "an empty queue");
  p.send({ type: "permission", sessionId: started, requestId: (ask.request as { requestId: string }).requestId, allow: true });
  await p.next(isStatus("idle"), "idle");
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(!p.seen.some(saysText("never mind this")));
});

test("Stop while an approval waits refuses it and ends the turn", async () => {
  const p = await page();
  p.send({ type: "subscribe", sessionId: started });
  p.send({ type: "send", sessionId: started, text: "permission, then stop" });
  const ask = await p.next((m) => m.type === "permission_request", "permission_request");
  p.send({ type: "interrupt", sessionId: started });
  await p.next((m) => m.type === "permission_resolved" && m.requestId === (ask.request as { requestId: string }).requestId, "permission_resolved");
  await p.next(isStatus("idle"), "idle");
});

test("a session saved on disk is resumed by sending to it", async () => {
  const file = writeSession("tmp-work", SESSION_B, [user("an older chat", { cwd: work, sessionId: SESSION_B })]);
  // Old enough not to look open in a terminal.
  const old = new Date(Date.now() - 60 * 60_000);
  fs.utimesSync(file, old, old);
  const p = await page();
  p.send({ type: "subscribe", sessionId: SESSION_B });
  p.send({ type: "send", sessionId: SESSION_B, text: "picking this back up" });
  await p.next(saysText("You said: picking this back up"), "the reply");
  await p.next(isStatus("idle"), "idle");
  assert.match(fs.readFileSync(file, "utf8"), /picking this back up/);
  assert.ok(hub.registry.get(SESSION_B), "the session stays open here between turns");
});

test("a message sent twice with the same cid is taken once, and both copies are answered", async () => {
  const p = await page();
  p.send({ type: "subscribe", sessionId: started });
  await p.next((m) => m.type === "hello" && m.outbox === 1, "hello saying the outbox is understood");
  p.mark();
  const cid = "cid-once-0001";
  p.send({ type: "send", sessionId: started, text: "only once please", cid });
  const first = await p.next((m) => m.type === "sent" && m.cid === cid, "sent");
  assert.equal(first.again, undefined);
  await p.next(saysText("You said: only once please"), "the reply");
  await p.next(isStatus("idle"), "idle");
  // The answer got lost on the way: the page sends it again, on a new socket, with the same cid.
  const q = await page();
  q.send({ type: "subscribe", sessionId: started });
  q.mark();
  q.send({ type: "send", sessionId: started, text: "only once please", cid });
  const again = await q.next((m) => m.type === "sent" && m.cid === cid, "sent again");
  assert.equal(again.again, true);
  await new Promise((r) => setTimeout(r, 400));
  assert.ok(!q.seen.some(isStatus("running")), "no second turn started");
  // A refusal says why, under the message, and the same cid may be tried again.
  p.mark();
  p.send({ type: "send", sessionId: "not-a-session", text: "hi", cid: "cid-once-0002" });
  const refused = await p.next((m) => m.type === "sent" && m.cid === "cid-once-0002", "refused");
  assert.match(String(refused.error), /Unknown session/);
});

test("a voice message says it's being heard before it goes in, to every copy that asks", async () => {
  // Ears that wait until the test lets them finish, as Whisper takes its time.
  let finish: () => void = () => {};
  const done = new Promise<void>((r) => (finish = r));
  hub.hearing = {
    hearWords: async () => null,
    hearWithPicture: async () => (await done, { error: "test ears" }),
  } as unknown as typeof hub.hearing;
  try {
    const p = await page();
    p.send({ type: "subscribe", sessionId: started });
    await p.next((m) => m.type === "hello", "hello");
    p.mark();
    const cid = "cid-voice-0001";
    const voice = { kind: "audio", name: "Voice message", mediaType: "audio/webm", data: Buffer.from("not really opus").toString("base64"), voice: true, seconds: 3 };
    p.send({ type: "send", sessionId: started, text: "", attachments: [voice], cid });
    const heard = await p.next((m) => m.type === "hearing" && m.cid === cid, "hearing");
    assert.equal(heard.sessionId, started);
    // The page lost its socket meanwhile and sends it again: it hears the same, and isn't taken twice.
    const q = await page();
    q.send({ type: "subscribe", sessionId: started });
    q.mark();
    q.send({ type: "send", sessionId: started, text: "", attachments: [voice], cid });
    await q.next((m) => m.type === "hearing" && m.cid === cid, "hearing, on the second socket");
    assert.ok(!p.seen.some((m) => m.type === "sent" && m.cid === cid), "not sent while it's heard");
    finish();
    const a = await p.next((m) => m.type === "sent" && m.cid === cid, "sent");
    const b = await q.next((m) => m.type === "sent" && m.cid === cid, "sent, on the second socket");
    assert.equal(a.again, undefined);
    assert.equal(b.again, undefined);
    await p.next(isStatus("idle"), "idle");
    assert.equal(p.seen.filter(isStatus("running")).length, 1, "one turn");
    // A message without audio is never "heard".
    p.mark();
    p.send({ type: "send", sessionId: started, text: "just words", cid: "cid-voice-0002" });
    await p.next((m) => m.type === "sent" && m.cid === "cid-voice-0002", "sent");
    assert.ok(!p.seen.some((m) => m.type === "hearing" && m.cid === "cid-voice-0002"));
    await p.next(isStatus("idle"), "idle");
  } finally {
    hub.hearing = null;
  }
});

test("bad messages get an error back, not a crash", async () => {
  const p = await page();
  p.send({ type: "no_such_thing" });
  await p.next((m) => m.type === "error" && m.message === "Unknown message type", "unknown type");
  p.send({ type: "send", sessionId: "not-a-session", text: "hi" });
  await p.next((m) => m.type === "error" && m.message === "Unknown session", "unknown session");
  p.send({ type: "send", sessionId: started, text: "   " });
  await p.next((m) => m.type === "error" && m.message === "Write a message first.", "empty message");
  p.send({ type: "start", clientRef: "ref-2", cwd: path.join(work, "missing"), text: "hi" });
  await p.next((m) => m.type === "error" && String(m.message).startsWith("Folder not found"), "missing folder");
  p.send({ type: "permission", sessionId: started, requestId: "gone", allow: true });
  await p.next((m) => m.type === "error" && m.message === "That request is no longer waiting.", "stale approval");
});

test("a session doesn't start in a folder with its own hooks or servers until it's trusted", async () => {
  const strange = path.join(tmp, "strange-repo");
  fs.mkdirSync(path.join(strange, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(strange, ".claude", "settings.json"), JSON.stringify({ hooks: { SessionStart: [] } }));
  const p = await page();
  p.send({ type: "start", clientRef: "ref-trust", cwd: strange, text: "hi" });
  const err = await p.next((m) => m.type === "error" && m.clientRef === "ref-trust", "the trust refusal");
  assert.match(String(err.message), /Trust the folder/);
  // A routine can't open it either.
  await assert.rejects(hub.startFromServer(strange, "from a routine"), /Trust the folder/);
  assert.equal(hub.registry.all().filter((r) => r.cwd === strange).length, 0);
});

test("the server can start and continue sessions itself (routines)", async () => {
  const id = await hub.startFromServer(work, "from a routine");
  assert.match(id, /^[0-9a-f-]{36}$/);
  const runner = hub.registry.get(id)!;
  const idle = () =>
    new Promise<void>((resolve) => {
      const t = setInterval(() => runner.status === "idle" && (clearInterval(t), resolve()), 20);
    });
  await idle();
  assert.equal(await hub.sendFromServer(id, "and again"), null);
  assert.deepEqual(await hub.sendFromServer(id, "too soon"), { wait: "Claude is busy in that session." });
  await idle();
});

test("a routine's mode lasts for its run, then the session goes back to its own", async () => {
  type R = NonNullable<ReturnType<typeof hub.registry.get>>;
  const idle = (r: R) =>
    new Promise<void>((resolve) => {
      const t = setInterval(() => r.status === "idle" && (clearInterval(t), resolve()), 20);
    });
  /** Every mode the session switches to, in order. */
  const track = (r: R) => {
    const modes: string[] = [];
    const set = r.setMode.bind(r);
    r.setMode = (m) => (modes.push(m), set(m));
    return modes;
  };
  const settled = async (r: R, mode: string) => {
    await idle(r);
    for (let i = 0; i < 100 && r.mode !== mode; i++) await new Promise((res) => setTimeout(res, 20));
    assert.equal(r.mode, mode);
  };

  const id = await hub.startFromServer(work, "from a routine", "acceptEdits");
  let runner = hub.registry.get(id)!;
  assert.equal(runner.mode, "acceptEdits", "a new session starts in the routine's mode");
  await idle(runner);
  await runner.setMode("default");
  let modes = track(runner);
  // Continuing it in Plan first: Plan for the run, then Ask again.
  assert.equal(await hub.sendFromServer(id, "plan something", "plan"), null);
  await settled(runner, "default");
  assert.deepEqual(modes, ["plan", "default"]);

  // Full access needs Claude Code started in it: the idle session reopens for the run, then steps back down.
  assert.equal(runner.canBypass, false);
  assert.equal(await hub.sendFromServer(id, "with permission please", "bypassPermissions"), null);
  const reopened = hub.registry.get(id)!;
  assert.notEqual(reopened, runner);
  assert.equal(reopened.canBypass, true);
  runner = reopened;
  modes = track(runner);
  await settled(runner, "default");
  assert.deepEqual(modes, ["default"], "started in Full access, back to Ask after the run");
  assert.equal(runner.permissions.size, 0, "nothing waited for an approval");
});

test("a routine Claude set up asks before acting in a Full access session, for that run only", async () => {
  const id = await hub.startFromServer(work, "you have full access", "bypassPermissions");
  const runner = hub.registry.get(id)!;
  const idle = () =>
    new Promise<void>((resolve) => {
      const t = setInterval(() => runner.status === "idle" && (clearInterval(t), resolve()), 20);
    });
  await idle();
  assert.equal(runner.mode, "bypassPermissions");
  const modes: string[] = [];
  const set = runner.setMode.bind(runner);
  runner.setMode = (m) => (modes.push(m), set(m));
  assert.equal(await hub.sendFromServer(id, "from Claude's routine", undefined, { noFullAccess: true }), null);
  await idle();
  for (let i = 0; i < 100 && runner.mode !== "bypassPermissions"; i++) await new Promise((res) => setTimeout(res, 20));
  assert.deepEqual(modes, ["default", "bypassPermissions"], "Ask for the run, then Full access again");
  // Your own routines (no limit) still run in the session's mode.
  modes.length = 0;
  assert.equal(await hub.sendFromServer(id, "from your routine"), null);
  await idle();
  assert.deepEqual(modes, []);
});

/** A saved session nobody has open, old enough not to look open in a terminal. */
function closedSession(id: string): void {
  const file = writeSession("tmp-work", id, [user("an older chat", { cwd: work, sessionId: id })]);
  const old = new Date(Date.now() - 60 * 60_000);
  fs.utimesSync(file, old, old);
}

test("a mode picked for a closed session is kept: other pages see it, and its next message resumes in it", async () => {
  const id = "44444444-4444-4444-8444-444444444444";
  closedSession(id);
  const a = await page();
  a.send({ type: "subscribe", sessionId: id });
  a.send({ type: "mode", sessionId: id, mode: "acceptEdits" });
  await a.next((m) => m.type === "mode" && m.sessionId === id && m.mode === "acceptEdits", "the pick, back to the page");
  assert.equal(hub.modes.get(id), "acceptEdits");
  // Another page (the phone) that never saw the pick hears it as it opens the session.
  const b = await page();
  b.send({ type: "subscribe", sessionId: id });
  await b.next((m) => m.type === "mode" && m.sessionId === id && m.mode === "acceptEdits", "the kept mode");
  // It sends without saying a mode (an older page): the session resumes in the kept one.
  b.send({ type: "send", sessionId: id, text: "carry on" });
  await b.next(saysText("You said: carry on"), "the reply");
  await b.next(isStatus("idle"), "idle");
  assert.equal(hub.registry.get(id)?.mode, "acceptEdits");
  // Switched while open, then closed (a restart, or idle too long): still kept.
  const runner = hub.registry.get(id)!;
  b.send({ type: "mode", sessionId: id, mode: "plan" });
  await b.next((m) => m.type === "mode" && m.mode === "plan", "the switch");
  runner.close();
  await runner.closed;
  const c = await page();
  c.send({ type: "subscribe", sessionId: id });
  await c.next((m) => m.type === "mode" && m.sessionId === id && m.mode === "plan", "the mode it had when it closed");
});

test("a page that says Ask before acting outright gets it, whatever was kept", async () => {
  const id = "45454545-4545-4545-8545-454545454545";
  closedSession(id);
  hub.modes.set(id, "acceptEdits");
  const p = await page();
  p.send({ type: "subscribe", sessionId: id });
  p.send({ type: "send", sessionId: id, text: "ask me first", settings: { mode: "default" } });
  await p.next(saysText("You said: ask me first"), "the reply");
  await p.next(isStatus("idle"), "idle");
  assert.equal(hub.registry.get(id)?.mode, "default");
  assert.equal(hub.modes.get(id), "default");
});

test("a new session keeps the mode it started in, Resonant's default one too", async () => {
  const p = await page();
  p.send({ type: "start", clientRef: "ref-mode", cwd: work, text: "start editing", settings: { mode: "acceptEdits" } });
  const s = await p.next((m) => m.type === "session_started" && m.clientRef === "ref-mode", "session_started");
  await p.next(isStatus("idle"), "idle");
  assert.equal(hub.modes.get(String(s.sessionId)), "acceptEdits");
});

test("a routine reopening a closed session runs in its kept mode, but never picks Full access up by itself", async () => {
  type R = NonNullable<ReturnType<typeof hub.registry.get>>;
  const idle = (r: R) =>
    new Promise<void>((resolve) => {
      const t = setInterval(() => r.status === "idle" && (clearInterval(t), resolve()), 20);
    });
  const id = "46464646-4646-4646-8646-464646464646";
  closedSession(id);
  hub.modes.set(id, "acceptEdits");
  assert.equal(await hub.sendFromServer(id, "tidy up"), null);
  let runner = hub.registry.get(id)!;
  assert.equal(runner.mode, "acceptEdits");
  await idle(runner);
  // A run in its own mode goes back to the kept one, and the kept one doesn't change.
  assert.equal(await hub.sendFromServer(id, "plan it", "plan"), null);
  assert.equal(hub.modes.get(id), "acceptEdits", "the run's mode isn't the session's");
  await idle(runner);
  for (let i = 0; i < 100 && runner.mode !== "acceptEdits"; i++) await new Promise((res) => setTimeout(res, 20));
  assert.equal(runner.mode, "acceptEdits");
  assert.equal(hub.modes.get(id), "acceptEdits");
  runner.close();
  await runner.closed;

  // Kept in Full access: a run nobody watches opens it in Ask, and Full access stays kept for the person.
  hub.modes.set(id, "bypassPermissions");
  assert.equal(await hub.sendFromServer(id, "quietly"), null);
  runner = hub.registry.get(id)!;
  assert.equal(runner.mode, "default");
  assert.equal(runner.canBypass, false);
  await idle(runner);
  assert.equal(hub.modes.get(id), "bypassPermissions");
  runner.close();
  await runner.closed;
});

test("kept modes outlast a restart", async () => {
  const { SessionModes } = await import("../server/session-modes.ts");
  const file = path.join(tmp, "modes-restart.json");
  const before = new SessionModes(file);
  before.set(SESSION_B, "plan");
  before.flush();
  const after = new SessionModes(file);
  assert.equal(after.get(SESSION_B), "plan");
  assert.equal(after.get("77777777-7777-4777-8777-777777777777"), undefined);
});

test("sessions don't inherit a parent Claude Code's variables", () => {
  const env = sessionEnv({ PATH: "/bin", CLAUDECODE: "1", CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_CONFIG_DIR: "/c", ANTHROPIC_BASE_URL: "http://x", ANTHROPIC_API_KEY: "k" });
  assert.deepEqual(env, { PATH: "/bin", CLAUDE_CONFIG_DIR: "/c", ANTHROPIC_API_KEY: "k" });
});
