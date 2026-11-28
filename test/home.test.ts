import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { tmp } from "./helpers.ts";

const { HomeStore, NOTES_PER_SIDE, EARLIER_DAYS, MAX_PINNED, isPinned, cleanCard, mergeCards } = await import("../server/home.ts");
const { homeServer, setHomeBackend } = await import("../server/home-tools.ts");
const { registerHome, PlanLimits, command } = await import("../server/home-routes.ts");
const auth = await import("../server/auth.ts");
const express = (await import("express")).default;
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");

const THIS = "77777777-7777-4777-8777-777777777777";
let dirNo = 0;
const fresh = (changed?: () => void) => new HomeStore(fs.mkdtempSync(path.join(tmp, `home-${++dirNo}-`)), changed);

test("notes are capped per side; the oldest moves to earlier, and a removed note stays gone", () => {
  let changes = 0;
  const s = fresh(() => changes++);
  for (let i = 1; i <= NOTES_PER_SIDE + 2; i++) s.addNote({ from: "you", text: `mine ${i}` });
  s.addNote({ from: "claude", text: "his" });
  const h = s.get();
  assert.equal(h.notes.filter((n) => n.from === "you").length, NOTES_PER_SIDE);
  assert.equal(h.notes.filter((n) => n.from === "claude").length, 1, "the other side keeps its notes");
  assert.deepEqual(
    h.earlier.map((n) => n.text),
    ["mine 2", "mine 1"],
  );
  assert.ok(changes > 0);

  // The dismiss that sticks: gone from disk too, not only from the page.
  const gone = h.notes[0]!.id;
  s.removeNote(gone);
  assert.ok(!s.get().notes.some((n) => n.id === gone));
  const again = new HomeStore(path.dirname(path.join((s as unknown as { file: string }).file)));
  assert.ok(!again.get().notes.some((n) => n.id === gone), "still gone after a restart");
});

test("earlier notes go after 30 days, but voices and kept notes stay; expired cards go too", () => {
  const dir = fs.mkdtempSync(path.join(tmp, "home-old-"));
  const s = new HomeStore(dir);
  const audio = s.saveFile("hi.ogg", "audio/ogg", Buffer.from("OggS fake"));
  const pic = s.saveFile("sky.png", "image/png", Buffer.from("PNG fake"));
  s.addNote({ from: "claude", text: "", audio });
  s.addNote({ from: "claude", text: "words only" });
  s.addNote({ from: "claude", text: "with a picture", picture: pic });
  const kept = s.addNote({ from: "claude", text: "keep this one" });
  s.keepNote(kept.id, true, { kind: "you" });
  s.clearNotes("claude");
  s.pin({ kind: "status", title: "CI", expiresInMinutes: 1 });
  const file = path.join(dir, "home.json");
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  for (const n of data.earlier) n.retiredAt = new Date(Date.now() - (EARLIER_DAYS + 1) * 86_400_000).toISOString();
  data.pins[0].expiresAt = new Date(Date.now() - 1000).toISOString();
  fs.writeFileSync(file, JSON.stringify(data));
  const later = new HomeStore(dir);
  assert.deepEqual(later.get().earlier.map((n) => n.text).sort(), ["", "keep this one"], "the voice note and the kept note stay");
  assert.equal(later.get().pins.length, 0);
  assert.ok(later.filePath(audio.id), "a voice is kept for good");
  assert.equal(later.filePath(pic.id), null, "a picture goes with its note");
});

test("a note can carry a picture; pinned notes stay up, and taking one down keeps who and when", () => {
  const s = fresh();
  const pic = s.saveFile("garden.jpg", "image/jpeg", Buffer.from("JPEG fake"));
  const first = s.addNote({ from: "you", picture: pic });
  assert.equal(first.picture?.mime, "image/jpeg");
  assert.equal(s.fileInfo(pic.id)?.name, "garden.jpg", "the page can fetch the note's picture");
  assert.throws(() => s.addNote({ from: "you", picture: s.saveFile("a.ogg", "audio/ogg", Buffer.from("x")) }), /Only a picture/);
  assert.throws(() => s.addNote({ from: "you" }), /needs words, a picture or audio/);

  s.pinNote(first.id, { kind: "claude", sessionId: THIS });
  for (let i = 1; i <= NOTES_PER_SIDE + 2; i++) s.addNote({ from: "you", text: `mine ${i}` });
  let h = s.get();
  assert.ok(h.notes.some((n) => n.id === first.id), "a pinned note doesn't roll off");
  assert.equal(h.notes.filter((n) => n.from === "you").length, NOTES_PER_SIDE + 1, "six on the wall, plus the pinned one");
  assert.ok(isPinned(h.notes.find((n) => n.id === first.id)!));
  assert.throws(() => s.removeNote(first.id), /pinned\. Take it down first/);
  assert.equal(s.clearNotes("you"), NOTES_PER_SIDE, "clearing leaves the pinned one up");
  assert.ok(s.get().notes.some((n) => n.id === first.id));

  // Back to a full wall, then take it down: it rejoins its side and, being oldest, rolls off.
  for (let i = 1; i <= NOTES_PER_SIDE; i++) s.addNote({ from: "you", text: `again ${i}` });
  const down = s.unpinNote(first.id, { kind: "you" });
  assert.equal(down.pins?.length, 1);
  assert.equal(down.pins![0]!.up.by.kind, "claude");
  assert.equal(down.pins![0]!.down?.by.kind, "you");
  assert.ok(down.pins![0]!.down?.at);
  h = s.get();
  const gone = h.earlier.find((n) => n.id === first.id)!;
  assert.ok(gone, "taken down from a full wall, it moves to earlier notes");
  assert.equal(gone.pins![0]!.down?.by.kind, "you", "the record goes with it");
  assert.throws(() => s.unpinNote(first.id, { kind: "you" }), /isn't pinned/);

  // Pinning an earlier note brings it back up.
  s.pinNote(first.id, { kind: "you" });
  assert.ok(s.get().notes.some((n) => n.id === first.id && isPinned(n)));
  assert.equal(s.get().notes.find((n) => n.id === first.id)!.pins!.length, 2, "both times are on record");
});

test("pins are capped; edits keep the old wording; Claude can't remove a kept note or the person's voice", () => {
  const s = fresh();
  const ids = Array.from({ length: MAX_PINNED + 1 }, (_, i) => s.addNote({ from: i % 2 ? "you" : "claude", text: `n${i}` }).id);
  for (const id of ids.slice(0, MAX_PINNED)) s.pinNote(id, { kind: "you" });
  assert.throws(() => s.pinNote(ids[MAX_PINNED]!, { kind: "you" }), new RegExp(`already ${MAX_PINNED} pinned`));

  const mine = s.addNote({ from: "claude", text: "First try." });
  s.editNote(mine.id, "Second try.", "claude");
  const edited = s.editNote(mine.id, "Third.", "claude");
  assert.deepEqual(edited.history?.map((x) => x.text), ["First try.", "Second try."]);
  assert.equal(edited.history?.[0]?.at, mine.createdAt);

  const claude = { kind: "claude" as const, sessionId: THIS };
  const voice = s.addNote({ from: "you", audio: s.saveFile("v.webm", "audio/webm", Buffer.from("x")) });
  assert.throws(() => s.removeNote(voice.id, claude), /person's voice/);
  const kept = s.addNote({ from: "claude", text: "Keep me" });
  s.keepNote(kept.id, true, { kind: "you" });
  assert.throws(() => s.removeNote(kept.id, claude), /kept for good/);
  assert.throws(() => s.keepNote(kept.id, false, claude), /Only they can let it go/);
  const let_ = s.keepNote(kept.id, false, { kind: "you" });
  assert.equal(let_.kept, null);
  assert.equal(let_.letGo?.by.kind, "you");
  s.removeNote(voice.id);
  assert.ok(!s.get().notes.some((n) => n.id === voice.id), "the person can remove their own voice note");
});

test("your own orb and face are yours alone, and travel with your card", () => {
  const s = fresh();
  assert.throws(() => s.setYourOrb({ orb: { color: "teal" } }, { kind: "claude", sessionId: THIS }), /yours alone/);
  const card = s.setYourOrb({ orb: { color: "lavender", shape: "halo" }, face: "(◕‿◕)" }, { kind: "you" });
  assert.equal(card.orb?.color, "lavender");
  assert.equal(card.orb?.shape, "halo");
  assert.equal(card.face, "(◕‿◕)");
  assert.ok(card.stamps?.orb && card.stamps?.face);
  assert.throws(() => s.setYourOrb({ orb: { color: "plaid" as never } }, { kind: "you" }), /orb colour/);
  s.setYourOrb({ orb: { motion: "surge" } }, { kind: "you" });
  assert.equal(s.get().card.orb?.shape, "halo", "a patch keeps what isn't changed");

  // Another machine's card: a newer orb wins, an older one doesn't, and a clear travels too.
  const other = structuredClone(s.get().card);
  const later = new Date(Date.now() + 60_000).toISOString();
  other.orb = { color: "rose", shape: null, intensity: null, motion: null, blend: null };
  other.stamps = { ...other.stamps, orb: later };
  other.face = null;
  other.stamps.face = later;
  assert.ok(s.adoptCard(cleanCard(JSON.parse(JSON.stringify(other)))));
  assert.equal(s.get().card.orb?.color, "rose");
  assert.equal(s.get().card.face, undefined, "the face cleared on the other machine is cleared here");
  const merged = mergeCards(s.get().card, { ...other, orb: { color: "gold", shape: null, intensity: null, motion: null, blend: null }, stamps: { ...other.stamps, orb: "2000-01-01T00:00:00.000Z" } });
  assert.equal(merged.orb?.color, "rose", "an older orb doesn't win");
  assert.equal(cleanCard({ orb: { color: "plaid" }, face: "  ", fields: {} }).orb, undefined, "a bad orb from another machine is left off");
});

test("with a name source (Settings), Home shows and changes the agent's name there", () => {
  let name = "Claude";
  const dir = fs.mkdtempSync(path.join(tmp, `home-${++dirNo}-`));
  // Before the name moved to Settings, Home kept its own.
  fs.writeFileSync(path.join(dir, "home.json"), JSON.stringify({ companion: "Sage" }));
  const h = new HomeStore(dir, undefined, { get: () => name, set: (n) => void (name = n) });
  assert.equal(h.legacyCompanion, "Sage");
  assert.equal(h.get().companion, "Claude");
  h.setCompanion("  Wren ");
  assert.equal(name, "Wren");
  assert.equal(h.get().companion, "Wren");
  assert.throws(() => h.setCompanion(""), /empty/);
  assert.equal(fresh().legacyCompanion, null);
});

test("the mantel keeps what isn't changed, and moving rooms stamps the time", () => {
  const s = fresh();
  s.setMantel({ orb: { color: "lavender", shape: "halo" }, room: "den", note: "Quiet tonight." }, { kind: "claude", sessionId: THIS });
  const first = s.get().mantel;
  assert.equal(first.orb?.color, "lavender");
  assert.ok(first.roomSince);
  s.setMantel({ orb: { motion: "slow-drift" }, face: "( ˘ᵕ˘ )" }, { kind: "claude", sessionId: THIS });
  const m = s.get().mantel;
  assert.equal(m.orb?.shape, "halo");
  assert.equal(m.orb?.motion, "slow-drift");
  assert.equal(m.roomSince, first.roomSince, "same room, same time");
  assert.throws(() => s.setMantel({ room: "attic" }, { kind: "you" }), /must be one of/);
  assert.throws(() => s.setMantel({ orb: { color: "plaid" as never } }, { kind: "you" }), /must be one of/);
});

test("Claude uses the home tools through a real MCP client", async () => {
  const s = fresh();
  setHomeBackend(s);
  const folder = fs.mkdtempSync(path.join(tmp, "home-tools-"));
  fs.writeFileSync(path.join(folder, "hello.mp3"), Buffer.from("ID3 fake mp3"));
  const server = homeServer({ sessionId: () => THIS, cwd: folder });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await (server.instance as { connect: (t: unknown) => Promise<void> }).connect(serverSide);
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(clientSide);
  after(() => client.close());
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    return { text: res.content.map((c) => c.text).join("\n"), isError: Boolean(res.isError) };
  };

  assert.match((await call("mantel", { orb_color: "amber", orb_blend: "lavender", face: "(´｡• ᵕ •｡`)", room: "hearth", mood: "Warm.", note: "Here." })).text, /orb: amber/);
  assert.equal(s.get().mantel.by?.kind, "claude");
  assert.match((await call("card", { set: { outfit: "grey hoodie", energy: "low" } })).text, /outfit: grey hoodie/);
  assert.match((await call("note", { action: "add", text: "For you.", audio_path: "hello.mp3" })).text, /Left note/);
  const note = s.get().notes[0]!;
  assert.equal(note.audio?.mime, "audio/mpeg");
  assert.equal((await call("note", { action: "add", audio_path: "missing.mp3" })).isError, true);
  assert.equal((await call("note", { action: "add", audio_path: "../../../etc/passwd" })).isError, true, "only audio files");
  assert.match((await call("countdown", { action: "add", label: "Christmas", date: "2026-12-25" })).text, /Christmas/);
  assert.equal((await call("countdown", { action: "add", label: "Bad", date: "2026-02-30" })).isError, true);
  assert.match((await call("made", { action: "add", title: "Mockups", why: "so you can see it" })).text, /Added/);
  assert.equal(s.get().made[0]!.link?.kind, "session");
  assert.match((await call("circling", { action: "set", topic: "The home page" })).text, /The home page/);
  assert.deepEqual(s.get().circling[0]!.sessionIds, [THIS]);
  assert.match((await call("command_card", { action: "add", kind: "needs-you", title: "Pick a reaction bar" })).text, /needs-you/);
  const look = (await call("look")).text;
  assert.match(look, /Pick a reaction bar/);
  assert.match(look, /For you\./);
  // Claude can't rewrite the person's note.
  s.addNote({ from: "you", text: "Mine." });
  const mine = s.get().notes.find((n) => n.from === "you")!;
  assert.equal((await call("note", { action: "edit", id: mine.id, text: "Changed" })).isError, true);
  assert.match((await call("note", { action: "remove", id: "nope" })).text, /look/);

  // A picture, pins and keeps, through the same tool.
  fs.writeFileSync(path.join(folder, "sky.png"), Buffer.from("PNG fake"));
  assert.match((await call("note", { action: "add", text: "Look up.", picture_path: "sky.png" })).text, /Left note/);
  const pictured = s.get().notes.find((n) => n.text === "Look up.")!;
  assert.equal(pictured.picture?.mime, "image/png");
  assert.equal((await call("note", { action: "add", picture_path: "hello.mp3" })).isError, true, "only pictures as pictures");
  assert.match((await call("note", { action: "pin", id: mine.id })).text, /Pinned/);
  assert.equal(s.get().notes.find((n) => n.id === mine.id)!.pins![0]!.up.by.kind, "claude");
  assert.match((await call("note", { action: "remove", id: mine.id })).isError ? "refused" : "", /refused/, "a pinned note is taken down first");
  assert.match((await call("note", { action: "keep", id: pictured.id })).text, /Kept/);
  s.setYourOrb({ orb: { color: "lavender" }, face: "(˶ᵔ ᵕ ᵔ˶)" }, { kind: "you" });
  const look2 = (await call("look")).text;
  assert.match(look2, /pinned by you/);
  assert.match(look2, /kept for good by you/);
  assert.match(look2, /\[picture sky\.png, file: .*sky|\[picture sky\.png, file: /);
  assert.match(look2, /their own orb \(theirs alone to set\): lavender; their face: \(˶ᵔ ᵕ ᵔ˶\)/);
  assert.match((await call("note", { action: "unpin", id: mine.id })).text, /Taken down/);
  assert.match((await call("look")).text, /was pinned by you .*taken down by you/);
});

test("the routes need a login, take uploads, and Command lists what waits", async () => {
  const s = fresh();
  const limits = new PlanLimits();
  limits.observe({ type: "rate_limit_event", rate_limit_info: { status: "allowed_warning", rateLimitType: "five_hour", utilization: 0.42, resetsAt: Math.floor(Date.now() / 1000) + 3600 } });
  const runner = {
    sessionId: THIS,
    cwd: "/work",
    permissions: new Map([["r1", { request: { requestId: "r1", toolName: "Bash", input: { command: "npm test" }, title: null, reason: null } }]]),
    openElicitations: [],
    mcp: [{ name: "github", status: "needs-auth" }],
  };
  const app = express();
  app.use(express.json());
  app.post("/api/login", (req, res) => {
    auth.setSessionCookie(req, res);
    res.json({ ok: true });
  });
  registerHome(app, s, { runners: () => [runner as never], limits: () => limits.list() });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  assert.equal((await fetch(`${base}/api/home`)).status, 401);
  const cookie = (await fetch(`${base}/api/login`, { method: "POST" })).headers.get("set-cookie")!.split(";")[0]!;
  const json = (method: string, p: string, body?: object) =>
    fetch(base + p, { method, headers: { cookie, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });

  const up = await fetch(`${base}/api/home/files?name=note.webm`, { method: "POST", headers: { cookie, "content-type": "audio/webm" }, body: Buffer.from("webm bytes") });
  assert.equal(up.status, 201);
  const { file } = await up.json();
  const posted = await json("POST", "/api/home/notes", { audioId: file.id, transcript: "the bit about the garden" });
  assert.equal(posted.status, 201);
  const { home } = await posted.json();
  assert.equal(home.notes[0].transcript, "the bit about the garden");
  const got = await fetch(`${base}/api/home/files/${file.id}`, { headers: { cookie } });
  assert.equal(got.headers.get("content-type"), "audio/webm");
  assert.equal(await got.text(), "webm bytes");
  assert.equal((await fetch(`${base}/api/home/files?name=x.exe`, { method: "POST", headers: { cookie, "content-type": "application/octet-stream" }, body: "MZ" })).status, 400);

  assert.equal((await json("PATCH", "/api/home/card", { fields: { nails: "dark cherry" } })).status, 200);
  assert.equal(s.get().card.by?.kind, "you");
  assert.equal((await json("POST", "/api/home/countdowns", { label: "x", date: "soon" })).status, 400);
  assert.equal((await json("DELETE", "/api/home/notes/nope")).status, 404);

  // A picture on a note, a pin and a keep, and your own orb.
  const upPic = await fetch(`${base}/api/home/files?name=sky.jpg`, { method: "POST", headers: { cookie, "content-type": "image/jpeg" }, body: Buffer.from("jpeg bytes") });
  const pic = (await upPic.json()).file;
  assert.equal((await json("POST", "/api/home/notes", { pictureId: file.id })).status, 400, "a used or wrong upload isn't a picture");
  const withPic = await (await json("POST", "/api/home/notes", { text: "The sky today", pictureId: pic.id })).json();
  const noteId = withPic.note.id;
  assert.equal(withPic.note.picture.mime, "image/jpeg");
  assert.equal(await (await fetch(`${base}/api/home/files/${pic.id}`, { headers: { cookie } })).text(), "jpeg bytes");
  assert.equal((await json("PATCH", `/api/home/notes/${noteId}`, { pinned: true })).status, 200);
  assert.equal((await json("DELETE", `/api/home/notes/${noteId}`)).status, 400, "pinned: take it down first");
  assert.equal((await json("PATCH", `/api/home/notes/${noteId}`, { pinned: false, kept: true })).status, 200);
  const after2 = s.get().notes.find((n) => n.id === noteId)!;
  assert.equal(after2.pins![0]!.down?.by.kind, "you");
  assert.equal(after2.kept?.by.kind, "you");
  assert.equal((await json("PATCH", `/api/home/notes/${noteId}`, {})).status, 400);
  assert.equal((await json("PATCH", "/api/home/card/orb", { orb: { color: "teal", shape: "ember" }, face: "(ᵔᴥᵔ)" })).status, 200);
  assert.equal(s.get().card.orb?.shape, "ember");
  assert.equal((await json("PATCH", "/api/home/card/orb", { orb: { color: "plaid" } })).status, 400);
  assert.equal((await json("PATCH", "/api/home/card/orb", { orb: null, face: null })).status, 200);
  assert.equal(s.get().card.orb, null);

  const cmd = await (await json("GET", "/api/command")).json();
  assert.equal(cmd.approvals[0].request.toolName, "Bash");
  assert.equal(cmd.signIns[0].name, "github");
  assert.equal(cmd.limits[0].utilization, 0.42);
  assert.deepEqual(command(s, { runners: () => [], limits: () => [] }).approvals, []);
});

test("a recording's own type, with its codecs, goes on the wall (Chrome and Safari recorders say \"audio/webm;codecs=opus\")", () => {
  const s = new HomeStore(fs.mkdtempSync(path.join(tmp, "home-codecs-")));
  assert.equal(s.saveFile("voice-note.webm", "audio/webm;codecs=opus", Buffer.from("webm")).mime, "audio/webm");
  assert.equal(s.saveFile("voice-note.m4a", "audio/mp4; codecs=mp4a.40.2", Buffer.from("mp4")).mime, "audio/mp4");
  assert.throws(() => s.saveFile("x", "text/html;charset=utf-8", Buffer.from("<p>")), /Only audio and pictures/);
  assert.throws(() => s.saveFile("voice-note.m4a", "audio/mp4", Buffer.alloc(0)), /empty/);
});
