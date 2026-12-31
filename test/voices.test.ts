import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { tmp } from "./helpers.ts";

// More than one voice in a recording: who talks when, marked beside the words, never named; off
// until switched on; one person is never made into two by a cough; and a miss changes nothing.

const { Voices, turnsFrom, voiceTag, voicesText } = await import("../server/listen/voices.ts");
const { Hearing, hearAttachments, heardText, wordsText } = await import("../server/hearing.ts");
const settings = await import("../server/clod-settings.ts");

const RAW = [
  { start: 9, end: 14, speaker: 0 },
  { start: 1.04, end: 8, speaker: 3 },
  { start: 14.5, end: 20, speaker: 3 },
  { start: 21, end: 21.6, speaker: 5 },
];
const WORDS = {
  text: "Are you coming? Five minutes.",
  segments: [
    { at: 1, end: 8, text: "Are you coming?" },
    { at: 9, end: 14, text: "Five minutes." },
    { at: 12, end: 18, text: "Fine. Hurry." },
    { at: 30, end: 31, text: "Bye." },
  ],
  language: "en",
  model: "Parakeet",
  voice: { talking: 17, wordsPerMinute: 150, loudness: null, pauses: null, pitch: null },
};

test("voices are numbered by who talks first, and a cough isn't another person", () => {
  const turns = turnsFrom(RAW)!;
  assert.deepEqual(turns, [
    { start: 1, end: 8, voice: 1 },
    { start: 9, end: 14, voice: 2 },
    { start: 14.5, end: 20, voice: 1 },
  ]);
  assert.equal(turnsFrom([RAW[1]!, RAW[3]!]), null, "one person and a slip");
  assert.equal(turnsFrom([]), null);
  assert.equal(voiceTag(turns, 9, 14), "[voice 2] ");
  assert.equal(voiceTag(turns, 12, 18), "[voices 1 and 2] ");
  assert.equal(voiceTag(turns, 30, 31), "");
  assert.match(
    voicesText(turns),
    /2 voices, told apart by how they sound; it can be wrong, and it doesn't know who anyone is\): voice 1 for 0:1[23]; voice 2 for 0:05, first at 0:09\./,
  );
});

const send = async (mode: "words" | "full", voices: unknown, usual: unknown = null) => {
  const ears = {
    locate: async () => ({ command: "here" }),
    listen: async () => ({
      raw: { summary: "Talk.", duration: 31, mix: { speech: 1 }, voices: [{ label: "Speech" }], sounds: [] },
      draw: async () => false,
      layout: null,
    }),
  };
  const speech = { locate: async () => ({ command: "here" }), transcribe: async () => WORDS };
  const hearing = new Hearing(ears as never, speech as never, voices as never);
  const f = { kind: "audio", name: "note.webm", mediaType: "audio/webm", data: "AAAA", voice: true };
  return (await hearAttachments([f], hearing, path.join(tmp, "voices-audio"), mode, usual as never))[0]!.data;
};

test("the agent reads whose words are whose, and a message with two voices leaves the usual alone", async () => {
  const usual = { hear: () => assert.fail("two people aren't anyone's usual") };
  for (const mode of ["words", "full"] as const) {
    const text = await send(mode, { hear: async () => turnsFrom(RAW) }, usual);
    assert.match(text, /\nMore than one person seems to be talking \(2 voices/);
    assert.match(text, /\n0:01 \[voice 1\] Are you coming\?\n0:09 \[voice 2\] Five minutes\.\n0:12 \[voices 1 and 2\] Fine\. Hurry\.\n0:30 Bye\.$/);
  }
  for (const none of [null, { hear: async () => null }]) assert.doesNotMatch(await send("words", none), /More than one|\[voice/);
  assert.match(wordsText({ ...WORDS, segments: [WORDS.segments[1]!], voices: turnsFrom(RAW) }), /: \[voice 2\] Five minutes\.$/);
});

test("singing isn't told apart", async () => {
  const ears = {
    locate: async () => ({ command: "here" }),
    listen: async () => ({
      raw: { summary: "A song.", duration: 31, mix: { singing: 0.8, music: 0.2 }, voices: [], sounds: [] },
      draw: async () => false,
      layout: null,
    }),
  };
  const speech = { locate: async () => ({ command: "here" }), transcribe: async () => WORDS };
  const heard = await new Hearing(ears as never, speech as never, { hear: () => assert.fail("not for songs") }).hear("song.mp3");
  assert.doesNotMatch(heardText(heard), /voice 1/);
});

test("off until switched on; without its models it fetches them and lets the recording through; a miss is no error", async () => {
  const data = fs.mkdtempSync(path.join(tmp, "voices-"));
  let on = false;
  let ran = 0;
  let wave = new Float32Array(16_000 * 20);
  const runner = { voices: async () => (ran++, RAW) };
  const v = new Voices(data, () => on, { runner, decode: async () => wave, baseUrl: "http://127.0.0.1:9" });
  assert.equal(await v.hear("a.webm"), null);
  on = true;
  assert.equal(await v.hear("a.webm"), null, "not here yet");
  assert.equal(ran, 0);
  await assert.rejects(v.prepare());

  fs.mkdirSync(path.join(data, "hearing", "voices"), { recursive: true });
  for (const f of ["voices/model.int8.onnx", "voices/LICENSE", "wespeaker_en_voxceleb_CAM++_LM.onnx"]) fs.writeFileSync(path.join(data, "hearing", f), "x");
  assert.equal((await v.hear("a.webm"))!.length, 3);
  wave = new Float32Array(16_000);
  assert.equal(await v.hear("a.webm"), null, "a second of sound is too short");
  assert.equal(ran, 1);
  const broken = new Voices(data, () => true, {
    runner: { voices: () => Promise.reject(new Error("made-up trouble")) },
    decode: async () => new Float32Array(16_000 * 20),
  });
  assert.equal(await broken.hear("a.webm"), null);
});

test("the setting is off unless it's switched on", () => {
  assert.equal(settings.currentSettings().tellVoicesApart, false);
  assert.equal(settings.updateSettings({ tellVoicesApart: true }).tellVoicesApart, true);
  assert.equal(settings.tellVoicesApart(), true);
  assert.equal(settings.updateSettings({ tellVoicesApart: "yes" }).tellVoicesApart, true, "an odd value changes nothing");
  assert.equal(settings.updateSettings({ tellVoicesApart: false }).tellVoicesApart, false);
});
