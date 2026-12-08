import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { tmp } from "./helpers.ts";

// Crash and restart safety: turns running when Resonant stops are written down, and the next Resonant
// picks them up (or says it couldn't), with the stand-in Claude Code doing the work.
process.env.RESONANT_CLAUDE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-claude", "claude.mjs");
process.env.FAKE_SLOW_MS = "1500";

const { WebSocketServer, WebSocket } = await import("ws");
const { Hub } = await import("../server/hub.ts");
const { TurnStore } = await import("../server/turns.ts");
const settings = await import("../server/clod-settings.ts");
const lp = await import("../server/live-processes.ts");
const { pendingNotes } = await import("../server/library.ts");
const { recordClientError, clientErrorList } = await import("../server/diagnostics.ts");

const work = fs.realpathSync.native(fs.mkdtempSync(path.join(tmp, "restart-work-")));
const turnsFile = path.join(tmp, "running-turns-test.json");

// Nothing else runs these sessions, unless a test says so.
let outside: { pid: number; ppid: number; name: string; commandLine: string; since: number | null }[] = [];
lp.setProcessLister(async (id) => ({ hits: outside.filter((r) => r.commandLine.includes(id)), parents: new Map(outside.map((r) => [r.pid, r.ppid])) }));

const hubs: InstanceType<typeof Hub>[] = [];
const servers: InstanceType<typeof WebSocketServer>[] = [];
after(() => {
  for (const h of hubs) h.shutdown();
  for (const s of servers) s.close();
  lp.setProcessLister();
  settings.updateSettings({ noResume: [] });
});

type Msg = { type: string; [key: string]: unknown };

/** A Resonant: a hub with its own store of running turns, and a way to open pages on it. */
async function clod() {
  const hub = new Hub(new TurnStore(turnsFile));
  hubs.push(hub);
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  servers.push(wss);
  wss.on("connection", (ws) => hub.attach(ws));
  await new Promise((resolve) => wss.once("listening", resolve));
  const url = `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`;
  async function page() {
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
      next(match: (m: Msg) => boolean, what = "a message", ms = 15_000): Promise<Msg> {
        const earlier = seen.find(match);
        if (earlier) return Promise.resolve(earlier);
        return new Promise((resolve, reject) => {
          const t = setTimeout(() => reject(new Error(`Timed out waiting for ${what}. Seen: ${seen.map((s) => s.type).join(", ")}`)), ms);
          waiters.push({ match, resolve: (m) => (clearTimeout(t), resolve(m)) });
        });
      },
    };
  }
  return { hub, page };
}

const said = (m: Msg) => {
  if (m.type !== "sdk") return "";
  const msg = m.message as { type?: string; message?: { content?: { type: string; text?: string }[] } };
  return msg.type === "assistant" ? (msg.message?.content ?? []).map((b) => b.text ?? "").join("") : "";
};
const isStatus = (status: string) => (m: Msg) => m.type === "status" && m.status === status;
const onFile = () => JSON.parse(fs.readFileSync(turnsFile, "utf8")) as { aliveAt: number; turns: { sessionId: string; queue: { text: string }[] }[] };

let first = "";
let second = "";

test("a running turn is written down, and a stop on purpose keeps it for the next start", async () => {
  const a = await clod();
  // Two sessions that exist already.
  const p = await a.page();
  for (const ref of ["one", "two"]) p.send({ type: "start", clientRef: ref, cwd: work, text: `hello ${ref}` });
  first = String((await p.next((m) => m.type === "session_started" && m.clientRef === "one", "first session")).sessionId);
  second = String((await p.next((m) => m.type === "session_started" && m.clientRef === "two", "second session")).sessionId);
  await p.next((m) => said(m).includes("hello one"), "first reply");
  await p.next((m) => said(m).includes("hello two"), "second reply");
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(onFile().turns, [], "idle sessions aren't written down");

  // A long turn, with a message queued behind it.
  p.send({ type: "subscribe", sessionId: first });
  p.send({ type: "send", sessionId: first, text: "a slow one" });
  await p.next(isStatus("running"), "running");
  p.send({ type: "send", sessionId: first, text: "and then this", when: "queue", id: "queued-1234" });
  await p.next((m) => m.type === "queue" && (m.items as unknown[]).length === 1, "the queue");
  const saved = onFile();
  assert.equal(saved.turns.length, 1);
  assert.equal(saved.turns[0].sessionId, first);
  assert.deepEqual(
    saved.turns[0].queue.map((q) => q.text),
    ["and then this"],
  );

  // A deploy restarts Resonant: closing the session on the way out doesn't count as the turn ending.
  a.hub.shutdown();
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(
    onFile().turns.map((t) => t.sessionId),
    [first],
  );
});

test("the next Resonant picks the turn up again, with a note, and puts the queued message back", async () => {
  const b = await clod();
  const saved = b.hub.turns.take();
  assert.ok(saved);
  assert.deepEqual(onFile().turns, [], "taken, so a third start wouldn't do it twice");
  // The page is open first, as one is when it reconnects after a deploy: the stand-in Claude answers the note
  // at once, so a page that subscribed after the pick-up could find the line already folded into its snapshot.
  const p = await b.page();
  p.send({ type: "subscribe", sessionId: first });
  await p.next((m) => m.type === "elsewhere" && m.sessionId === first, "the page watching the session");
  const results = await b.hub.carryOn(saved, { enabled: true });
  assert.deepEqual(
    results.map((r) => [r.sessionId, r.carried, r.queued]),
    [[first, true, 1]],
  );
  // Claude reads the note; the person sees its short line.
  await p.next((m) => said(m).includes("Carrying on: the third bed is dug too."), "Claude hearing it should carry on");
  await p.next((m) => said(m).includes("You said: and then this"), "the queued message, after");
  await p.next(isStatus("idle"), "idle");
  assert.deepEqual(onFile().turns, []);
  // Nothing was stopped, so a page opening the session hears nothing about a restart.
  assert.equal(
    p.seen.some((m) => m.type === "restart_note"),
    false,
  );
});

test("a turn Resonant can't pick up says why, on the page and to Claude", async () => {
  settings.updateSettings({ noResume: [second] });
  const c = await clod();
  const now = Date.now();
  const turn = (sessionId: string) => ({ sessionId, cwd: work, settings: {}, modeAfter: null, since: now - 10_000, queue: [] });
  const results = await c.hub.carryOn({ aliveAt: now - 5000, turns: [turn(second)] }, { enabled: true, now });
  assert.equal(results[0].carried, false);
  assert.match(results[0].reason!, /home session/);
  const p = await c.page();
  p.send({ type: "subscribe", sessionId: second });
  const note = await p.next((m) => m.type === "restart_note", "the restart note");
  assert.match(String(note.reason), /home session/);
  const notes = await pendingNotes(second);
  assert.equal(notes.length, 1);
  assert.match(notes[0].say, /restart of Resonant stopped the turn/);
  settings.updateSettings({ noResume: [] });

  // Gone too long, switched off, or another app has it: stopped, and nothing starts.
  const long = await c.hub.carryOn({ aliveAt: now - 3 * 60 * 60_000, turns: [turn(first)] }, { enabled: true, now });
  assert.match(long[0].reason!, /off for 3 hours/);
  const off = await c.hub.carryOn({ aliveAt: now, turns: [turn(first)] }, { enabled: false, now });
  assert.match(off[0].reason!, /off in Settings/);
  outside = [{ pid: 4242, ppid: 1, name: "claude", commandLine: `claude --resume ${first}`, since: null }];
  const elsewhere = await c.hub.carryOn({ aliveAt: now, turns: [turn(first)] }, { enabled: true, now });
  assert.match(elsewhere[0].reason!, /another app \(claude, PID 4242\)/);
  outside = [];
  lp.forgetLookup(first);
  const written = await c.hub.carryOn({ aliveAt: now, turns: [turn(first)] }, { enabled: true, now, startedAt: 1 });
  assert.match(written[0].reason!, /wrote to it after the restart/);
  assert.equal(c.hub.registry.get(first), undefined, "none of them opened the session");

  // Once it runs again, pages stop hearing about the restart.
  p.send({ type: "subscribe", sessionId: first });
  p.send({ type: "send", sessionId: first, text: "carry on please" });
  await p.next((m) => said(m).includes("carry on please"), "the reply");
  const q = await c.page();
  q.send({ type: "subscribe", sessionId: first });
  await q.next((m) => m.type === "snapshot" || m.type === "elsewhere", "the session opening");
  assert.equal(
    q.seen.some((m) => m.type === "restart_note"),
    false,
  );
});

test("the setting turns picking up off, and back on", () => {
  assert.equal(settings.carryOnAfterRestart(), true);
  assert.equal(settings.updateSettings({ carryOn: false }).carryOn, false);
  assert.equal(settings.carryOnAfterRestart(), false);
  assert.equal(settings.updateSettings({ carryOn: true }).carryOn, true);
});

test("pages' errors are logged, at most 30 a minute", () => {
  assert.equal(recordClientError({}), false, "a report with no message is dropped");
  assert.equal(
    recordClientError({ where: "the conversation", message: "Cannot read properties of undefined", stack: "TypeError\n    at Timeline (Timeline.tsx:1)" }),
    true,
  );
  assert.equal(clientErrorList().at(-1)?.where, "the conversation");
  let kept = 1;
  for (let i = 0; i < 40; i++) if (recordClientError({ message: `again ${i}` })) kept++;
  assert.equal(kept, 30);
});

test("on the page, a turn picked up after a restart starts with its line, not a bubble", async () => {
  const { Transcript, toBlocks } = await import("../web/src/transcript.ts");
  const { carryOnNote } = await import("../server/turns.ts");
  const t = new Transcript();
  const said = (uuid: string, text: string) => ({
    type: "assistant",
    uuid,
    message: { id: `m-${uuid}`, role: "assistant", content: [{ type: "text", text }] },
  });
  t.add({ type: "user", uuid: "u1", message: { role: "user", content: "Plan the beds" } }, false);
  t.add(said("a1", "Starting on the first bed."), false);
  t.add({ type: "user", uuid: "u2", message: { role: "user", content: carryOnNote("Wren") } }, false);
  t.add(said("a2", "Carrying on: all three are dug."), false);
  assert.equal(t.items.filter((i) => i.kind === "user").length, 1, "no bubble for the note");
  const blocks = toBlocks(t.items, false);
  const shown = blocks.map((b) =>
    b.kind === "item" ? `${b.item.kind}:${"text" in b.item ? b.item.text : ""}` : `${b.kind}:${b.kind === "answer" ? b.item.text : ""}`,
  );
  assert.deepEqual(shown, [
    "user:Plan the beds",
    "answer:Starting on the first bed.",
    "notice:Resonant restarted while Wren was working, so Wren picked the turn up again.",
    "answer:Carrying on: all three are dug.",
  ]);
});
