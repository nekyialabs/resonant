import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { tmp } from "./helpers.ts";

process.env.CLOD_TIMEZONE = "Europe/London";
const express = (await import("express")).default;
const auth = await import("../server/auth.ts");
const settings = await import("../server/clod-settings.ts");
const { KeepStore } = await import("../server/keep.ts");
const { registerKeep } = await import("../server/keep-routes.ts");
const { keepServer, setKeepBackend, describe: describeDay } = await import("../server/keep-tools.ts");
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");

const YOU = { kind: "you" } as const;
const AGENT = { kind: "claude", sessionId: "s1" } as const;

/** A store with its own folder and a clock the test moves. */
function store(start = "2026-11-27T09:00:00Z") {
  const dir = fs.mkdtempSync(path.join(tmp, "keep-"));
  let now = new Date(start);
  const changes: number[] = [];
  const s = new KeepStore(dir, () => changes.push(1), () => now);
  return { s, dir, set: (iso: string) => (now = new Date(iso)), changes };
}

test("every entry says who and when, and a removal is kept as a mark", () => {
  const { s, dir } = store();
  const e = s.logCare({ kind: "water" }, YOU);
  assert.equal(e.day, "2026-11-27");
  assert.equal(e.time, "09:00");
  assert.deepEqual(e.by, YOU);
  assert.equal(e.at, "2026-11-27T09:00:00.000Z");
  const m = s.logCare({ kind: "meal", note: "Toast", time: "08:10" }, AGENT);
  assert.equal(m.time, "08:10");
  s.removeCare(m.id, YOU);
  assert.deepEqual(
    s.day(undefined, "you").care!.map((x) => x.kind),
    ["water"],
  );
  // Still in the file, marked.
  const file = JSON.parse(fs.readFileSync(path.join(dir, "keep", "care.json"), "utf8"));
  assert.equal(file.entries.length, 2);
  assert.deepEqual(file.entries[1].removed.by, YOU);
  assert.throws(() => s.logCare({ kind: "mood", value: 7 }, YOU), /1 to 5/);
  assert.throws(() => s.logCare({ kind: "water", day: "2026-12-01" }, YOU), /hasn't come/);
});

test("routine status is worked out from the care log: done at, pending, later, missed", () => {
  const { s, set } = store("2026-11-20T09:00:00Z");
  const tabs = s.addRoutine({ label: "Morning tablets", kind: "medication", from: "08:00", to: "10:00" }, YOU);
  const walk = s.addRoutine({ label: "Walk", kind: "movement", from: "17:00", to: "19:00" }, YOU);
  s.addRoutine({ label: "Lunch", kind: "meal", from: "12:00", to: "14:00" }, YOU);
  assert.throws(() => s.addRoutine({ label: "Bad", kind: "meal", from: "14:00", to: "12:00" }, YOU), /end after/);
  set("2026-11-27T09:30:00Z");
  let d = s.day(undefined, "you");
  const st = (label: string) => d.routines!.find((r) => r.label === label)!.status;
  assert.equal(st("Morning tablets").state, "pending");
  assert.equal(st("Lunch").state, "later");
  // A medication entry in the window counts, even without ticking the routine.
  s.logCare({ kind: "medication", time: "09:10" }, AGENT);
  d = s.day(undefined, "you");
  assert.deepEqual(st("Morning tablets"), { state: "done", time: "09:10", by: AGENT, entryId: d.care![0]!.id });
  set("2026-11-27T19:30:00Z");
  d = s.day(undefined, "you");
  assert.equal(st("Walk").state, "missed");
  // Ticking logs the care it's about.
  s.tickRoutine(walk.id, { time: "18:30" }, YOU);
  d = s.day(undefined, "you");
  assert.equal(st("Walk").state, "done");
  assert.equal(d.care!.find((e) => e.kind === "movement")!.routineId, walk.id);
  // Editing keeps the old shape.
  const r = s.editRoutine(tabs.id, { to: "11:00" }, YOU);
  assert.equal(r.was[0]!.value.to, "10:00");
  const c = s.counts(7);
  assert.equal(c.routines.done >= 2, true);
});

test("nothing written is overwritten: edits keep the old wording with its time", () => {
  const { s, set } = store();
  s.writeWord("win", "Answered the email", YOU);
  set("2026-11-27T10:00:00Z");
  const w = s.writeWord("win", "Answered the email I'd been dodging", YOU);
  assert.equal(w.text, "Answered the email I'd been dodging");
  assert.deepEqual(w.was, [{ value: "Answered the email", by: YOU, at: "2026-11-27T09:00:00.000Z" }]);
  // Each side writes its own.
  s.writeWord("win", "Got the store reading", AGENT);
  const p = s.day(undefined, "you").pairs!;
  assert.equal(p.win.you!.side, "you");
  assert.equal(p.win.agent!.text, "Got the store reading");
  const rule = s.addRule("Water before coffee.", YOU);
  const edited = s.editRule(rule.id, "Water before coffee, always.", AGENT);
  assert.equal(edited.was[0]!.value, "Water before coffee.");
  const door = s.addDoor("Curtains", YOU);
  s.tickDoor(door.id, true, AGENT);
  assert.equal(s.tickDoor(door.id, false, YOU), null);
  assert.equal(s.day(undefined, "you").doors![0]!.tick, null);
});

test("the weekly answers stay sealed from the other side until Sunday", () => {
  const { s, set } = store("2026-11-23T09:00:00Z"); // a Monday
  s.ask("What would you want noticed more?", YOU);
  set("2026-11-25T21:40:00Z");
  s.answer("The hard things done quietly.", YOU);
  set("2026-11-26T08:00:00Z");
  s.answer("The small things right.", AGENT);
  assert.throws(() => s.ask("Something else?", AGENT), /answered/);
  const mine = s.day(undefined, "you").weekly!;
  assert.equal(mine.open, false);
  assert.equal(mine.opens, "2026-11-29");
  assert.equal((mine.you as { text: string }).text, "The hard things done quietly.");
  assert.deepEqual(Object.keys(mine.agent!).sort(), ["at", "by", "sealed"]);
  const theirs = s.day(undefined, "agent").weekly!;
  assert.ok("sealed" in theirs.you!);
  // The agent's tool can't read it either.
  assert.doesNotMatch(describeDay(s.day(undefined, "agent"), "Sage"), /hard things/);
  set("2026-11-29T00:05:00Z");
  const open = s.day(undefined, "agent").weekly!;
  assert.equal(open.open, true);
  assert.equal((open.you as { text: string }).text, "The hard things done quietly.");
  assert.throws(() => s.answer("Changed my mind", YOU), /open/);
});

test("a part that can't be read says so, is never taken as empty, and isn't written over", () => {
  const { s, dir } = store();
  s.addOwed({ what: "A story", owes: "agent" }, YOU);
  const file = path.join(dir, "keep", "tally.json");
  fs.writeFileSync(file, "{ not json");
  s.reload();
  const d = s.day(undefined, "you");
  assert.equal(d.tally, null);
  assert.equal(d.errors[0]!.part, "tally");
  assert.match(d.errors[0]!.error, /Couldn't read the tally .* it isn't empty/);
  // Other parts still answer.
  assert.deepEqual(d.care, []);
  assert.throws(() => s.addOwed({ what: "More", owes: "you" }, YOU), /Couldn't read the tally/);
  assert.equal(fs.readFileSync(file, "utf8"), "{ not json");
  // The care log broken means routines can't say what's done: they say why instead of "missed".
  fs.writeFileSync(path.join(dir, "keep", "care.json"), "[");
  s.reload();
  const d2 = s.day(undefined, "you");
  assert.equal(d2.routines, null);
  assert.ok(d2.errors.some((e) => e.part === "routines"));
});

test("slips left overnight show for the other side, with seen and heart on record; wants close with how it went", () => {
  const { s, set } = store("2026-11-26T22:30:00Z");
  const slip = s.leaveSlip("Sleep well. The kettle's filled.", AGENT);
  assert.throws(() => s.seeSlip(slip.id, AGENT), /only the other side/);
  set("2026-11-27T07:10:00Z");
  const morning = s.day(undefined, "you");
  assert.deepEqual(morning.strip!.slips.map((x) => x.id), [slip.id]);
  assert.equal(s.day(undefined, "agent").strip!.left[0]!.id, slip.id);
  s.heartSlip(slip.id, true, YOU);
  s.heartSlip(slip.id, false, YOU);
  const after = s.day(undefined, "you").strip!.slips[0]!;
  assert.equal(after.heart, null);
  assert.ok(after.seen, "a heart counts as seen");
  assert.deepEqual(after.hearts.map((h) => h.value), [true, false]);

  s.setWant("A slow walk by the river", AGENT);
  s.setWant("A slow walk by the canal", AGENT);
  const w = s.day(undefined, "you").strip!.want.agent!;
  assert.equal(w.text, "A slow walk by the canal");
  assert.equal(w.was[0]!.value, "A slow walk by the river");
  s.closeWant("agent", "Rained, so tea instead.", YOU);
  assert.throws(() => s.setWant("Something else", AGENT), /closed/);
  assert.deepEqual(s.day(undefined, "you").strip!.want.agent!.closed!.by, YOU);

  // A seen slip from two days back doesn't linger; an unseen one does, until it's seen.
  set("2026-11-29T09:00:00Z");
  assert.equal(s.day(undefined, "you").strip!.slips.length, 0);
  const late = s.leaveSlip("Found a song for you.", AGENT);
  set("2026-12-02T09:00:00Z");
  assert.deepEqual(s.day(undefined, "you").strip!.slips.map((x) => x.id), [late.id]);
});

test("the Shelf: want, on, done with a line each; songs with why; recipes cooked; nothing overwritten", () => {
  const { s, set } = store();
  const film = s.addShelf({ kind: "series", title: "Severance" }, YOU);
  assert.equal(film.state, "want");
  s.moveShelf(film.id, "on", AGENT);
  s.thinkShelf(film.id, "The lift scenes get me every time.", YOU);
  s.thinkShelf(film.id, "Better on the second watch.", AGENT);
  s.thinkShelf(film.id, "The lift scenes, every time.", YOU);
  const f = s.shelf().find((x) => x.id === film.id)!;
  assert.deepEqual(f.moves.map((m) => m.state), ["want", "on"]);
  assert.equal(f.thoughts.you!.was[0]!.value, "The lift scenes get me every time.");
  assert.equal(f.thoughts.agent!.text, "Better on the second watch.");

  const song = s.addShelf({ kind: "music", title: "Pink Moon, Nick Drake", note: "For the walk home." }, AGENT);
  assert.equal(song.state, null);
  assert.throws(() => s.moveShelf(song.id, "done", YOU), /doesn't move/);
  assert.throws(() => s.thinkShelf(song.id, "Lovely", YOU), /films, series and books/);
  assert.throws(() => s.addShelf({ kind: "music", title: "x", link: "javascript:alert(1)" }, YOU), /http/);

  const soup = s.addShelf({ kind: "recipe", title: "Leek soup", from: "Gran", body: "Leeks, butter, stock." }, YOU);
  set("2026-11-28T18:00:00Z");
  s.cookedShelf(soup.id, AGENT);
  s.editShelf(soup.id, { body: "Leeks, lots of butter, stock." }, YOU);
  const r = s.shelf().find((x) => x.id === soup.id)!;
  assert.equal(r.cooked.length, 1);
  assert.equal(r.was[0]!.value.body, "Leeks, butter, stock.");

  const fun = s.addShelf({ kind: "fun", title: "Learn the card trick" }, YOU);
  assert.throws(() => s.moveShelf(fun.id, "on", YOU), /to do or done/);
  s.removeShelf(fun.id, YOU);
  assert.equal(s.shelf().some((x) => x.id === fun.id), false);
});

test("the Sticker book: stickers with why, taken back only by the giver; colouring pages keep every fill", () => {
  const { s } = store();
  const st = s.giveSticker({ kind: "star", why: "For drinking all the water." }, AGENT);
  assert.equal(st.to, "you");
  assert.equal(s.giveSticker({ kind: "cup", why: "For the tea." }, YOU).to, "agent");
  for (const kind of ["heart", "paw", "lion", "kitten"]) assert.equal(s.giveSticker({ kind, why: "Ours." }, YOU).kind, kind);
  assert.throws(() => s.giveSticker({ kind: "unicorn", why: "x" }, YOU), /sticker/i);
  assert.throws(() => s.giveSticker({ kind: "moon" }, YOU), /Why/);
  assert.throws(() => s.takeBackSticker(st.id, YOU), /Only whoever gave/);
  s.takeBackSticker(st.id, AGENT);
  assert.equal(s.stickerBook().stickers.length, 5);

  assert.throws(() => s.drawPage({ title: "Fox", svg: "<div></div>" }, AGENT), /svg/);
  const svg = '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="none" stroke="#000"/><rect x="1" y="1" width="2" height="2" fill="none" stroke="#000"/></svg>';
  const page = s.drawPage({ title: "Fox in the ferns", note: "Colour him however you like.", svg }, AGENT);
  s.colour(page.id, 0, "#E89A9A", YOU);
  s.colour(page.id, 0, "#93c1e0", YOU);
  s.colour(page.id, 1, "#f3dc86", YOU);
  s.colour(page.id, 1, null, YOU);
  assert.throws(() => s.colour(page.id, 0, "red", YOU), /#a8c5e0/);
  assert.throws(() => s.colour(page.id, -1, "#000000", YOU), /number/);
  const p = s.stickerBook().pages[0]!;
  assert.deepEqual(p.fills, { 0: "#93c1e0" });
  assert.deepEqual(p.strokes.map((x) => [x.shape, x.colour]), [
    [0, "#e89a9a"],
    [0, "#93c1e0"],
    [1, "#f3dc86"],
    [1, null],
  ]);
  s.removePage(page.id, YOU);
  assert.equal(s.stickerBook().pages.length, 0);
});

test("export and import: plain files out, and back in without overwriting", () => {
  const a = store();
  a.s.logCare({ kind: "water" }, YOU);
  a.s.addRule("Sunday is for the question.", YOU);
  const out = path.join(a.dir, "export");
  const files = a.s.exportTo(out);
  assert.equal(files.length, 13);
  assert.ok(fs.existsSync(path.join(out, "README.txt")));

  const b = store();
  const own = b.s.logCare({ kind: "meal", note: "Mine" }, YOU);
  const first = b.s.importBundle(KeepStore.readFolder(out));
  assert.deepEqual(
    first.filter((r) => r.added).map((r) => [r.part, r.added]),
    [
      ["care", 1],
      ["rules", 1],
    ],
  );
  // Again: everything is already here, and nothing changes.
  const again = b.s.importBundle(b.s.bundle());
  assert.equal(
    again.reduce((n, r) => n + r.added, 0),
    0,
  );
  assert.equal(b.s.day(undefined, "you").care!.find((e) => e.id === own.id)!.note, "Mine");
  assert.throws(() => b.s.importBundle({ hello: 1 }), /isn't a Keep export/);
});

test("cycle: day of the cycle and the next start from the gaps between starts", () => {
  const { s, set } = store("2026-08-07T09:00:00Z");
  for (const [a, b] of [
    ["2026-08-07", "2026-08-11"],
    ["2026-09-04", "2026-09-08"],
    ["2026-10-02", "2026-10-06"],
    ["2026-10-31", "2026-11-04"],
  ]) {
    set(`${a}T09:00:00Z`);
    s.startPeriod(a, YOU);
    set(`${b}T09:00:00Z`);
    s.endPeriod(b, YOU);
  }
  set("2026-11-27T09:00:00Z");
  const c = s.day(undefined, "you").cycle!;
  assert.equal(c.cycleDay, 28);
  assert.deepEqual(c.next, { from: "2026-11-28", to: "2026-11-29", around: "2026-11-28", cycles: 3 });
  assert.equal(c.periodDays, 5);
});

test("the routes: signed in here or through a paired Clod, off until turned on, and the same actions as the tools", async () => {
  const { s } = store();
  const app = express();
  app.use(express.json());
  app.post("/api/login", (req, res) => {
    auth.setSessionCookie(req, res);
    res.json({ ok: true });
  });
  registerKeep(app, s);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  assert.equal((await fetch(`${base}/api/keep/ledger`)).status, 401);
  const cookie = (await fetch(`${base}/api/login`, { method: "POST" })).headers.get("set-cookie")!.split(";")[0]!;
  const call = (method: string, p: string, body?: object) =>
    fetch(base + p, { method, headers: { cookie, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });

  settings.setKeepSettings({ on: false });
  assert.equal((await call("GET", "/api/keep/ledger")).status, 404);
  assert.deepEqual(await (await call("PATCH", "/api/keep/settings", { on: true })).json(), { on: true, shelves: ["ledger", "shelf", "stickers"], note: true });
  assert.equal((await call("POST", "/api/keep/care", { kind: "water" })).status, 200);
  const r = (await (await call("GET", "/api/keep/ledger")).json()) as { ledger: { care: { by: { kind: string } }[] }; week: { care: { water: { total: number } } } };
  assert.equal(r.ledger.care[0]!.by.kind, "you");
  assert.equal(r.week.care.water.total, 1);
  assert.equal((await call("POST", "/api/keep/care", { kind: "nope" })).status, 400);

  // Another of your Clods opens this machine's Keep with its peer key (the relay sends it on).
  const peers = await import("../server/peers.ts");
  const { key } = peers.redeemPairingCode(peers.createPairingCode().code, "pc")!;
  const peer = (method: string, p: string, body?: object) =>
    fetch(base + p, { method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  assert.equal((await peer("POST", "/api/keep/care", { kind: "meal", note: "From the PC" })).status, 200);
  const fromPeer = (await (await peer("GET", "/api/keep/ledger")).json()) as { ledger: { care: { kind: string; note: string | null; by: { kind: string } }[] } };
  const meal = fromPeer.ledger.care.find((e) => e.kind === "meal")!;
  assert.equal(meal.note, "From the PC");
  assert.equal(meal.by.kind, "you");
  assert.equal((await fetch(base + "/api/keep/ledger", { headers: { authorization: "Bearer clodk_wrong" } })).status, 401);

  // The agent's tools write to the same store, as the agent.
  setKeepBackend(s);
  const [c, sv] = InMemoryTransport.createLinkedPair();
  await (keepServer({ sessionId: () => "s9" }).instance as { connect: (t: unknown) => Promise<void> }).connect(sv);
  const client = new Client({ name: "t", version: "1" });
  await client.connect(c);
  after(() => client.close());
  const res = (await client.callTool({ name: "care", arguments: { action: "log", kind: "water" } })) as { content: { text: string }[]; isError?: boolean };
  assert.equal(res.isError, undefined, res.content[0]!.text);
  const look = (await client.callTool({ name: "ledger", arguments: { counts: 7 } })) as { content: { text: string }[] };
  assert.match(look.content[0]!.text, /water ×1 \(by them\)/);
  assert.match(look.content[0]!.text, /water ×1 \(by you\)/);
  assert.match(look.content[0]!.text, /water: 2 glasses/);
  settings.setKeepSettings({ on: false });
});
