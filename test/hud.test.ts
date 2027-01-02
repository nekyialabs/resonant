import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { tmp } from "./helpers.ts";

// The agent's HUD: what each line says (hud-parts.ts), when it comes (hud.ts), and both through a
// session with the stand-in Claude Code. Made-up people and machines only.
process.env.RESONANT_TIMEZONE = "Europe/London";
process.env.RESONANT_CLAUDE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-claude", "claude.mjs");

const express = (await import("express")).default;
const { WebSocketServer, WebSocket } = await import("ws");
const auth = await import("../server/auth.ts");
const parts = await import("../server/hud-parts.ts");
const { SessionHud, hudParts, hudPeek, registerHud, setHudSources } = await import("../server/hud.ts");
const { HomeStore } = await import("../server/home.ts");
const { setHomeBackend } = await import("../server/home-tools.ts");
const { KeepStore } = await import("../server/keep.ts");
const { setKeepBackend } = await import("../server/keep-tools.ts");
const { Orchestrator } = await import("../server/orchestrator.ts");
const { setRoutineBackend } = await import("../server/routine-tools.ts");
const { currentSettings, setKeepSettings, updateSettings } = await import("../server/clod-settings.ts");
const { queueNote } = await import("../server/library.ts");
const { inQuietHours, DEFAULT_PREFS } = await import("../server/push.ts");
const { Hub } = await import("../server/hub.ts");
const { promptText } = await import("../server/reactions.ts");
const { sessionHistory } = await import("../server/sessions.ts");
const { splitNotes } = await import("../web/src/transcript.ts");

const YOU = { kind: "you" } as const;
const AGENT = { kind: "claude", sessionId: "s1" } as const;
const H = 3_600_000;
const MIN = 60_000;

let dirNo = 0;
const dir = (what: string) => fs.mkdtempSync(path.join(tmp, `hud-${what}-${++dirNo}-`));
let home = new HomeStore(dir("home"));
let keep = new KeepStore(dir("keep"));
const routines = new Orchestrator({ startNew: async () => "x", sendTo: async () => null, changed: () => {} }, { file: path.join(tmp, "hud-routines.json"), timeZone: "Europe/London" });
setRoutineBackend(routines);

beforeEach(() => {
  setHomeBackend((home = new HomeStore(dir("home"))));
  setKeepBackend((keep = new KeepStore(dir("keep"))));
  // Looked at and set: nothing about Home to ask for unless a test lets it age.
  home.setMantel({ note: "Listening to the rain", orb: { colors: ["amber"], energy: "calm" } }, AGENT);
  home.markLooked();
});

let idNo = 0;
const newId = () => `33333333-3333-4333-8333-${String(++idNo).padStart(12, "0")}`;
/** A session's HUD on a clock the test moves. */
function session(o: { fresh?: boolean; percent?: () => number | null } = {}) {
  const sessionId = newId();
  const mods = new Map<string, string>();
  let now = Date.now();
  const hud = new SessionHud(
    () => {
      const percent = o.percent?.() ?? null;
      return { sessionId, fresh: o.fresh ?? true, mods, context: percent === null ? null : { used: percent * 2000, max: 200_000, percent, model: null, at: now, compactAt: 167_000 } };
    },
    () => new Date(now),
  );
  return {
    hud,
    sessionId,
    mods,
    wait: (ms: number) => void (now += ms),
    says: async (m: Partial<Parameters<typeof hud.next>[0]> = {}) => {
      const text = await hud.next({ who: "person", ...m });
      hud.turnEnded();
      return text;
    },
  };
}

// ---- What each line says ----

test("the top line: the time, how long since you last talked, and what they're on", () => {
  const now = new Date("2026-12-12T08:12:00Z");
  const say = (f: object) => parts.timeWords({ now, ...f }, "Europe/London");
  assert.equal(say({ talked: "2026-12-11T23:10:00Z", device: "phone" }), "Saturday 12 Dec, 08:12 · 9 hours since you last talked · they're on their phone");
  assert.equal(say({ talked: null }), "Saturday 12 Dec, 08:12 · a new chat");
  assert.equal(say({ talked: null, talkedAnywhere: "2026-12-12T07:52:00Z" }), "Saturday 12 Dec, 08:12 · a new chat · 20 minutes since you last talked");
  assert.equal(say({}), "Saturday 12 Dec, 08:12", "a chat from before the HUD doesn't guess");
  // Talked elsewhere meanwhile: only this chat has waited.
  assert.match(say({ talked: "2026-12-09T08:00:00Z", talkedAnywhere: "2026-12-12T08:00:00Z" }), /3 days since you last talked here$/);
  assert.match(say({ talked: "2026-12-12T07:42:00Z", squished: true }), /08:12 · your window was just compacted · 30 minutes since/);
});

test("when a routine woke the agent: where they are, and whether a reply rings their phone", () => {
  const now = new Date("2026-12-13T07:30:00Z");
  const say = (routine: object) => parts.timeWords({ now, routine: { lastSeenAt: "2026-12-12T23:10:00Z", awayMinutes: 500, rings: null, ...routine } }, "Europe/London");
  assert.equal(say({ rings: { phone: true, sound: true } }), "Sunday 13 Dec, 07:30 · a routine woke you · they've been away since Saturday 23:10 · your reply will ring their phone");
  assert.match(say({ rings: { phone: true, sound: false } }), /your reply reaches their phone without a sound \(quiet hours\)$/);
  assert.match(say({ rings: { phone: false, sound: true } }), /will ring their computer$/);
  assert.match(say({}), /your reply waits here, with no notification$/);
  assert.match(say({ passedOn: true }), /your reply may ring their phone$/);
  assert.match(say({ awayMinutes: 2 }), /a routine woke you · they're around · /);
  // The quiet hours are each device's own.
  assert.equal(inQuietHours({ ...DEFAULT_PREFS, quiet: { on: true, from: "22:00", to: "08:00" }, timeZone: "Europe/London" }, now), true);
});

test("their card, what they left, and how you look on Home", async () => {
  home.setCard({ energy: "low", room: "sofa", note: "slept <badly>" }, YOU);
  const now = new Date();
  const them = parts.themLine(home.get(), now)!;
  assert.match(them.words[0]!, /^energy: low · room: sofa · "slept &lt;badly&gt;" \(set \d\d:\d\d\)$/);
  assert.notEqual(them.key, "");
  assert.equal(parts.themLine(home.get(), new Date(Date.now() + 25 * H)), null, "yesterday's card is old news");
  // Set by the agent from what they said in chat: the agent knows.
  home.setCard({ energy: "better" }, AGENT);
  assert.equal(parts.themLine(home.get(), now)!.key, "");

  await new Promise((r) => setTimeout(r, 5));
  home.addNote({ from: "you", text: "The kettle's on" });
  home.addNote({ from: "claude", text: "mine" });
  home.addNote({ from: "you", audio: { id: "aaaaaaaaaaaa", name: "v.webm", mime: "audio/webm", bytes: 3 } });
  const left = parts.leftForYou(home.get(), null, [], now);
  assert.deepEqual(left.map((i) => i.words).sort(), ['left a note on Home: "The kettle\'s on"', "left a voice note on Home"]);
  const from = parts.fromLine(['❤️ on "Sleep well"'], left)!;
  assert.deepEqual(from.words[0], 'reacted ❤️ on "Sleep well"');
  assert.match(from.short, /^they reacted ❤️ on "Sleep well", and they left /);
  assert.match(parts.fromLine(["a", "b", "c", "d", "e"], [])!.words[2]!, /^reacted c, and 2 more$/);

  const look = (hours: number, stale = false) => parts.homeLine(home.get(), stale, new Date(Date.now() + hours * H)).words[0];
  assert.equal(look(0), 'calm amber orb, "Listening to the rain"');
  assert.equal(look(49), 'calm amber orb, "Listening to the rain" (2 days old)');
  assert.match(look(49, true)!, /\(2 days old\)\. Still true\? mantel still_true says so, or change it$/);
  assert.match(parts.homeLine(new HomeStore(dir("empty")).get(), true, now).words[0]!, /isn't set yet/);
});

test("the day in Keep: doors, what's open and later, what's owed, and a part that can't be read", () => {
  let now = new Date("2026-11-28T07:00:00Z");
  const at = dir("ledger");
  const s = new KeepStore(at, () => {}, () => now);
  assert.equal(parts.todayLine(s.day(undefined, "agent")), null, "nothing set up, nothing to say");
  const morning = s.addDoor("Morning", YOU);
  s.addDoor("Evening <wind down>", YOU);
  s.addRoutine({ label: "Breakfast", kind: "meal", from: "07:30", to: "10:00" }, YOU);
  s.addRoutine({ label: "Second meal", kind: "meal", from: "17:20", to: "21:00" }, YOU);
  s.addRoutine({ label: "Tablets", kind: "medication", from: "08:00", to: "08:30" }, YOU);
  s.addOwed({ what: "a song", owes: "agent" }, YOU);
  s.writeWord("win", "Got up early", YOU);
  now = new Date("2026-11-28T09:05:00Z");
  s.tickDoor(morning.id, true, YOU);
  const line = parts.todayLine(s.day(undefined, "agent"), ["Morning"])!;
  assert.equal(
    line.words[0],
    'their greeting ticked Morning · doors 1 of 2 (open: Evening &lt;wind down&gt;) · Breakfast open until 10:00 · Second meal from 17:20 · missed: Tablets · you owe them "a song" · their win is written, yours isn\'t yet',
  );
  assert.equal(line.key, parts.todayLine(s.day(undefined, "agent"))!.key, "the greeting itself isn't a change in the day");
  fs.writeFileSync(path.join(at, "keep", "tally.json"), "{ not json");
  s.reload();
  assert.match(parts.todayLine(s.day(undefined, "agent"))!.words[0]!, /couldn't read: /);
});

test("coming up: the week's dates, what has passed and is still up, and this session's next routine", () => {
  const now = new Date("2026-12-12T08:00:00Z");
  home.addCountdown("vet", "2026-12-14");
  home.addCountdown("Seed swap", "2026-12-01");
  home.addCountdown("Far off", "2099-01-01");
  const mine = newId();
  const run = (o: object) => ({ id: "r", name: "check-in", enabled: true, done: false, nextRun: "2026-12-12T12:00:00Z", target: { kind: "session", sessionId: mine }, ...o });
  const all = { routines: [run({}), run({ name: "other chat", nextRun: "2026-12-12T09:00:00Z", target: { kind: "session", sessionId: newId() } }), run({ name: "paused", enabled: false, nextRun: "2026-12-12T09:00:00Z" })] } as never;
  const line = parts.comingLine(home.get(), null, all, mine, now)!;
  assert.equal(line.words[0], 'vet on Monday · "Seed swap" passed on 1 Dec and is still up · your routine "check-in" at 12:00');
  assert.doesNotMatch(line.key, /check-in/, "a routine that just ran isn't news");
  assert.equal(parts.comingLine(null, null, all, newId(), now), null);
});

test("the mods' status lines, without colours, and a number that ticks over isn't news", () => {
  const line = parts.modsLine([["lamp", "\u001b[32mlit\u001b[0m"], ["almanac", "week 12"], ["empty", "  "]])!;
  assert.equal(line.words[0], "lamp: lit · almanac: week 12");
  assert.equal(line.key, parts.modsLine([["lamp", "lit"], ["almanac", "week 13"]])!.key);
  assert.notEqual(line.key, parts.modsLine([["lamp", "out"], ["almanac", "week 12"]])!.key);
  assert.equal(parts.modsLine([]), null);
});

test("in reach: what works, the longest unused first, with no counts", () => {
  const now = new Date();
  const ago = (days: number) => new Date(now.getTime() - days * 24 * H).toISOString();
  assert.equal(parts.reachLine(["home", "react", "voice"], { react: ago(0.1), voice: ago(6), home: ago(1) }, now)!.words[0], "voice note · Home · react");
  // A background every month is as often as a reaction every day.
  assert.equal(parts.reachLine(["background", "react"], { background: ago(5), react: ago(2) }, now)!.words[0], "react · background");
  assert.equal(parts.reachOf("mcp__home__note"), "home");
  assert.equal(parts.reachOf("Bash"), null);
});

// ---- When it comes ----

test("whole when they arrive, silent when nothing changed, and only what changed in between", async () => {
  const s = session();
  const first = await s.says({ device: "computer" });
  assert.match(first, /^<resonant-hud>\n\w+ \d+ \w+, \d\d:\d\d · a new chat[^\n]* · they're on their computer\nYou, Home {3}calm amber orb, "Listening to the rain"\nIn reach {4}[^\n]*react[^\n]*\n<\/resonant-hud>$/);
  s.wait(5 * MIN);
  assert.equal(await s.says({ device: "computer" }), "");
  // A reaction alone is one short line.
  assert.match(await s.says({ reactions: ['😂 on "the soup"'] }), /^<resonant-hud>\n\d\d:\d\d · they reacted 😂 on "the soup"\n<\/resonant-hud>$/);
  // Another device is worth saying too.
  assert.match(await s.says({ device: "phone" }), /^<resonant-hud>\n\d\d:\d\d · they're on their phone now\n<\/resonant-hud>$/);
  home.setCard({ energy: "low" }, YOU);
  assert.match(await s.says(), /· their card: energy: low \(set \d\d:\d\d\)\n/);
  assert.equal(await s.says(), "", "told once");
  // Away for an hour: the whole of it again, without "a new chat".
  s.wait(2 * H);
  const back = await s.says({ device: "phone" });
  assert.match(back, /2 hours since you last talked · they're on their phone\n/);
  assert.match(back, /\nThem {8}energy: low/);
  assert.match(back, /\nIn reach /);
  assert.doesNotMatch(back, /a new chat/);
});

test("after the window is compacted, the next one is whole again", async () => {
  const s = session();
  await s.says();
  s.wait(MIN);
  assert.equal(await s.says(), "");
  s.hud.squished();
  const text = await s.says();
  assert.match(text, /· your window was just compacted/);
  assert.match(text, /\nIn reach /);
  assert.equal(await s.says(), "", "and then quiet again");
});

test("a note stays until the agent looks; a heart on a slip is told once", async () => {
  const s = session();
  await s.says();
  await new Promise((r) => setTimeout(r, 5));
  home.addNote({ from: "you", text: "On the side" });
  assert.match(await s.says(), /they left a note on Home: "On the side"/);
  assert.equal(await s.says(), "");
  s.wait(2 * H);
  assert.match(await s.says(), /From them {3}left a note on Home/);
  home.markLooked();
  s.wait(2 * H);
  assert.doesNotMatch(await s.says(), /From them/);

  setKeepSettings({ on: true });
  try {
    const slip = keep.leaveSlip("Sleep well", AGENT);
    keep.heartSlip(slip.id, true, YOU);
    assert.match(await s.says(), /hearted your slip "Sleep well"/);
    s.wait(2 * H);
    assert.doesNotMatch(await s.says(), /hearted/);
    assert.doesNotMatch(await session().says(), /hearted/, "nor in another chat");
  } finally {
    setKeepSettings({ on: false });
  }
});

test("an old mantel is asked about once each part of the day", async () => {
  setHomeBackend((home = new HomeStore(dir("old"))));
  home.setMantel({ note: "By the fire" }, AGENT);
  const s = session();
  s.wait(30 * H);
  assert.match(await s.says(), /"By the fire" \(30 hours old\)\. Still true\?/);
  s.wait(MIN);
  assert.equal(await s.says(), "");
});

test("the window is told past half, then as it fills, and each time near the end", async () => {
  let percent = 30;
  const s = session({ percent: () => percent });
  assert.doesNotMatch(await s.says(), /window/);
  percent = 62;
  assert.match(await s.says(), /^<resonant-hud>\n\d\d:\d\d · window 62% full, about 43k left before it compacts\n<\/resonant-hud>$/);
  percent = 64;
  assert.equal(await s.says(), "");
  percent = 82;
  assert.match(await s.says(), /window 82% full/);
  assert.match(await s.says(), /window 82% full/);
});

test("a routine's run hears where they are, and isn't offered what needs them there", async () => {
  const s = session({ fresh: false });
  const text = await s.says({ who: "routine" });
  assert.match(text, /a routine woke you · they're around · your reply waits here, with no notification\n/);
  assert.match(text, /\nIn reach /);
  assert.doesNotMatch(text, /react|gif/);
  s.wait(5 * MIN);
  assert.match(await s.says({ who: "routine" }), /^<resonant-hud>\n[^\n]*a routine woke you[^\n]*\n<\/resonant-hud>$/, "again soon: only the top line");
  // They come back after it: whole again, since it wasn't them the last HUD was for.
  assert.match(await s.says(), /\nIn reach [^\n]*react/);
});

test("each line has its switch, and with all of them off nothing comes", async () => {
  assert.deepEqual(currentSettings().hud, { time: true, them: true, from: true, coming: true, mods: true, reach: true });
  assert.deepEqual(hudParts(), ["time", "window", "them", "from", "home", "coming", "mods", "reach"]);
  try {
    updateSettings({ hud: { reach: false } });
    assert.equal(currentSettings().hud!.reach, false);
    assert.equal(currentSettings().hud!.time, true, "only the one sent changes");
    assert.doesNotMatch(await session().says(), /In reach/);
    updateSettings({ hud: { time: false, them: false, from: false, coming: false, mods: false }, homeNote: false, contextNote: "off" });
    assert.deepEqual(hudParts(), []);
    assert.equal(await session().says(), "");
  } finally {
    updateSettings({ hud: { time: true, them: true, from: true, coming: true, mods: true, reach: true }, homeNote: true, contextNote: null });
  }
  const saved = JSON.parse(fs.readFileSync(path.join(tmp, "data", "settings.json"), "utf8")) as Record<string, unknown>;
  assert.equal("hud" in saved, false, "on is the default, so nothing is stored");
});

test("peeking shows the whole of it and marks nothing as told", async () => {
  const s = session();
  await s.says({ device: "phone" });
  await new Promise((r) => setTimeout(r, 5));
  home.addNote({ from: "you", text: "Look up" });
  await queueNote(s.sessionId, "", "The person reacted", "reaction:a", '❤️ on "Sleep well"');
  for (let i = 0; i < 2; i++) {
    const text = await hudPeek({ sessionId: s.sessionId, mods: new Map([["lamp", "lit"]]) });
    assert.match(text, /they're on their phone\n/);
    assert.match(text, /From them {3}reacted ❤️ on "Sleep well"\n {12}left a note on Home: "Look up"\n/);
    assert.match(text, /Your mods {3}lamp: lit\n/);
  }
  assert.match(await s.says(), /they left a note on Home/, "still news to the next message");
});

test("the person never sees it, and Settings can show the latest", async () => {
  const text = `<resonant-hud>\n08:31 · they reacted 😂 on "a &lt;b&gt;"\n</resonant-hud>`;
  assert.equal(promptText([{ type: "text", text }, { type: "text", text: "Good morning" }]), "Good morning");
  assert.equal(splitNotes(`${text}\nGood morning`).text, "Good morning");

  const app = express();
  app.post("/api/login", (req, res) => {
    auth.setSessionCookie(req, res);
    res.json({ ok: true });
  });
  registerHud(app);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  assert.equal((await fetch(`${base}/api/hud`)).status, 401);
  const cookie = (await fetch(`${base}/api/login`, { method: "POST" })).headers.get("set-cookie")!.split(";")[0]!;
  const said = await session().says({ device: "tablet" });
  const got = (await (await fetch(`${base}/api/hud`, { headers: { cookie } })).json()) as { text: string; at: string };
  assert.equal(got.text, said);
  assert.ok(Date.parse(got.at));
});

// ---- Through a session ----

test("a message brings what it was sent from, and a reaction goes in the HUD instead of a note", async () => {
  // The stand-in's window fills by 35% a turn: the window has a test of its own above.
  updateSettings({ contextNote: "off" });
  after(() => void updateSettings({ contextNote: null }));
  const hub = new Hub();
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  wss.on("connection", (ws) => hub.attach(ws));
  await new Promise((resolve) => wss.once("listening", resolve));
  after(() => {
    hub.shutdown();
    wss.close();
    setHudSources({ gifs: () => false, passedOn: () => false });
  });
  const work = path.join(tmp, "hud-work");
  fs.mkdirSync(work, { recursive: true });
  const ws = new WebSocket(`ws://127.0.0.1:${(wss.address() as AddressInfo).port}`);
  await new Promise((resolve) => ws.once("open", resolve));
  after(() => ws.close());
  type Msg = { type: string; [key: string]: unknown };
  let seen: Msg[] = [];
  ws.on("message", (raw) => void seen.push(JSON.parse(String(raw)) as Msg));
  const until = async <T>(what: string, find: () => T | undefined): Promise<T> => {
    for (const end = Date.now() + 15_000; Date.now() < end; await new Promise((r) => setTimeout(r, 20))) {
      const got = find();
      if (got !== undefined) return got;
    }
    throw new Error(`Timed out waiting for ${what}`);
  };
  const reply = () =>
    until("the reply", () => {
      if (!seen.some((m) => m.type === "status" && m.status === "idle")) return undefined;
      const a = seen.find((m) => m.type === "sdk" && (m.message as { type?: string }).type === "assistant");
      return (a?.message as { message: { content: { text?: string }[] } } | undefined)?.message.content.map((b) => b.text ?? "").join("");
    });
  const ask = async (m: object) => {
    seen = [];
    ws.send(JSON.stringify({ text: "what's on your hud?", ...m }));
    return reply();
  };

  seen = [];
  ws.send(JSON.stringify({ type: "start", clientRef: "hud-1", cwd: work, text: "what's on your hud?", device: "phone" }));
  assert.match(await reply(), /^My HUD says: .* · a new chat[^\n]* · they're on their phone\n/);
  const id = String(seen.find((m) => m.type === "session_started")!.sessionId);
  assert.match(await ask({ type: "send", sessionId: id, device: "phone" }), /^No HUD came/);
  await queueNote(id, "", 'The person reacted ❤️ to your message (id x): "Three beds".', "reaction:x", '❤️ on "Three beds"');
  assert.match(await ask({ type: "send", sessionId: id, device: "computer" }), /^My HUD says: \d\d:\d\d · they're on their computer now · they reacted ❤️ on "Three beds"$/);
  // With that line off, it comes as a note of its own, as it did before there was a HUD.
  updateSettings({ hud: { from: false } });
  try {
    await queueNote(id, "", "The person reacted 🎉 to your message (id y).", "reaction:y", "🎉 on your message");
    await ask({ type: "send", sessionId: id, text: "hello", device: "computer" });
  } finally {
    updateSettings({ hud: { from: true } });
  }
  const saved = fs.readFileSync(await until("the transcript", () => findTranscript(id)), "utf8");
  assert.match(saved, /<resonant-note say=\\"\\">The person reacted 🎉/);
  // Compacted: the next message is whole again, and /compact itself carries none.
  await ask({ type: "send", sessionId: id, text: "/compact", device: "computer" });
  assert.match(await ask({ type: "send", sessionId: id, device: "computer" }), /your window was just compacted[^]*\nIn reach/);
  // What the page reads back has the person's words alone.
  const shown = (await sessionHistory(id, work)).messages.filter((m) => m.type === "user");
  assert.doesNotMatch(JSON.stringify(shown), /resonant-hud/);
});

function findTranscript(id: string): string | undefined {
  const root = path.join(process.env.CLAUDE_CONFIG_DIR!, "projects");
  for (const d of fs.readdirSync(root)) {
    const f = path.join(root, d, `${id}.jsonl`);
    if (fs.existsSync(f)) return f;
  }
  return undefined;
}
