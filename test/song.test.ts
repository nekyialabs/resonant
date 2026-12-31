import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.ts";

// The shape of a song (server/listen/song.ts), on a small made-up song: chords, a bass, drums and
// a tune, put together here so every change has a known time.

const { SAMPLE_RATE } = await import("../server/listen/dsp.ts");
const { songParts, songText, partAt, partName } = await import("../server/listen/song.ts");
const { measureInThread } = await import("../server/listen/music.ts");
const { fromListen, heardText, Hearing, wordsText } = await import("../server/hearing.ts");
const { heardWords } = await import("../server/transcript-items.ts");
const { CloudEars } = await import("../server/listen/cloud.ts");

type Section = { seconds: number; chords: number[][]; level: number; drums?: boolean; tune?: boolean; up?: number; swell?: boolean };
const VERSE = [
  [0, 4, 7],
  [9, 12, 16],
  [5, 9, 12],
  [7, 11, 14],
];
const CHORUS = [
  [5, 9, 12],
  [7, 11, 14],
  [4, 7, 11],
  [9, 12, 16],
];

function song(sections: Section[]): Float32Array {
  let seed = 7;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const out = new Float32Array(Math.round(sections.reduce((n, s) => n + s.seconds, 0) * SAMPLE_RATE));
  const hz = (note: number) => 220 * 2 ** (note / 12);
  let at = 0;
  for (const s of sections) {
    const n = Math.round(s.seconds * SAMPLE_RATE);
    for (let i = 0; i < n; i++) {
      const t = i / SAMPLE_RATE;
      const chord = s.chords[Math.floor(t / 2) % s.chords.length]!;
      const beat = t % 0.5;
      const up = s.up ?? 0;
      let v = 0.8 * Math.sin(2 * Math.PI * hz(chord[0]! + up - 24) * t);
      for (const c of chord) v += 0.4 * Math.sin(2 * Math.PI * hz(c + up) * t) + 0.15 * Math.sin(4 * Math.PI * hz(c + up) * t);
      if (s.tune) v += Math.exp(-(t % 0.25) * 6) * Math.sin(2 * Math.PI * hz(chord[Math.floor(t * 4) % 3]! + up + 12) * t);
      if (s.drums) v += Math.sin(2 * Math.PI * 55 * t) * Math.exp(-beat * 18) * 2 + noise() * Math.exp(-beat * 30);
      out[at + i] = v * s.level * (s.swell ? 0.3 + (1.7 * i) / n : 1) * 0.25 + noise() * 0.001;
    }
    at += n;
  }
  return out;
}

const verse = (over: Partial<Section> = {}): Section => ({ seconds: 20, chords: VERSE, level: 0.2, ...over });
const chorus = (over: Partial<Section> = {}): Section => ({ seconds: 20, chords: CHORUS, level: 0.7, drums: true, tune: true, ...over });

const near = (got: number, want: number, what: string) => assert.ok(Math.abs(got - want) <= 1.5, `${what}: ${got}, not ${want}`);

test("a song's parts: where it changes, what comes back, and the chorus lifted two semitones", () => {
  const parts = songParts(song([verse(), chorus(), verse(), chorus(), chorus({ up: 2 })]))!;
  assert.deepEqual(
    parts.map((p) => [p.letter, p.returns, p.shift]),
    [
      ["A", 0, 0],
      ["B", 0, 0],
      ["A", 1, 0],
      ["B", 1, 0],
      ["B", 2, 2],
    ],
    songText(parts),
  );
  [0, 20, 40, 60, 80].forEach((t, i) => near(parts[i]!.start, t, `part ${i} starts`));
  assert.ok(parts[1]!.step > 5, "the chorus comes in louder");
  assert.ok(parts[2]!.step < -5, "and drops back down");
  assert.equal(parts.at(-1)!.end, 100, "the last part ends with the song");
  const text = songText(parts);
  assert.match(text, /^0:00–0:(19|20|21) part A\b/);
  assert.match(text, /part B, comes in (much )?louder \(\+\d+ dB\)/);
  assert.match(text, /part A again, drops (right )?down \(-\d+ dB\)/);
  assert.match(text, /part B again, two semitones higher/);
});

test("a build and a fade are told apart from a part that just goes on", () => {
  const parts = songParts(song([verse(), verse({ seconds: 14, chords: [[7, 11, 14]], swell: true }), chorus()]))!;
  assert.ok(
    parts.some((p) => p.builds !== null && p.builds >= 18 && p.builds <= 30),
    songText(parts),
  );
  assert.equal(parts[0]!.builds, null);
  assert.equal(parts[0]!.fades, null);

  const fading = song([verse(), chorus({ seconds: 30 })]);
  const from = 38 * SAMPLE_RATE;
  for (let i = from; i < fading.length; i++) fading[i]! *= 10 ** ((-30 * (i - from)) / (fading.length - from) / 20);
  assert.match(songText(songParts(fading)!), /fades out from 0:(3[6-9]|4\d)$/);
});

test("music that never changes is one part, and short or silent sound has none", () => {
  const same = songParts(song([verse({ seconds: 60 })]))!;
  assert.equal(same.length, 1, songText(same));
  assert.equal(songParts(song([verse({ seconds: 12 })])), null, "too short to have a shape");
  assert.equal(songParts(new Float32Array(60 * SAMPLE_RATE)), null, "silence");
});

test("the agent reads the shape, and sung words under the part they're sung in", () => {
  const parts = [
    { start: 0, end: 60, letter: "A", returns: 0, shift: 0, level: -4, step: 0, builds: null, fades: null },
    { start: 60, end: 119.6, letter: "B", returns: 0, shift: 0, level: 3, step: 9, builds: null, fades: null },
    { start: 119.6, end: 150, letter: "A", returns: 1, shift: -1, level: -4, step: -11, builds: null, fades: 140 },
  ];
  const h = fromListen({
    summary: "2:30 of audio: mostly music.",
    duration: 150,
    mix: { music: 0.9, singing: 0.6 },
    music_analysis: { tempo_bpm: 100, key: null, parts },
  });
  h.words = {
    text: "",
    segments: [
      { at: 10, end: 14, text: "slow river" },
      { at: 20, end: 24, text: "carry me" },
      { at: 59.5, end: 64, text: "home again" },
      { at: 125, end: 128, text: "slow river" },
    ],
    language: "en",
    model: "Whisper test",
  };
  const text = heardText(h);
  assert.match(
    text,
    /Song shape \(measured on this machine, not named: [^\n]+\):\n0:00–1:00 part A\n1:00–2:00 part B, comes in louder \(\+9 dB\)\n2:00–2:30 part A again, one semitone lower, drops right down \(-11 dB\), fades out from 2:20/,
  );
  assert.match(
    text,
    /may have mistakes\):\nPart A:\n0:10 slow river\n0:20 carry me\nPart B:\n1:00 home again\nPart A again, one semitone lower:\n2:05 slow river$/,
  );
  assert.deepEqual(
    heardWords(text).words!.slice(0, 2),
    [
      { at: null, text: "Part A:" },
      { at: "0:10", text: "slow river" },
    ],
    "the page shows the parts too",
  );
  assert.doesNotMatch(wordsText(h.words, false, parts), /Part A/, "talk isn't sorted into parts");
  assert.equal(partName(partAt(parts, 130)!), "part A again, one semitone lower");
  assert.equal(partAt(parts, 200), null);
});

test("API only: a song heard in the cloud still gets its tempo, key, shape and picture here", async () => {
  const wave = song([verse(), chorus()]);
  const listened = {
    summary: "A bright song.",
    mix: { speech: 0, singing: 0, music: 0.95, quiet: 0, other: 0.05 },
    sounds: [],
    instruments: ["synth"],
    tone: "",
    background: "",
    model: "Made-up model",
    cutAt: null,
  };
  const cloud = { wantsListening: true, hereToo: false, settings: { listening: { model: "made/up" } }, hear: async () => listened };
  const none = { locate: async () => ({ reason: "no" }), listen: async () => assert.fail("nothing is heard here") };
  const file = path.join(fs.mkdtempSync(path.join(tmp, "cloud-song-")), "song.wav");
  const heard = await new Hearing(new CloudEars(none as never, cloud as never, async () => wave)).hearWithPicture(file);
  assert.ok("summary" in heard, JSON.stringify(heard));
  assert.equal(heard.parts?.length, 2);
  assert.ok(Math.abs((heard.tempo ?? 0) - 120) < 4, `tempo ${heard.tempo}`);
  assert.match(heard.summary, /^A bright song\. .*about 1[12]\d bpm\.$/);
  assert.equal(heard.picture, `${file}.picture.png`);
  assert.equal(fs.readFileSync(heard.picture!).subarray(1, 4).toString(), "PNG");
  assert.match(heardText(heard), /Song shape/);

  // Talk isn't measured as music, and a miss in the measuring never loses what was heard.
  let asked = 0;
  const failing = async () => (asked++, Promise.reject(new Error("made-up trouble")));
  const talk = { ...listened, mix: { ...listened.mix, speech: 0.9, music: 0.1 } };
  const ears = (l: typeof listened) => new CloudEars(none as never, { ...cloud, hear: async () => l } as never, async () => wave, failing);
  await ears(talk).listen(file, 900);
  assert.equal(asked, 0);
  const { raw } = await ears(listened).listen(file, 900);
  assert.equal(asked, 1);
  assert.equal(fromListen(raw).summary, "A bright song.");
});

test("a song is measured in its own thread, and the caller keeps its samples", async () => {
  const wave = song([verse({ seconds: 16 }), chorus({ seconds: 16 })]);
  const { measures, picture } = await measureInThread(wave);
  assert.equal(measures.parts!.length, 2);
  assert.equal(wave.length, 32 * SAMPLE_RATE);
  assert.ok(picture.length > 1000);
});
