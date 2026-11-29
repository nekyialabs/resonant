import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { tmp } from "./helpers.ts";

// "/btw": a side question answered from the conversation, never added to it. In a session open
// here, the live Claude Code answers it (side_question); in one that isn't, a one-off unsaved
// fork does. Either way the transcript is left as it was.
process.env.RESONANT_CLAUDE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-claude", "claude.mjs");

const { WebSocketServer, WebSocket } = await import("ws");
const { Hub } = await import("../server/hub.ts");
const { updateSettings } = await import("../server/clod-settings.ts");
const { listSessions } = await import("../server/sdk.ts");
const { cleanQuestion, MAX_QUESTION } = await import("../server/aside.ts");

const work = fs.realpathSync.native(fs.mkdtempSync(path.join(tmp, "aside-work-")));

const hub = new Hub();
const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
wss.on("connection", (ws) => hub.attach(ws));
await new Promise((resolve) => wss.once("listening", resolve));
const wsUrl = `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`;
after(() => {
  hub.shutdown();
  wss.close();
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
  return {
    send: (m: object) => ws.send(JSON.stringify(m)),
    next(match: (m: Msg) => boolean, what: string, ms = 20_000): Promise<Msg> {
      const earlier = seen.find(match);
      if (earlier) return Promise.resolve(earlier);
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`Timed out waiting for ${what}. Seen: ${seen.map((s) => s.type).join(", ")}`)), ms);
        waiters.push({ match, resolve: (m) => (clearTimeout(t), resolve(m)) });
      });
    },
  };
}
const isIdle = (m: Msg) => m.type === "status" && m.status === "idle";
const asideFor = (id: string) => (m: Msg) => m.type === "aside" && m.id === id;
const transcriptOf = (sid: string) => {
  const dir = path.join(process.env.CLAUDE_CONFIG_DIR!, "projects");
  for (const d of fs.readdirSync(dir)) {
    const f = path.join(dir, d, `${sid}.jsonl`);
    if (fs.existsSync(f)) return fs.readFileSync(f, "utf8");
  }
  throw new Error("no transcript");
};

let sid = "";

test("a side question in an open session is answered by its Claude Code and stays out of the transcript", async () => {
  updateSettings({ contextNote: "off" });
  const p = await page();
  p.send({ type: "start", clientRef: "aside-1", cwd: work, text: "hello there" });
  sid = String((await p.next((m) => m.type === "session_started" && m.clientRef === "aside-1", "session_started")).sessionId);
  await p.next(isIdle, "idle");
  const before = transcriptOf(sid);

  p.send({ type: "aside", sessionId: sid, id: "q1", question: "what did I say first?" });
  const a = await p.next(asideFor("q1"), "the answer");
  assert.equal(a.answer, "By the way: what did I say first? (after 1 turn)");
  assert.equal(a.error, undefined);
  assert.equal(transcriptOf(sid), before, "nothing was written to the conversation");
});

test("no answer, an empty question and one too long each say why", async () => {
  const p = await page();
  p.send({ type: "aside", sessionId: sid, id: "q2", question: "an unanswerable one" });
  assert.match(String((await p.next(asideFor("q2"), "the refusal")).error), /no answer/);
  p.send({ type: "aside", sessionId: sid, id: "q3", question: "   " });
  assert.match(String((await p.next(asideFor("q3"), "the empty one")).error), /Type a question/);
  assert.throws(() => cleanQuestion("x".repeat(MAX_QUESTION + 1)), /under/);
  p.send({ type: "aside", sessionId: "not-a-session", id: "q4", question: "hi" });
  assert.match(String((await p.next(asideFor("q4"), "the bad id")).error), /Unknown session/);
});

test("a session that isn't open here is asked through an unsaved fork, leaving no new session behind", async () => {
  hub.shutdown();
  const before = transcriptOf(sid);
  const sessions = (await listSessions({ dir: work })).length;
  const hub2 = new Hub();
  const wss2 = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  wss2.on("connection", (ws) => hub2.attach(ws));
  await new Promise((resolve) => wss2.once("listening", resolve));
  after(() => {
    hub2.shutdown();
    wss2.close();
  });
  const ws = new WebSocket(`ws://127.0.0.1:${(wss2.address() as AddressInfo).port}`);
  await new Promise((resolve) => ws.once("open", resolve));
  after(() => ws.close());
  const answer = new Promise<Msg>((resolve) => ws.on("message", (raw) => {
    const m = JSON.parse(String(raw)) as Msg;
    if (m.type === "aside" && m.id === "q5") resolve(m);
  }));
  ws.send(JSON.stringify({ type: "aside", sessionId: sid, id: "q5", question: "still there?" }));
  const a = await answer;
  assert.equal(a.error, undefined, String(a.error));
  assert.match(String(a.answer), /still there\?/);
  assert.equal(transcriptOf(sid), before, "the saved session is untouched");
  assert.equal((await listSessions({ dir: work })).length, sessions, "the fork wasn't saved");
});
