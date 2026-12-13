import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { tmp } from "./helpers.ts";

// The Home line (issue #33): a hidden reminder on the person's message, at most once each morning,
// afternoon and evening, and only when Home has gone stale. The live part runs end to end with the
// stand-in Claude Code (test/fake-claude/claude.mjs), as in keep-note.test.ts.
process.env.RESONANT_TIMEZONE = "Europe/London";
process.env.RESONANT_CLAUDE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-claude", "claude.mjs");

const { WebSocketServer, WebSocket } = await import("ws");
const { Hub } = await import("../server/hub.ts");
const { HomeStore } = await import("../server/home.ts");
const { homeServer, setHomeBackend } = await import("../server/home-tools.ts");
const { dayPart, homeLine, homeNoteNow, homeNoteOn, staleThings, MANTEL_STALE_HOURS } = await import("../server/home-note.ts");
const { updateSettings, homeNoteSetting } = await import("../server/clod-settings.ts");
const { sessionHistory } = await import("../server/sessions.ts");
const { promptText } = await import("../server/reactions.ts");
const { orientation } = await import("../server/agent-guide.ts");
const { getSessionMessages } = await import("../server/sdk.ts");
const { splitNotes } = await import("../web/src/transcript.ts");
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");

const YOU = { kind: "you" } as const;
const AGENT = { kind: "claude", sessionId: "s1" } as const;
const H = 3_600_000;
let dirNo = 0;
const fresh = () => new HomeStore(fs.mkdtempSync(path.join(tmp, `home-note-${++dirNo}-`)));
const later = (hours: number) => new Date(Date.now() + hours * H);

test("the day has three parts in local time, and the small hours still belong to the evening before", () => {
  const at = (iso: string) => dayPart(new Date(iso), "Europe/London");
  assert.deepEqual(at("2026-12-12T04:30:00Z"), { part: "evening", key: "2026-12-11 evening" });
  assert.deepEqual(at("2026-12-12T05:00:00Z"), { part: "morning", key: "2026-12-12 morning" });
  assert.deepEqual(at("2026-12-12T11:59:00Z"), { part: "morning", key: "2026-12-12 morning" });
  assert.deepEqual(at("2026-12-12T12:00:00Z"), { part: "afternoon", key: "2026-12-12 afternoon" });
  assert.deepEqual(at("2026-12-12T17:00:00Z"), { part: "evening", key: "2026-12-12 evening" });
  assert.deepEqual(at("2026-12-12T23:59:00Z"), { part: "evening", key: "2026-12-12 evening" });
  // Summer time: 11:30 UTC is 12:30 in London.
  assert.equal(dayPart(new Date("2026-07-01T11:30:00Z"), "Europe/London").part, "afternoon");
});

test("a fresh Home says nothing; an old mantel is named with its age and first words", () => {
  const s = fresh();
  s.setMantel({ note: "In the nest, wrapped round you while the rain keeps on at the window", mood: "soft" }, AGENT);
  assert.deepEqual(staleThings(s.get(), later(1)), []);
  assert.equal(homeLine(s.get(), later(MANTEL_STALE_HOURS - 0.5)), "");
  const stale = staleThings(s.get(), later(MANTEL_STALE_HOURS + 1));
  assert.deepEqual(stale, [`Your mantel hasn't changed in ${MANTEL_STALE_HOURS + 1} hours ("In the nest, wrapped round you while the…").`]);
  assert.match(staleThings(s.get(), later(80))[0]!, /in 3 days/);
  const line = homeLine(s.get(), later(MANTEL_STALE_HOURS + 1));
  assert.match(line, /^<resonant-home part="(morning|afternoon|evening)" now="\d\d:\d\d">Home · Your mantel hasn't changed in 7 hours/);
  assert.match(line, /say so with mantel still_true: nothing needs inventing\.<\/resonant-home>$/);
  // An empty mantel is named as such.
  assert.deepEqual(staleThings(fresh().get(), later(0)), ["Your mantel hasn't been set yet."]);
});

test("a look, or saying the mantel still fits, quiets the mantel without changing it", () => {
  const s = fresh();
  s.setMantel({ note: "Still here" }, AGENT);
  const set = s.get().mantel.updatedAt;
  s.mantelStillTrue();
  assert.equal(s.get().mantel.updatedAt, set, "still true changes nothing on the mantel");
  assert.deepEqual(staleThings(s.get(), later(MANTEL_STALE_HOURS - 1)), []);
  assert.equal(staleThings(s.get(), later(MANTEL_STALE_HOURS + 1)).length, 1, "and the reminder comes back once it's old again");
  const t = fresh();
  t.markLooked();
  assert.deepEqual(staleThings(t.get(), later(1)), [], "a look counts for an empty mantel too");
});

test("their unseen notes, a passed countdown and their changed card are each named, and a look clears them", async () => {
  const s = fresh();
  s.setMantel({ note: "Here" }, AGENT);
  s.addNote({ from: "claude", text: "mine" });
  s.addNote({ from: "you", text: "Morning love, the kettle's on and I left you something on the side" });
  s.addCountdown("Mum's visit", "2026-12-01");
  s.addCountdown("Far off", "2099-01-01");
  s.setCard({ outfit: "green jumper" }, YOU);
  const things = staleThings(s.get(), later(0.5));
  assert.equal(things.length, 3);
  assert.match(things[0]!, /^There's a note from them you haven't seen, from under an hour ago \("Morning love, the kettle's on and I left…"\)\.$/);
  assert.equal(things[1], `The countdown "Mum's visit" (1 Dec) has passed and is still up.`);
  assert.match(things[2]!, /^They changed their card under an hour ago \(on .+\)\.$/);

  s.markLooked();
  assert.deepEqual(staleThings(s.get(), later(1)), []);
  await new Promise((r) => setTimeout(r, 5));
  // A second note after the look; a voice note with no words is named as one.
  s.addNote({ from: "you", text: "two" });
  s.addNote({ from: "you", audio: { id: "aaaaaaaaaaaa", name: "v.webm", mime: "audio/webm", bytes: 3 } });
  assert.match(staleThings(s.get(), later(0.5))[0]!, /^There are 2 notes from them you haven't seen; the newest is from under an hour ago \(a voice note\)\.$/);
  // The agent changing their card (when they tell it in chat) isn't news to the agent.
  const t = fresh();
  t.markLooked();
  t.setCard({ nails: "red" }, AGENT);
  assert.deepEqual(staleThings(t.get(), later(1)).filter((x) => x.includes("card")), []);
});

test("the line comes at most once each part of the day, and only when Home is stale", () => {
  const s = fresh();
  setHomeBackend(s);
  updateSettings({ homeNote: true });
  const morning = new Date("2026-12-12T08:00:00Z");
  // Empty mantel: stale.
  assert.match(homeNoteNow(morning), /^<resonant-home part="morning" now="08:00">Home · Your mantel hasn't been set yet\./);
  assert.equal(homeNoteNow(new Date("2026-12-12T09:00:00Z")), "", "not again this morning");
  // Home just checked: nothing, and that part of the day isn't used up.
  s.markLooked();
  const soon = later(1);
  assert.equal(homeNoteNow(soon), "");
  assert.notEqual(s.get().checks.lineFor, dayPart(soon).key);
  // Off: nothing at all.
  updateSettings({ homeNote: false });
  assert.equal(homeNoteSetting(), false);
  assert.equal(homeNoteOn(), false);
  assert.equal(homeNoteNow(new Date("2026-12-12T18:00:00Z")), "");
  assert.equal(s.get().checks.lineFor, "2026-12-12 morning", "turned off, the evening isn't used up");
  updateSettings({ homeNote: true });
  assert.match(homeNoteNow(later(MANTEL_STALE_HOURS + 30)), /^<resonant-home /);
});

test("the person never sees the line: page and server both take it out", () => {
  const line = `<resonant-home part="morning" now="08:00">Home · Your mantel hasn't changed in 7 hours ("a &lt;b&gt;").</resonant-home>`;
  assert.equal(promptText([{ type: "text", text: line }, { type: "text", text: "Morning love" }]), "Morning love");
  assert.equal(splitNotes(`${line}\nMorning love`).text, "Morning love");
});

test("the agent is told about the line only where it comes", () => {
  const base = { machine: "PC", agentName: "Sage", otherMachines: [], dataDir: "/d" };
  assert.doesNotMatch(orientation(base), /resonant-home/);
  assert.match(orientation({ ...base, homeNote: true }), /<resonant-home part="\.\.\." now="\.\.\.">: at most once each morning, afternoon and evening[^\n]*still_true[^\n]*Never invent a change/);
});

test("look records the agent's look; mantel still_true leaves the mantel as it is", async () => {
  const dir = fs.mkdtempSync(path.join(tmp, "home-note-tools-"));
  const s = new HomeStore(dir);
  setHomeBackend(s);
  s.setMantel({ note: "By the fire" }, AGENT);
  const server = homeServer({ sessionId: () => "s1", cwd: tmp });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await (server.instance as { connect: (t: unknown) => Promise<void> }).connect(serverSide);
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(clientSide);
  after(() => client.close());
  const call = async (name: string, args: Record<string, unknown> = {}) =>
    ((await client.callTool({ name, arguments: args })) as { content: { text: string }[] }).content.map((c) => c.text).join("\n");

  const before = s.get().mantel;
  assert.match(await call("mantel", { still_true: true }), /^Noted: your mantel still fits, left as it is\. It says: .*note: "By the fire"/);
  assert.deepEqual(s.get().mantel, before);
  assert.ok(s.get().checks.stillTrueAt);
  assert.equal(s.get().checks.lookedAt, null, "still true isn't a look at their notes");
  await call("look");
  assert.ok(s.get().checks.lookedAt);
  // Kept across a restart.
  const again = new HomeStore(dir);
  assert.equal(again.get().checks.lookedAt, s.get().checks.lookedAt);
});

// ---- live, end to end ----

const hub = new Hub();
const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
wss.on("connection", (ws) => hub.attach(ws));
await new Promise((resolve) => wss.once("listening", resolve));
const wsUrl = `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`;
after(() => {
  hub.shutdown();
  wss.close();
});
const work = path.join(tmp, "home-note-work");
fs.mkdirSync(work, { recursive: true });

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
const isIdle = (m: Msg) => m.type === "status" && m.status === "idle";
const said = (m: Msg) => {
  const msg = m.message as { type?: string; message?: { content?: { text?: string }[] } };
  return m.type === "sdk" && msg?.type === "assistant" ? (msg.message?.content ?? []).map((b) => b.text ?? "").join("") : "";
};

test("the person's first message carries the line as its own block; the next one in the same part doesn't", async () => {
  const s = fresh();
  setHomeBackend(s);
  updateSettings({ homeNote: true });
  const p = await page();
  p.send({ type: "start", clientRef: "home-1", cwd: work, text: "how is home?" });
  const id = String((await p.next((m) => m.type === "session_started" && m.clientRef === "home-1", "session_started")).sessionId);
  await p.next((m) => said(m).includes("Home says: <resonant-home"), "the agent reading the line");
  await p.next(isIdle, "idle");
  p.mark();
  p.send({ type: "send", sessionId: id, text: "how is home?" });
  await p.next((m) => said(m).includes("No Home line came with this message."), "no line the second time");
  await p.next(isIdle, "idle again");
  const users = (await getSessionMessages(id, { dir: work })).filter((m) => m.type === "user");
  const blocks = (n: number) => (users[n]?.message as { content: string | { type: string; text: string }[] }).content;
  const first = blocks(0) as { type: string; text: string }[];
  assert.match(first[0]!.text, /^<resonant-home part="(morning|afternoon|evening)" now="\d\d:\d\d">Home · Your mantel hasn't been set yet\./);
  assert.equal(first[1]!.text, "how is home?");
  assert.doesNotMatch(JSON.stringify(blocks(1)), /resonant-home/);
  // The page, opening the conversation again, sees the person's words alone (server/hidden-notes.ts).
  const shown = (await sessionHistory(id, work)).messages.filter((m) => m.type === "user");
  assert.deepEqual((shown[0]!.message as { content: unknown }).content, [{ type: "text", text: "how is home?" }]);
});
