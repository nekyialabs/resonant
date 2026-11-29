import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { tmp } from "./helpers.ts";

// The Keep line the agent reads with each of the person's messages, and a door ticked by the
// person's greeting. The live part runs end to end over a WebSocket with the stand-in Claude Code
// (test/fake-claude/claude.mjs), as in chat.test.ts.
process.env.RESONANT_TIMEZONE = "Europe/London";
process.env.RESONANT_CLAUDE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-claude", "claude.mjs");

const { WebSocketServer, WebSocket } = await import("ws");
const { Hub } = await import("../server/hub.ts");
const { KeepStore, greets, greetingPhrases } = await import("../server/keep.ts");
const { setKeepBackend } = await import("../server/keep-tools.ts");
const { keepLine, keepNoteNow, keepNoteOn, greetDoors } = await import("../server/keep-note.ts");
const { keepSettings, setKeepSettings } = await import("../server/clod-settings.ts");
const { withNoteBlock, withNotes } = await import("../server/prompt.ts");
const { promptText } = await import("../server/reactions.ts");
const { orientation } = await import("../server/agent-guide.ts");
const { getSessionMessages, listSessions } = await import("../server/sdk.ts");
const { splitNotes } = await import("../web/src/transcript.ts");

const YOU = { kind: "you" } as const;
const AGENT = { kind: "claude", sessionId: "s1" } as const;

function store(start = "2026-11-28T09:00:00Z") {
  const dir = fs.mkdtempSync(path.join(tmp, "keep-note-"));
  let now = new Date(start);
  const s = new KeepStore(
    dir,
    () => {},
    () => now,
  );
  return { s, dir, set: (iso: string) => (now = new Date(iso)) };
}

// ---- pieces ----

test("a greeting matches when the message opens with it, as whole words, any case or punctuation", () => {
  assert.deepEqual(greetingPhrases("Good morning, morning love ,  "), ["good morning", "morning love"]);
  assert.ok(greets("good morning", "Good morning ☀️ did you sleep?"));
  assert.ok(greets("good morning", "good morning!"));
  assert.ok(greets("good morning, gm", "GM love"));
  assert.ok(greets("bonjour", "Bonjour, ça va ?"));
  assert.ok(greets("cafe", "Café time"));
  assert.ok(!greets("good morning", "I said good morning to the cat"));
  assert.ok(!greets("morning", "mornings are hard"));
  assert.ok(!greets("good morning", ""));
});

test("a door's greeting is off until set, keeps its old wording, and ticks the door once a day", () => {
  const { s, set, dir } = store();
  const morning = s.addDoor("Morning", YOU);
  const meds = s.addDoor("Meds", YOU);
  assert.equal(morning.greeting, undefined);
  // Nothing set: a greeting ticks nothing.
  assert.deepEqual(s.greet("Good morning", YOU), []);
  s.setDoorGreeting(morning.id, "good morning, morning love", YOU);
  assert.throws(() => s.setDoorGreeting(morning.id, " , !! ", YOU), /a word or two/);
  assert.deepEqual(s.greet("hello there", YOU), []);
  const ticked = s.greet("Morning love! slept well", YOU);
  assert.deepEqual(
    ticked.map((d) => d.label),
    ["Morning"],
  );
  const day = s.day(undefined, "agent");
  assert.deepEqual(day.doors!.find((d) => d.id === morning.id)!.tick!.by, YOU);
  assert.equal(day.doors!.find((d) => d.id === meds.id)!.tick, null);
  // Already ticked today: the second greeting leaves it be.
  assert.deepEqual(s.greet("good morning again", YOU), []);
  // Tomorrow it ticks again.
  set("2026-11-29T08:00:00Z");
  assert.equal(s.greet("good morning", YOU).length, 1);
  // Turned off: kept in the record, with who changed it.
  s.setDoorGreeting(morning.id, "", AGENT);
  const file = JSON.parse(fs.readFileSync(path.join(dir, "keep", "doors.json"), "utf8"));
  const saved = file.doors.find((d: { id: string }) => d.id === morning.id);
  assert.equal(saved.greeting, null);
  assert.deepEqual(
    saved.greetingWas.map((w: { value: string | null }) => w.value),
    [null, "good morning, morning love"],
  );
  assert.deepEqual(saved.greetingWas[1].by, AGENT);
  // A retired door never ticks.
  s.setDoorGreeting(meds.id, "meds done", YOU);
  s.retireDoor(meds.id, YOU);
  set("2026-11-30T08:00:00Z");
  assert.deepEqual(s.greet("meds done", YOU), []);
});

test("the Keep line says doors, routines, what's owed and who has written, in one line", () => {
  const { s, set } = store("2026-11-28T07:00:00Z");
  const morning = s.addDoor("Morning", YOU);
  s.addDoor("Evening <wind down>", YOU);
  s.addRoutine({ label: "Breakfast", kind: "meal", from: "07:30", to: "09:30" }, YOU);
  s.addRoutine({ label: "Second meal", kind: "meal", from: "17:20", to: "21:00" }, YOU);
  s.addRoutine({ label: "Tablets", kind: "medication", from: "08:00", to: "08:30" }, YOU);
  s.addOwed({ what: "a song", owes: "agent" }, YOU);
  s.addOwed({ what: "a walk", owes: "you" }, AGENT);
  set("2026-11-28T08:12:00Z");
  s.tickDoor(morning.id, true, YOU);
  s.logCare({ kind: "meal", note: "toast" }, YOU);
  s.writeWord("win", "Got up early", YOU);
  set("2026-11-28T09:05:00Z");
  const line = keepLine(s.day(undefined, "agent"), ["Morning"]);
  assert.equal(line.split("\n").length, 1);
  assert.match(line, /^<resonant-keep day="2026-11-28" now="09:05">/);
  assert.ok(line.endsWith("</resonant-keep>"));
  assert.match(line, /Their greeting just ticked Morning\./);
  assert.match(line, /Doors: ticked Morning 08:12 \(them\); still open Evening &lt;wind down&gt;\./);
  assert.match(line, /Routines: later Second meal \(from 17:20\); done Breakfast 08:12; missed Tablets\./);
  assert.match(line, /Owed: you owe them "a song" and they owe you "a walk"\./);
  assert.match(line, /Win: theirs written, yours not yet\. True thing: neither written yet\./);
  // Nothing set up yet: just what's owed and the words.
  const empty = store().s;
  assert.equal(
    keepLine(empty.day(undefined, "agent")),
    '<resonant-keep day="2026-11-28" now="09:00">Owed: nothing open. Win: neither written yet. True thing: neither written yet.</resonant-keep>',
  );
});

test("a part that can't be read says so in the line", () => {
  const { s, dir } = store();
  fs.mkdirSync(path.join(dir, "keep"), { recursive: true });
  fs.writeFileSync(path.join(dir, "keep", "tally.json"), "{ not json");
  s.reload();
  assert.match(keepLine(s.day(undefined, "agent")), /Owed: couldn't be read\./);
});

test("the line goes as a block of its own ahead of the words, and a / command keeps it before", () => {
  const note = '<resonant-keep day="2026-11-28" now="09:00">Owed: nothing open.</resonant-keep>';
  assert.deepEqual(withNoteBlock("", { before: null, content: "hi" }), { before: null, content: "hi" });
  assert.deepEqual(withNoteBlock(note, { before: null, content: "hi" }), {
    before: null,
    content: [
      { type: "text", text: note },
      { type: "text", text: "hi" },
    ],
  });
  const withPic = withNoteBlock(note, { before: null, content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "x" } }] as never });
  assert.equal((withPic.content as { type: string }[])[0].type, "text");
  assert.equal((withPic.content as { type: string }[])[1].type, "image");
  // A command must stay first: the note joins the message just before it.
  const cmd = withNoteBlock(note, withNotes('<resonant-note say="">x</resonant-note>\n\n', "/compact"));
  assert.equal(cmd.content, "/compact");
  assert.equal(cmd.before, `${note}\n\n<resonant-note say="">x</resonant-note>`);
});

test("the person never sees the line: page and server both take it out", () => {
  const raw = `<resonant-keep day="2026-11-28" now="09:00">Doors: none ticked yet.</resonant-keep>\n\n<resonant-context percent="60">Your context window is 60% full.</resonant-context>\n\nGood morning`;
  assert.equal(splitNotes(raw).text, "Good morning");
  assert.equal(
    promptText([
      { type: "text", text: '<resonant-keep day="2026-11-28" now="09:00">x</resonant-keep>' },
      { type: "text", text: "Good morning" },
    ]),
    "Good morning",
  );
});

test("the agent is told about the line only when it comes", () => {
  const base = { machine: "pc", agentName: "Wren", otherMachines: [], dataDir: "/d" };
  assert.match(orientation({ ...base, keep: ["ledger"], keepNote: true }), /<resonant-keep day="\.\.\." now="\.\.\.">: where today stands in Keep's Ledger/);
  assert.doesNotMatch(orientation({ ...base, keep: ["ledger"], keepNote: false }), /resonant-keep/);
  assert.doesNotMatch(orientation({ ...base, keep: ["shelf"], keepNote: true }), /resonant-keep/);
});

test("the line is on with Keep and the Ledger, and can be turned off on its own", () => {
  setKeepSettings({ on: false });
  assert.equal(keepNoteOn(), false);
  setKeepSettings({ on: true });
  assert.equal(keepSettings().note, true);
  assert.equal(keepNoteOn(), true);
  setKeepSettings({ note: false });
  assert.equal(keepNoteOn(), false);
  assert.equal(keepSettings().on, true);
  assert.throws(() => setKeepSettings({ note: "yes" }), /true or false/);
  setKeepSettings({ note: true, shelves: ["shelf"] });
  assert.equal(keepNoteOn(), false);
  setKeepSettings({ shelves: ["ledger", "shelf", "stickers"] });
  assert.equal(keepNoteOn(), true);
  setKeepSettings({ on: false });
  assert.equal(keepNoteNow(), "");
  assert.deepEqual(greetDoors("good morning"), []);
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
const work = path.join(tmp, "keep-note-work");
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
const said = (m: Msg) => {
  const msg = m.message as { type?: string; message?: { content?: { text?: string }[] } };
  return m.type === "sdk" && msg?.type === "assistant" ? (msg.message?.content ?? []).map((b) => b.text ?? "").join("") : "";
};
const saying = (text: string) => (m: Msg) => said(m).includes(text);
const isIdle = (m: Msg) => m.type === "status" && m.status === "idle";

test("the greeting ticks the door, the agent reads the line, and the person's words still name the session", async () => {
  const { s } = store(new Date().toISOString());
  setKeepBackend(s);
  setKeepSettings({ on: true, note: true, shelves: ["ledger", "shelf", "stickers"] });
  try {
    const morning = s.addDoor("Morning", YOU);
    s.setDoorGreeting(morning.id, "good morning", YOU);
    s.addDoor("Evening", YOU);
    const p = await page();
    p.send({ type: "start", clientRef: "keep-1", cwd: work, text: "Good morning love" });
    const id = String((await p.next((m) => m.type === "session_started" && m.clientRef === "keep-1", "session_started")).sessionId);
    await p.next(saying("You said: Good morning love"), "the reply, to the words alone");
    await p.next(isIdle, "idle");
    const tick = s.day(undefined, "you").doors!.find((d) => d.id === morning.id)!.tick;
    assert.deepEqual(tick?.by, YOU);
    // Saved with the line as its own block, ahead of the words.
    const first = (await getSessionMessages(id, { dir: work })).find((m) => m.type === "user");
    const blocks = (first?.message as { content: { type: string; text: string }[] }).content;
    assert.match(blocks[0].text, /^<resonant-keep [^>]*>Their greeting just ticked Morning\. Doors: ticked Morning \d\d:\d\d \(them\); still open Evening\./);
    assert.equal(blocks[1].text, "Good morning love");
    // The session is named by the person's words, not the note.
    const info = (await listSessions({ dir: work })).find((x) => x.sessionId === id);
    assert.equal(info?.firstPrompt, "Good morning love");
    // The next message carries the day as it is now.
    p.mark();
    p.send({ type: "send", sessionId: id, text: "how is the day?" });
    const reply = said(await p.next(saying("Keep says:"), "the Keep line"));
    assert.match(reply, /Doors: ticked Morning \d\d:\d\d \(them\); still open Evening\./);
    assert.doesNotMatch(reply, /greeting just ticked/);
    await p.next(isIdle, "idle");
    // Off in Settings › Keep: no line.
    setKeepSettings({ note: false });
    p.mark();
    p.send({ type: "send", sessionId: id, text: "how is the day?" });
    await p.next(saying("No Keep line came with this message."), "no line");
    await p.next(isIdle, "idle");
  } finally {
    setKeepSettings({ on: false, note: true });
  }
});
