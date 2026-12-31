import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, test } from "node:test";
import express from "express";
import { tmp } from "./helpers.ts";

// Your usual: off until switched on, numbers only, five voice messages before it compares, what
// differs without what it means, and forgotten at the press of a button.

const { Usual, registerUsual, ENOUGH } = await import("../server/usual.ts");
const { hearAttachments } = await import("../server/hearing.ts");
const auth = await import("../server/auth.ts");

let n = 0;
const fileFor = () => path.join(tmp, `usual-${++n}`, "usual.json");
const voice = (pace: number, over: object = {}) => ({
  talking: 30,
  wordsPerMinute: pace,
  loudness: { median: -20, low: -30, high: -15, change: 0 },
  pauses: { count: 3, perMinute: 6, average: 0.8, longest: 1.2, longestAt: 4 },
  pitch: { median: 190, low: 170, high: 220 },
  ...over,
});
const PACES = [150, 155, 160, 165, 170];

test("off until switched on: nothing is compared, and nothing is kept", () => {
  const file = fileFor();
  const u = new Usual(file);
  for (const p of PACES) assert.equal(u.hear(voice(p), "M"), null);
  assert.deepEqual(u.info(), { on: false, notes: 0, enough: ENOUGH });
  assert.equal(fs.existsSync(file), false);
});

test("after five voice messages it says what differs and what is as usual, and never what it means", () => {
  const u = new Usual(fileFor());
  u.set(true);
  for (const p of PACES) assert.equal(u.hear(voice(p), "M"), null, "still learning");
  assert.equal(
    u.hear(voice(128, { pauses: { count: 7, perMinute: 14, average: 1, longest: 2, longestAt: 3 } }), "M"),
    "Against their usual (their last 5 voice messages; measured, not interpreted): pace 128, usually 152 to 168 words a minute; pauses 14, usually 5 to 7 a minute; as usual: pitch (184 to 196 Hz), talking for (0:24 to 0:36).",
  );
  assert.match(u.hear(voice(160), "M")!, /interpreted\): all as usual: pace \(/);
  assert.equal(u.info().notes, 7, "each one counts for the next");
});

test("short messages don't count, a missing measure is left out, and another speech model learns afresh", () => {
  const u = new Usual(fileFor());
  u.set(true);
  for (const p of PACES) u.hear(voice(p), "M");
  assert.equal(u.hear(voice(100, { talking: 4 }), "M"), null);
  assert.equal(u.info().notes, 5);
  assert.doesNotMatch(u.hear(voice(160, { pitch: null }), "M")!, /pitch/);
  assert.equal(u.hear(voice(100), "Other"), null);
  assert.equal(u.info().notes, 1);
});

test("only numbers are kept, the latest sixty, and forgetting clears them", () => {
  const file = fileFor();
  const u = new Usual(file);
  u.set(true);
  for (let i = 0; i < 70; i++) u.hear(voice(150 + (i % 5)), "M");
  const kept = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(kept.notes.length, 60);
  assert.deepEqual(Object.keys(kept.notes[0]).sort(), ["by", "pace", "pauses", "pitch", "talking"]);
  const again = new Usual(file);
  assert.deepEqual(again.info(), { on: true, notes: 60, enough: 5 });
  again.forget();
  assert.deepEqual(new Usual(file).info(), { on: true, notes: 0, enough: 5 }, "still on, starting over");
  fs.writeFileSync(file, '{"on":true,"notes":[null,{"talking":"x"},{"talking":9}]}');
  assert.equal(new Usual(file).info().notes, 1, "a damaged file doesn't stop it");
});

test("a voice message reaches the agent with the comparison beside its measures; other audio isn't compared", async () => {
  const words = { text: "hello there", segments: [{ at: 0, end: 30, text: "hello there" }], language: "en", model: "Parakeet", voice: voice(128) };
  const heard = {
    summary: "Talk.",
    duration: 30,
    mix: { speech: 1 },
    voices: ["Speech"],
    instruments: [],
    genres: [],
    sounds: [],
    tempo: null,
    key: null,
    words,
    heardAt: "",
  };
  const hearing = { hearWords: async () => words, hearWithPicture: async () => heard };
  const asked: string[] = [];
  const usual = { hear: (v: { wordsPerMinute: number | null }, by: string) => (asked.push(`${by} ${v.wordsPerMinute}`), "Against their usual: made up.") };
  const send = async (mode: "words" | "full", over = {}) => {
    const f = { kind: "audio", name: "note.webm", mediaType: "audio/webm", data: "AAAA", voice: true, ...over };
    return (await hearAttachments([f], hearing as never, path.join(tmp, "usual-audio"), mode, usual))[0]!.data;
  };
  for (const mode of ["words", "full"] as const) assert.match(await send(mode), /Voice \(measured[^\n]+\nAgainst their usual: made up\.\n(.*\n)*Words /);
  assert.deepEqual(asked, ["Parakeet 128", "Parakeet 128"]);
  assert.doesNotMatch(await send("full", { voice: false }), /Against their usual/, "an audio file someone sent isn't their voice message");
  assert.equal(asked.length, 2);
});

test("the routes: signed in only, on and off, and forget", async () => {
  const u = new Usual(fileFor());
  const app = express();
  app.use(express.json());
  app.post("/api/login", (req, res) => {
    auth.setSessionCookie(req, res);
    res.json({ ok: true });
  });
  registerUsual(app, u);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  assert.equal((await fetch(`${base}/usual`)).status, 401);
  const cookie = (await fetch(`${base}/login`, { method: "POST" })).headers.get("set-cookie")!.split(";")[0]!;
  const ask = (method: string, body?: unknown) =>
    fetch(`${base}/usual`, { method, headers: { cookie, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  assert.equal((await ask("PATCH", { on: "yes" })).status, 400);
  assert.deepEqual(await (await ask("PATCH", { on: true })).json(), { on: true, notes: 0, enough: 5 });
  u.hear(voice(150), "M");
  assert.deepEqual(await (await ask("GET")).json(), { on: true, notes: 1, enough: 5 });
  assert.deepEqual(await (await ask("DELETE")).json(), { on: true, notes: 0, enough: 5 });
});
