import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { tmp } from "./helpers.ts";

// The message feed on a real socket, with the stand-in Claude Code (test/fake-claude/claude.mjs):
// a socket that subscribes with feed: 1 gets rows instead of raw SDK messages, and the rows it
// gets live have the same ids as the saved history's, so an app can merge the two.
process.env.RESONANT_CLAUDE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-claude", "claude.mjs");

const { WebSocketServer, WebSocket } = await import("ws");
const { Hub } = await import("../server/hub.ts");
const { feedPage } = await import("../server/feed-routes.ts");

const work = path.join(tmp, "feed-work");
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
type Row = { id: string; kind: string; state?: string; ask?: string; toolId?: string; text?: string };

async function socket() {
  const ws = new WebSocket(url);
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
    seen,
    send: (m: object) => ws.send(JSON.stringify(m)),
    next(match: (m: Msg) => boolean, what: string, ms = 15_000): Promise<Msg> {
      const earlier = seen.find(match);
      if (earlier) return Promise.resolve(earlier);
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`Timed out waiting for ${what}. Seen: ${seen.map((s) => s.type).join(", ")}`)), ms);
        waiters.push({ match, resolve: (m) => (clearTimeout(t), resolve(m)) });
      });
    },
  };
}

const rows = (m: Msg) => (m.type === "feed" ? ((m.rows as Row[] | undefined) ?? []) : []);
const feedRow = (match: (r: Row) => boolean) => (m: Msg) => rows(m).some(match);

test("a feed socket gets rows in place of raw messages, with the approval on its tool's row", async () => {
  // A session to follow, started the ordinary way.
  const starter = await socket();
  starter.send({ type: "start", clientRef: "feed-1", cwd: work, text: "hello garden" });
  const sessionId = String((await starter.next((m) => m.type === "session_started", "session_started")).sessionId);
  await starter.next((m) => m.type === "status" && m.status === "idle", "idle");

  const app = await socket();
  app.send({ type: "subscribe", sessionId, feed: 1 });
  await app.next((m) => m.type === "feed" && m.sessionId === sessionId, "the first feed event");

  app.send({ type: "send", sessionId, text: "this needs permission" });
  const you = await app.next(
    feedRow((r) => r.kind === "you" && r.text === "this needs permission"),
    "the prompt's row",
  );
  const ask = await app.next((m) => m.type === "permission_request", "permission_request");
  const request = ask.request as { requestId: string; toolUseId: string };
  assert.ok(request.toolUseId, "the request names its tool call");
  await app.next(
    feedRow((r) => r.kind === "tool" && r.toolId === request.toolUseId && r.state === "waiting" && r.ask === request.requestId),
    "the tool row waiting",
  );

  app.send({ type: "permission", sessionId, requestId: request.requestId, allow: true });
  await app.next(
    feedRow((r) => r.kind === "tool" && r.toolId === request.toolUseId && r.state === "done"),
    "the tool row done",
  );
  await app.next(
    feedRow((r) => r.kind === "end"),
    "the end of the turn",
  );
  await app.next((m) => m.type === "status" && m.status === "idle", "idle");

  // The feed socket never got raw SDK messages; the ordinary page did.
  assert.ok(!app.seen.some((m) => m.type === "sdk"));
  assert.ok(starter.seen.some((m) => m.type === "sdk"));

  // The saved history has the same ids, so live rows and history merge.
  const page = await feedPage(hub, sessionId, work, 300, null);
  const youId = rows(you).find((r) => r.kind === "you")!.id;
  assert.ok(
    page.rows.some((r) => r.id === youId && r.kind === "you"),
    "the prompt's row is in the history under the same id",
  );
  assert.ok(page.rows.some((r) => r.kind === "tool" && r.toolId === request.toolUseId && r.state === "done"));
});
