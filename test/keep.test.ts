import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { tmp } from "./helpers.ts";

process.env.RESONANT_TIMEZONE = "Europe/London";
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
  assert.deepEqual(st("Morning tablets"), { state: "done", time: "09:10", by: AGENT, entryId: d.care![0]!.id, note: null });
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

test("a routine's status uses its own window and link: a lunch never does the second meal", () => {
  const { s, set } = store("2026-11-20T09:00:00Z");
  const lunch = s.addRoutine({ label: "Lunch", kind: "meal", from: "12:00", to: "16:00" }, YOU);
  const second = s.addRoutine({ label: "Second meal", kind: "meal", from: "17:20", to: "21:00" }, YOU);
  set("2026-11-27T15:17:00Z");
  // Ticking the lunch routine at 15:17, then plain meals: none of it does the second meal.
  s.tickRoutine(lunch.id, {}, YOU);
  s.logCare({ kind: "meal", time: "15:30" }, YOU);
  assert.throws(() => s.tickRoutine(second.id, {}, AGENT), /opens at 17:20/);
  set("2026-11-27T17:00:00Z");
  let d = s.day(undefined, "agent");
  const st = (id: string) => d.routines!.find((r) => r.id === id)!.status;
  assert.equal(st(lunch.id).state, "done");
  assert.equal(st(second.id).state, "later");
  // A meal linked to lunch inside the second window still isn't the second meal.
  s.logCare({ kind: "meal", time: "17:30", routineId: lunch.id }, YOU);
  set("2026-11-27T18:00:00Z");
  d = s.day(undefined, "agent");
  assert.equal(st(second.id).state, "pending");
  // An unlinked meal in its window does it, and that one entry does only one routine.
  const tea = s.logCare({ kind: "meal", time: "17:45" }, YOU);
  d = s.day(undefined, "agent");
  assert.deepEqual(st(second.id), { state: "done", time: "17:45", by: YOU, entryId: tea.id, note: null });
  // Bad times (an import's full timestamp) never count.
  const { s: s2, set: set2 } = store("2026-11-20T09:00:00Z");
  const r2 = s2.addRoutine({ label: "Second meal", kind: "meal", from: "17:20", to: "21:00" }, YOU);
  set2("2026-11-27T22:00:00Z");
  s2.logCare({ kind: "meal", time: "15:17" }, YOU);
  (s2 as unknown as { data: { care: { entries: { time: string }[] } } }).data.care.entries[0]!.time = "2026-11-27T15:17";
  assert.equal(s2.day(undefined, "you").routines!.find((r) => r.id === r2.id)!.status.state, "missed");
  // Ticked after the window: done late.
  s2.tickRoutine(r2.id, {}, YOU);
  const late = s2.day(undefined, "you").routines!.find((r) => r.id === r2.id)!.status;
  assert.equal(late.state, "done");
  assert.equal(late.state === "done" && late.late, true);
  assert.equal(s2.counts(1).routines.late, 1);
});

test("plain routines (chores) are ticked, with or without a window, and any routine can be skipped", () => {
  const { s, set, dir } = store("2026-11-27T09:00:00Z");
  const hoover = s.addRoutine({ label: "Hoover the stairs", kind: null }, YOU);
  assert.equal(hoover.from, null);
  const bins = s.addRoutine({ label: "Bins out", kind: "none", from: "18:00", to: "22:00", days: [5] }, AGENT);
  const walk = s.addRoutine({ label: "Walk", kind: "movement", from: "10:00", to: "12:00" }, YOU);
  assert.throws(() => s.addRoutine({ label: "Meds", kind: "medication" }, YOU), /needs a from and to/);
  assert.throws(() => s.addRoutine({ label: "Half", kind: null, from: "09:00" }, YOU), /both/);
  let d = s.day(undefined, "you");
  const st = (id: string) => d.routines!.find((r) => r.id === id)!.status;
  assert.deepEqual(st(hoover.id), { state: "pending", until: null });
  assert.equal(st(bins.id).state, "later");
  // Windowless ones sort after the ones with a window.
  assert.deepEqual(d.routines!.map((r) => r.label), ["Walk", "Bins out", "Hoover the stairs"]);
  const m = s.tickRoutine(hoover.id, { note: "and the landing" }, YOU);
  assert.ok(!("kind" in m));
  assert.equal(s.tickRoutine(hoover.id, {}, YOU).id, m.id, "ticking twice changes nothing");
  d = s.day(undefined, "you");
  assert.equal(st(hoover.id).state, "done");
  assert.equal(st(hoover.id).state === "done" && st(hoover.id).markId, m.id);
  assert.equal(s.untickRoutine(hoover.id, AGENT), 1);
  d = s.day(undefined, "you");
  assert.equal(st(hoover.id).state, "pending");
  // Skip, with why; ticking takes the skip back; done things can't be skipped.
  s.skipRoutine(walk.id, true, { note: "Rain all morning" }, YOU);
  d = s.day(undefined, "agent");
  assert.equal(st(walk.id).state, "skipped");
  assert.equal(st(walk.id).state === "skipped" && st(walk.id).note, "Rain all morning");
  set("2026-11-27T13:00:00Z");
  d = s.day(undefined, "agent");
  assert.equal(st(walk.id).state, "skipped", "a skipped routine isn't missed");
  assert.equal(s.counts(1).routines.skipped, 1);
  s.skipRoutine(walk.id, false, {}, YOU);
  d = s.day(undefined, "agent");
  assert.equal(st(walk.id).state, "missed");
  s.tickRoutine(walk.id, { time: "11:00" }, YOU);
  assert.throws(() => s.skipRoutine(walk.id, true, {}, YOU), /done already/);
  // Marks are kept in the routines file, taken-back ones too.
  const file = JSON.parse(fs.readFileSync(path.join(dir, "keep", "routines.json"), "utf8"));
  assert.equal(file.marks.length, 2);
  assert.ok(file.marks.every((x: { removed: unknown }) => x.removed));
});

test("care: hygiene, kinds of your own with a label, and edits that keep when it was first logged", () => {
  const { s, set } = store("2026-11-27T08:00:00Z");
  const teeth = s.logCare({ kind: "hygiene", note: "Teeth" }, YOU);
  assert.equal(teeth.label, null);
  assert.throws(() => s.logCare({ kind: "other" }, YOU), /needs a label/);
  const skin = s.logCare({ kind: "other", label: "Skincare", time: "07:45" }, AGENT);
  assert.equal(skin.label, "Skincare");
  set("2026-11-27T09:30:00Z");
  const e = s.editCare(skin.id, { time: "07:30", note: "the new serum" }, YOU);
  assert.equal(e.at, "2026-11-27T08:00:00.000Z", "first logged stays");
  assert.deepEqual(e.edited, { by: YOU, at: "2026-11-27T09:30:00.000Z" });
  assert.deepEqual(e.was, [{ value: { day: "2026-11-27", time: "07:45", value: null, note: null, label: "Skincare" }, by: AGENT, at: "2026-11-27T08:00:00.000Z" }]);
  assert.equal(s.editCare(skin.id, { time: "07:30" }, YOU).was!.length, 1, "no change, nothing kept");
  assert.throws(() => s.editCare(teeth.id, { day: "2026-12-01" }, YOU), /hasn't come/);
  const c = s.counts(7);
  assert.equal(c.care.hygiene.entries, 1);
  assert.deepEqual(c.custom, [{ label: "Skincare", entries: 1, days: 1 }]);
  // A routine about care of your own kind is done by care with its label.
  const r = s.addRoutine({ label: "Skincare", kind: "other", from: "07:00", to: "09:00" }, YOU);
  assert.equal(s.day(undefined, "you").routines!.find((x) => x.id === r.id)!.status.state, "done");
  assert.match(describeDay(s.day(undefined, "agent"), "Wren"), /07:30 other: Skincare "the new serum" \(by you, edited 09:30 by them\)/);
});

test("a door tick carries one line of words, in this machine's time, and doors are told by time ticked", () => {
  const { s, set } = store("2026-11-27T08:10:00Z");
  const outfit = s.addDoor("Choose an outfit", YOU);
  const curtains = s.addDoor("Curtains", YOU);
  set("2026-11-27T08:40:00Z");
  const t = s.tickDoor(outfit.id, true, YOU, undefined, { note: "The green dress" })!;
  assert.equal(t.time, "08:40");
  assert.equal(t.note, "The green dress");
  s.tickDoor(curtains.id, true, AGENT, undefined, { time: "07:55" });
  // A new line changes it and keeps the old one; no line leaves it as it is.
  s.tickDoor(outfit.id, true, AGENT, undefined, { note: "The blue one after all" });
  const again = s.tickDoor(outfit.id, true, YOU)!;
  assert.equal(again.note, "The blue one after all");
  assert.deepEqual(again.was, [{ value: "The green dress", by: AGENT, at: "2026-11-27T08:40:00.000Z" }]);
  const text = describeDay(s.day(undefined, "agent"), "Wren");
  assert.doesNotMatch(text, /UTC/);
  assert.match(text, /Curtains: ticked at 07:55 by you\n- \[\w+\] Choose an outfit: ticked at 08:40 by them: "The blue one after all"/);
  // Older ticks have no time: it's read from when they were written, in this machine's zone.
  (s as unknown as { data: { doors: { ticks: { time?: string }[] } } }).data.doors.ticks.forEach((x) => delete x.time);
  set("2026-06-01T12:00:00Z");
  assert.equal(s.day("2026-11-27", "you").doors!.find((x) => x.id === outfit.id)!.tick!.time, "08:40");
});

test("a period's start can carry a note, and changing it keeps the old one", () => {
  const { s, set } = store("2026-11-27T08:00:00Z");
  const p = s.startPeriod(undefined, YOU, "Came early, cramps in the night");
  assert.equal(p.note, "Came early, cramps in the night");
  set("2026-11-27T09:00:00Z");
  const q = s.notePeriod("Came two days early", AGENT);
  assert.equal(q.was.at(-1)!.value.note, "Came early, cramps in the night");
  assert.match(describeDay(s.day(undefined, "agent"), "Wren"), /on the start: "Came two days early"/);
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
  assert.doesNotMatch(describeDay(s.day(undefined, "agent"), "Wren"), /hard things/);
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

test("the new records come back in through an import: labels, edits, chores and skips, door lines, period notes", () => {
  const a = store("2026-11-27T12:00:00Z");
  const skin = a.s.logCare({ kind: "other", label: "Skincare", time: "08:00" }, YOU);
  a.s.editCare(skin.id, { note: "new serum" }, AGENT);
  const chore = a.s.addRoutine({ label: "Hoover", kind: null }, YOU);
  a.s.tickRoutine(chore.id, {}, YOU);
  const walk = a.s.addRoutine({ label: "Walk", kind: "movement", from: "13:00", to: "14:00" }, YOU);
  a.s.skipRoutine(walk.id, true, { note: "Rain" }, YOU);
  const door = a.s.addDoor("Outfit", YOU);
  a.s.tickDoor(door.id, true, YOU, undefined, { note: "Green dress" });
  a.s.startPeriod(undefined, YOU, "Early");
  const b = store("2026-11-27T12:30:00Z");
  b.s.importBundle(a.s.bundle());
  const d = b.s.day(undefined, "agent");
  assert.equal(d.care![0]!.label, "Skincare");
  assert.equal(d.care![0]!.edited!.by.kind, "claude");
  assert.equal(d.routines!.find((r) => r.id === chore.id)!.status.state, "done");
  assert.equal(d.routines!.find((r) => r.id === walk.id)!.status.state, "skipped");
  assert.equal(d.doors![0]!.tick!.note, "Green dress");
  assert.equal(d.cycle!.current!.note, "Early");
  // A second live mark for the same routine and day is left out.
  const twice = a.s.bundle();
  (twice.parts.routines as { marks: { id: string; routineId: string }[] }).marks.push({ ...(twice.parts.routines as { marks: { id: string; routineId: string }[] }).marks[0]!, id: "dupe0001" });
  const c = store("2026-11-27T12:30:00Z");
  const r = c.s.importBundle(twice).find((x) => x.part === "routines")!;
  assert.equal(r.skipped.length, 1);
  // "other" care needs its label.
  const bad = a.s.bundle();
  delete (bad.parts.care as { entries: { label?: string }[] }).entries[0]!.label;
  assert.throws(() => store().s.importBundle(bad), /needs a label/);
});

test("an import from outside Resonant isn't undone by the running Resonant's next write", () => {
  const running = store();
  running.s.logCare({ kind: "water" }, YOU);
  running.s.writeWord("win", "Walked to the shop", YOU);
  // The CLI: another store on the same folder, as npm run keep -- import makes.
  const cli = new KeepStore(running.dir);
  const src = store("2026-11-20T09:00:00Z");
  src.s.logCare({ kind: "meal", note: "Old ledger soup" }, YOU);
  src.s.addRule("Old rule", AGENT);
  cli.importBundle(src.s.bundle());
  // The running Resonant sees it at once, and its next writes keep it.
  assert.ok(running.s.day("2026-11-20", "you").care!.some((e) => e.note === "Old ledger soup"));
  running.s.logCare({ kind: "meal", note: "Lunch" }, YOU);
  running.s.addRule("New rule", YOU);
  const file = (p: string) => JSON.parse(fs.readFileSync(path.join(running.dir, "keep", `${p}.json`), "utf8"));
  assert.deepEqual(
    file("care").entries.map((e: { note: string | null }) => e.note),
    [null, "Old ledger soup", "Lunch"],
  );
  assert.deepEqual(
    file("rules").rules.map((r: { text: string }) => r.text),
    ["Old rule", "New rule"],
  );
});

test("a write never lands over a file something else changed in the moment between", () => {
  const { s, dir } = store();
  s.logCare({ kind: "water" }, YOU);
  const f = path.join(dir, "keep", "care.json");
  const outside = JSON.parse(fs.readFileSync(f, "utf8"));
  outside.entries.push({ ...outside.entries[0], id: "outside1" });
  // Read for a change, then the file moves under it before the save.
  const care = (s as unknown as { get: (p: string) => { entries: unknown[] } }).get("care");
  care.entries.push({ id: "mine" });
  fs.writeFileSync(`${f}.x`, JSON.stringify(outside));
  fs.renameSync(`${f}.x`, f);
  assert.throws(() => (s as unknown as { save: (p: string) => void }).save("care"), /changed outside Resonant just now/);
  const ids = JSON.parse(fs.readFileSync(f, "utf8")).entries.map((e: { id: string }) => e.id);
  assert.equal(ids.length, 2);
  assert.ok(ids.includes("outside1"));
  // Read again: the next write builds on it.
  s.logCare({ kind: "meal" }, YOU);
  assert.equal(JSON.parse(fs.readFileSync(f, "utf8")).entries.length, 3);
});

test("a part whose file goes missing while Resonant runs is unreadable, not empty", () => {
  const { s, dir } = store();
  s.logCare({ kind: "water" }, YOU);
  fs.renameSync(path.join(dir, "keep", "care.json"), path.join(dir, "keep", "care.moved"));
  assert.throws(() => s.logCare({ kind: "meal" }, YOU), /has gone/);
  assert.throws(() => s.logCare({ kind: "meal" }, YOU), /has gone/);
  assert.ok(!fs.existsSync(path.join(dir, "keep", "care.json")));
  // Back where it was: read again by itself.
  fs.renameSync(path.join(dir, "keep", "care.moved"), path.join(dir, "keep", "care.json"));
  s.logCare({ kind: "meal" }, YOU);
  assert.equal(s.day(undefined, "you").care!.length, 2);
});

test("an import runs the write methods' checks, and nothing comes in if one fails", () => {
  const src = store();
  const tea = src.s.addRoutine({ label: "Tea", kind: "water", from: "08:00", to: "10:00" }, YOU);
  src.s.tickRoutine(tea.id, {}, YOU);
  const door = src.s.addDoor("Morning", YOU);
  src.s.tickDoor(door.id, true, YOU);
  src.s.writeWord("true", "Tired but here", AGENT);
  src.s.logCycleDay({ flow: "light", mood: 3 }, YOU);
  src.s.giveSticker({ kind: "paw", why: "Fed the cat" }, AGENT);
  const good = src.s.bundle();
  const bad = (edit: (parts: Record<string, Record<string, Record<string, unknown>[]>>) => void) => {
    const b = structuredClone(good) as unknown as { parts: Record<string, Record<string, Record<string, unknown>[]>> };
    edit(b.parts);
    return b;
  };

  const dest = store();
  const fails = (b: unknown, re: RegExp) => assert.throws(() => dest.s.importBundle(b), re);
  fails(
    bad((p) => (p.care.entries[0].kind = "nap")),
    /What was logged must be one of/,
  );
  fails(
    bad((p) => (p.care.entries[0].time = "25:00")),
    /The time must be a time/,
  );
  fails(
    bad((p) => (p.care.entries[0].day = "2027-01-01")),
    /hasn't come yet/,
  );
  fails(
    bad((p) => (p.care.entries[0].value = 40)),
    /Water is a number of glasses/,
  );
  fails(
    bad((p) => (p.care.entries[0].routineId = "nope")),
    /The routine it ticked \(nope\) isn't in Keep or in this import/,
  );
  fails(
    bad((p) => (p.doors.ticks[0].doorId = "gone")),
    /The door it ticks/,
  );
  fails(
    bad((p) => (p.routines.routines[0].from = "11:00")),
    /end after it starts/,
  );
  fails(
    bad((p) => (p.pairs.words[0].side = "you")),
    /written by its own side/,
  );
  fails(
    bad((p) => (p.pairs.words[0].text = "x".repeat(601))),
    /longer than 600/,
  );
  fails(
    bad((p) => (p.cycle.days[0].mood = 9)),
    /1 to 5/,
  );
  fails(
    bad((p) => (p.stickers.stickers[0].to = "agent")),
    /other side/,
  );
  fails(
    bad((p) => (p.care.entries[0].by = { kind: "someone" })),
    /Who wrote it/,
  );
  fails(
    bad((p) => (p.rules.rules = [{ text: "No id" }])),
    /needs an id/,
  );
  // Every problem is listed at once.
  assert.throws(
    () =>
      dest.s.importBundle(
        bad((p) => {
          p.care.entries[0].time = "nine";
          p.doors.ticks[0].day = "yesterday";
        }),
      ),
    (err: Error) => /2 records don't pass/.test(err.message) && /care\.entries\[0\]/.test(err.message) && /doors\.ticks\[0\]/.test(err.message),
  );
  // Nothing came in from any of those.
  assert.equal(fs.existsSync(path.join(dest.dir, "keep", "care.json")), false);
  assert.equal(fs.existsSync(path.join(dest.dir, "keep", "routines.json")), false);
  // The good one does.
  const r = dest.s.importBundle(good);
  assert.equal(
    r.reduce((n, x) => n + x.added, 0),
    7,
  );
});

test("an import leaves out a second record for a one-a-day key, and says so", () => {
  const dest = store();
  const door = dest.s.addDoor("Morning", YOU);
  dest.s.tickDoor(door.id, true, YOU);
  dest.s.writeWord("win", "Here already", YOU);
  dest.s.logCycleDay({ flow: "light" }, YOU);
  const stamp = { by: YOU, at: "2026-11-27T08:00:00.000Z" };
  const word = (id: string, kind: string, side: string, by: object, txt: string) => ({
    id,
    day: "2026-11-27",
    kind,
    side,
    text: txt,
    by,
    at: stamp.at,
    was: [],
  });
  const bundle = {
    format: "clod-keep",
    version: 1,
    parts: {
      doors: {
        doors: [],
        ticks: [
          { id: "t1", doorId: door.id, day: "2026-11-27", ...stamp, removed: null },
          { id: "t2", doorId: door.id, day: "2026-11-26", ...stamp, removed: null },
          { id: "t3", doorId: door.id, day: "2026-11-26", ...stamp, removed: null },
          { id: "t4", doorId: door.id, day: "2026-11-26", ...stamp, removed: stamp },
        ],
      },
      pairs: {
        words: [
          word("w1", "win", "you", YOU, "From the old ledger"),
          word("w2", "true", "agent", AGENT, "One"),
          word("w3", "true", "agent", AGENT, "Two"),
          word("w4", "win", "agent", AGENT, "Theirs"),
        ],
      },
      cycle: {
        periods: [],
        days: [{ id: "c1", day: "2026-11-27", flow: "heavy", symptoms: [], mood: null, energy: null, note: null, ...stamp, was: [] }],
      },
    },
  };
  const check = dest.s.importBundle(bundle, { check: true });
  // Checking writes nothing.
  assert.equal(dest.s.day(undefined, "you").pairs!.true.agent, null);
  const report = dest.s.importBundle(bundle);
  assert.deepEqual(check, report);
  const by = Object.fromEntries(report.map((x) => [x.part, x]));
  assert.equal(by.doors.added, 2); // t2, and t4 (a removed tick)
  assert.deepEqual(
    by.doors.skipped.map((x) => x.id),
    ["t1", "t3"],
  );
  assert.match(by.doors.skipped[0].why, /Keep has a tick for that door on 2026-11-27 already/);
  assert.match(by.doors.skipped[1].why, /this import has a tick for that door on 2026-11-26 twice/);
  assert.deepEqual(
    by.pairs.skipped.map((x) => x.id),
    ["w1", "w3"],
  );
  assert.equal(by.cycle.skipped[0].id, "c1");
  const day = dest.s.day("2026-11-27", "you");
  assert.equal(day.pairs!.win.you!.text, "Here already");
  assert.equal(day.pairs!.true.agent!.text, "One");
  assert.equal(day.pairs!.win.agent!.text, "Theirs");
  assert.equal(day.cycle!.log!.flow, "light");
  // Again: all here by id now, or left out again; nothing doubles.
  const again = dest.s.importBundle(bundle);
  assert.equal(
    again.reduce((n, x) => n + x.added, 0),
    0,
  );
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

test("the routes: signed in here or through a paired Resonant, off until turned on, and the same actions as the tools", async () => {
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
  // The new pieces, through the tools and the page's routes.
  const tool = async (name: string, args: Record<string, unknown>) => {
    const out = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    assert.equal(out.isError, undefined, out.content[0]!.text);
    return out.content[0]!.text;
  };
  const chore = /\[(\w+)\]/.exec(await tool("routine", { action: "add", label: "Water the plants", kind: "none" }))![1]!;
  assert.match(await tool("routine", { action: "skip", id: chore, note: "Rained" }), /Skipped/);
  assert.match(await tool("ledger", {}), /Water the plants \(plain, any time, every day\): skipped \(by you\): "Rained"/);
  assert.match(await tool("routine", { action: "tick", id: chore }), /done/);
  assert.match(await tool("care", { action: "log", kind: "other", label: "Nails" }), /other: Nails/);
  const door = /\[(\w+)\]/.exec(await tool("door", { action: "add", label: "Outfit" }))![1]!;
  assert.match(await tool("door", { action: "tick", id: door, line: "Jeans and the yellow jumper" }), /^Ticked at \d\d:\d\d: "Jeans and the yellow jumper"$/);
  assert.equal((await call("PUT", `/api/keep/doors/${door}/tick`, { done: true, note: "The yellow jumper" })).status, 200);
  assert.equal((await call("PUT", `/api/keep/routines/${chore}/skip`, { on: true })).status, 400, "done already");
  assert.equal((await call("POST", `/api/keep/routines/${chore}/untick`, {})).status, 200);
  const entry = s.day(undefined, "you").care!.find((e) => e.kind === "other")!;
  assert.equal((await call("PATCH", `/api/keep/care/${entry.id}`, { note: "Painted" })).status, 200);
  assert.equal(s.day(undefined, "you").care!.find((e) => e.id === entry.id)!.edited!.by.kind, "you");
  settings.setKeepSettings({ on: false });
});
