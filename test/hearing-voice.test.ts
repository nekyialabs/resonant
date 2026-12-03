import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.ts";

// What the agent hears of a voice message beyond the words: sounds once each with how sure,
// the room apart from the voice, the voice as plain measurements, and a speech model each
// machine picks (falling back to one it has while a better one downloads).

const { findMoments, sureness } = await import("../server/listen/moments.ts");
const { describe } = await import("../server/listen/describe.ts");
const { LABELS } = await import("../server/listen/labels.ts");
const { measureVoice, countWords } = await import("../server/listen/voice.ts");
const { labelMap, CedTagger, evenOut } = await import("../server/listen/tagger.ts");
const { BuiltInSpeech, SPEECH_MODELS, recommendedSpeech } = await import("../server/listen/speech.ts");
const { heardText, voiceText } = await import("../server/hearing.ts");
const { SAMPLE_RATE } = await import("../server/listen/dsp.ts");

const at = (name: string) => LABELS.findIndex((l) => l.name === name);
const windows = (n: number) => Array.from({ length: n }, () => new Float32Array(LABELS.length));
const CED = { window: 2, hop: 1 };

test("one yawn scored as five close sounds is one moment: the top two, and unsure", () => {
  const rows = windows(40);
  for (const [name, v] of [
    ["Wail, moan", 0.34],
    ["Gasp", 0.31],
    ["Crying, sobbing", 0.3],
    ["Whimper", 0.28],
    ["Sigh", 0.25],
  ] as const) {
    rows[28]![at(name)] = v;
    rows[29]![at(name)] = v * 0.8;
  }
  const m = findMoments(rows, LABELS, CED, 40);
  assert.equal(m.length, 1, JSON.stringify(m));
  assert.equal(m[0]!.from, "voice");
  assert.equal(m[0]!.sure, "unsure");
  assert.equal(m[0]!.start, 28);
  assert.deepEqual(
    m[0]!.labels.map((l) => l.label),
    ["Wail, moan", "Gasp"],
  );
});

test("a clear sound is sure, a lone blip isn't, and the room is kept apart from the voice", () => {
  const rows = windows(30);
  for (let w = 9; w <= 16; w++) rows[w]![at("Meow")] = 0.8;
  for (let w = 9; w <= 16; w++) rows[w]![at("Cat")] = 0.7;
  rows[17]![at("Bark")] = 0.65;
  rows[18]![at("Bark")] = 0.66;
  rows[2]![at("Fart")] = 0.52;
  rows[20]![at("Laughter")] = 0.75;
  rows[20]![at("Giggle")] = 0.5;
  const m = findMoments(rows, LABELS, CED, 30);
  const named = m.map((x) => `${x.from} ${x.labels.map((l) => l.label).join("/")} ${x.sure} ${x.start}`);
  assert.deepEqual(named, ["voice Fart unsure 2", "room Meow sure 9", "room Bark likely 17", "voice Laughter sure 20"]);
  assert.equal(sureness(0.8, 0.1), "sure");
  assert.equal(sureness(0.5, 0.45), "unsure", "a close second makes it unsure");
  assert.equal(sureness(0.52, 0, true), "unsure", "one window needs a clearer score");
  assert.equal(sureness(0.52, 0, false), "likely");
});

test("a short laugh in the middle of talk, split across giggle, laughter and snicker, is still a laugh", () => {
  // As CED scored a giggle after "I tried" in a quiet phone note: no kind reaches .3 alone.
  const rows = windows(17);
  for (const r of rows) r[at("Speech")] = 0.9;
  rows[11]![at("Giggle")] = 0.28;
  rows[11]![at("Laughter")] = 0.18;
  rows[11]![at("Snicker")] = 0.09;
  rows[13]![at("Breathing")] = 0.23;
  const m = findMoments(rows, LABELS, CED, 17);
  assert.equal(m.length, 1, JSON.stringify(m));
  assert.deepEqual([m[0]!.from, m[0]!.start, m[0]!.labels[0]!.label, m[0]!.labels[0]!.score, m[0]!.sure], ["voice", 11, "Giggle", 0.46, "unsure"]);
  assert.equal(m[0]!.labels.length, 1, "the other kinds of laugh aren't offered as other sounds");
  const v = { talking: 9, wordsPerMinute: 154, loudness: null, pauses: null, pitch: null };
  assert.match(voiceText(v, m), /laughing at 0:11 \(unsure\)/);
});

test("a quiet recording is heard at the loudness the model learnt from, never clipped", () => {
  const quiet = Float32Array.from({ length: SAMPLE_RATE }, (_, i) => 0.008 * Math.sin(i / 5));
  const loud = evenOut(quiet);
  const peak = (w: Float32Array) => w.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  assert.ok(peak(loud) > 0.08 && peak(loud) <= 0.99, String(peak(loud)));
  const already = Float32Array.from({ length: SAMPLE_RATE }, (_, i) => 0.5 * Math.sin(i / 5));
  assert.equal(evenOut(already), already, "a loud one is left as it is");
  const click = new Float32Array(SAMPLE_RATE);
  click[100] = 0.9;
  assert.ok(peak(evenOut(click)) < 0.995, "a click can't be pushed past full scale");
});

test("a sound that goes on is one moment, even when its name wavers", () => {
  const rows = windows(12);
  for (const w of [0, 1, 3]) rows[w]![at("Pour")] = 0.4;
  rows[4]![at("Trickle, dribble")] = 0.38;
  const m = findMoments(rows, LABELS, CED, 12);
  assert.equal(m.length, 1, JSON.stringify(m));
  assert.deepEqual([m[0]!.start, m[0]!.end, m[0]!.labels[0]!.label], [0, 6, "Pour"]);
});

test("describe uses the model's own windows, and a voice through a phone isn't called a synthesizer", () => {
  const rows = windows(10);
  for (const r of rows) ((r[at("Speech")] = 0.8), (r[at("Speech synthesizer")] = 0.5));
  rows[6]![at("Meow")] = 0.9;
  rows[7]![at("Meow")] = 0.9;
  const d = describe(rows, 11, 8, LABELS, CED);
  assert.doesNotMatch(d.summary, /synthesizer/i);
  assert.match(d.summary, /Also heard: meow at 0:06\./);
  assert.deepEqual(d.sounds.find((s) => s.label === "Meow")?.times, [[6, 9]]);
});

test("CED's 527 sounds line up with Resonant's 521 by name", () => {
  const csv = 'index,mid,display_name\n0,/m/09x0r,"Speech"\n1,/m/05zppz,"Male speech, man speaking"\n2,/m/01h8n0,"Meow"\n';
  assert.deepEqual([...labelMap(csv)], [at("Speech"), -1, at("Meow")]);
  const was = process.env.RESONANT_SOUND_MODEL;
  try {
    process.env.RESONANT_SOUND_MODEL = "yamnet";
    assert.equal(new CedTagger(tmp, { sherpa: { AudioTagging: class {} } as never }).wanted(), false);
    delete process.env.RESONANT_SOUND_MODEL;
    assert.equal(new CedTagger(tmp, { sherpa: { AudioTagging: class {} } as never }).wanted(), true);
    assert.equal(new CedTagger(tmp, { sherpa: null }).wanted(), false, "no sherpa-onnx, so YAMNet listens");
  } finally {
    if (was === undefined) delete process.env.RESONANT_SOUND_MODEL;
    else process.env.RESONANT_SOUND_MODEL = was;
  }
});

/** A voice-like buzz at `hz`, with the stretches between `spans` left quiet. */
function talk(seconds: number, spans: [number, number][], hz: number, level = 0.3): Float32Array {
  const out = new Float32Array(seconds * SAMPLE_RATE);
  for (const [a, b] of spans) {
    for (let i = a * SAMPLE_RATE; i < b * SAMPLE_RATE; i++) {
      const t = i / SAMPLE_RATE;
      out[i] = (level * (Math.sin(2 * Math.PI * hz * t) + 0.5 * Math.sin(4 * Math.PI * hz * t) + 0.25 * Math.sin(6 * Math.PI * hz * t))) / 1.75;
    }
  }
  return out;
}

test("a voice is measured plainly: pace, loudness, pauses and pitch", () => {
  const spans: [number, number][] = [
    [1, 6],
    [7, 12],
    [14.5, 20],
  ];
  const wave = talk(22, spans, 200);
  const segs = spans.map(([a, b]) => ({ at: a, end: b, text: "one two three four five six seven eight nine ten eleven twelve" }));
  const v = measureVoice(
    wave,
    spans.map(([start, end]) => ({ start, end })),
    segs,
  );
  assert.equal(v.talking, 15.5);
  assert.equal(v.wordsPerMinute, Math.round((36 / 15.5) * 60));
  assert.deepEqual(v.pauses, { count: 2, perMinute: 6.3, average: 1.8, longest: 2.5, longestAt: 12 });
  assert.ok(v.pitch && Math.abs(v.pitch.median - 200) < 3, JSON.stringify(v.pitch));
  assert.ok(v.loudness && v.loudness.median < -10 && v.loudness.median > -20 && v.loudness.change === 0, JSON.stringify(v.loudness));
  assert.equal(countWords("um, so — I mean… 12 cats"), 6);

  // Getting louder shows as a change, and no talk gives nothing to measure.
  const rising = talk(12, [[0, 12]], 150);
  for (let i = 8 * SAMPLE_RATE; i < rising.length; i++) rising[i]! *= 2;
  assert.ok(measureVoice(rising, [{ start: 0, end: 12 }], [{ at: 0, end: 12, text: "hello there" }]).loudness!.change >= 5);
  assert.deepEqual(measureVoice(new Float32Array(100), [], []).pauses, null);
});

test("the agent reads the voice, the sounds from it and the room, each apart, and the words last", () => {
  const voice = {
    talking: 21,
    wordsPerMinute: 150,
    loudness: { median: -24, low: -29, high: -20, change: 4 },
    pauses: { count: 3, perMinute: 7.2, average: 1.1, longest: 2.1, longestAt: 31 },
    pitch: { median: 205, low: 180, high: 260 },
  };
  const text = heardText({
    summary: "0:46 of audio: mostly speech (85%).",
    duration: 46,
    mix: { speech: 0.85 },
    voices: [],
    instruments: [],
    genres: [],
    sounds: [{ label: "Inside, small room", details: [], at: [0] }],
    moments: [
      { start: 12, end: 14, labels: [{ label: "Laughter", score: 0.62 }], sure: "likely", from: "voice" },
      {
        start: 28,
        end: 30,
        labels: [
          { label: "Wail, moan", score: 0.34 },
          { label: "Gasp", score: 0.29 },
        ],
        sure: "unsure",
        from: "voice",
      },
      { start: 0, end: 20, labels: [{ label: "Music", score: 0.48 }], sure: "likely", from: "room" },
      { start: 33, end: 35, labels: [{ label: "Cat", score: 0.81 }], sure: "sure", from: "room" },
    ],
    soundModel: "CED small",
    tempo: null,
    key: null,
    words: { text: "hi", segments: [{ at: 0, end: 1, text: "hi" }], language: "en", model: "Parakeet TDT 0.6B", voice },
    heardAt: "2026-11-28T16:00:00Z",
  });
  const lines = text.split("\n");
  assert.equal(lines[0], "What Resonant heard (CED small names the sounds, and Parakeet TDT 0.6B writes down the words): 0:46 of audio: mostly speech (85%).");
  assert.equal(
    lines[1],
    "Voice (measured, not interpreted): talking for 0:21; 150 words a minute; loudness -24 dBFS in the middle (-29 to -20), 4 dB louder by the end; 3 pauses of half a second or more (7.2 a minute, 1.1 s on average, longest 2.1 s at 0:31); pitch around 205 Hz (180 to 260); laughing at 0:12 (likely).",
  );
  assert.equal(
    lines[2],
    "Sounds from the voice (scores are the sound model's, 0 to 1; the model has no name for a yawn, which comes out as a sigh, gasp or moan): 0:12 laughter (likely, .62); 0:28 wail, moan or gasp (unsure: .34, .29)",
  );
  assert.equal(lines[3], "Room, apart from the voice: 0:00–0:20 music (likely, .48); 0:33 cat (sure, .81). Space: inside, small room");
  assert.match(lines.at(-1)!, /^Words \(Parakeet TDT 0\.6B on this machine, en; may have mistakes\): hi$/);
  assert.match(voiceText(voice, null), /laughter not listened for \(just the words\)\.$/);
});

test("each machine picks its speech model; until a better one is here, the best one here keeps going", async () => {
  const data = fs.mkdtempSync(path.join(tmp, "speech-pick-"));
  const put = (id: string) => {
    const m = SPEECH_MODELS[id]!;
    const dir = path.join(data, "hearing", m.dir);
    fs.mkdirSync(dir, { recursive: true });
    for (const f of Object.values(m.files)) fs.writeFileSync(path.join(dir, f), "x");
  };
  put("base");
  fs.writeFileSync(path.join(data, "hearing", "silero_vad.onnx"), "vad");
  const fakeSherpa = { OfflineRecognizer: { createAsync: async () => ({}) }, Vad: class {} } as never;
  const was = process.env.RESONANT_SPEECH_MODEL;
  delete process.env.RESONANT_SPEECH_MODEL;
  // Nothing to download from here: the recommended one fails, quietly, in the background.
  const baseUrl = "http://127.0.0.1:9/none";
  try {
    assert.equal(recommendedSpeech("en"), "parakeet");
    assert.equal(recommendedSpeech("de"), "turbo");
    let want: string | null = null;
    const speech = new BuiltInSpeech(data, { baseUrl, sherpa: fakeSherpa, want: () => want });
    assert.deepEqual(speech.choice(), { auto: true });
    const auto = await speech.locate();
    assert.ok("command" in auto && /^Whisper base on this machine; Parakeet TDT 0\.6B \(482 MB\) is downloading/.test(auto.command), JSON.stringify(auto));

    // Picking one that can't be had keeps the words coming from the one that's here, and says why.
    want = "small.en";
    assert.deepEqual(speech.choice(), { size: "small.en" });
    const fell = await speech.locate();
    assert.ok("command" in fell && /^Whisper base on this machine \(Whisper small\.en isn't ready/.test(fell.command), JSON.stringify(fell));

    // Once the picked one is here, it's used.
    put("small.en");
    want = "small.en";
    const fresh = new BuiltInSpeech(data, { baseUrl, sherpa: fakeSherpa, want: () => want });
    assert.deepEqual(await fresh.locate(), { command: "Whisper small.en on this machine" });

    // RESONANT_SPEECH_MODEL still wins over Settings.
    process.env.RESONANT_SPEECH_MODEL = "base";
    assert.deepEqual(await fresh.locate(), { command: "Whisper base on this machine" });
  } finally {
    if (was === undefined) delete process.env.RESONANT_SPEECH_MODEL;
    else process.env.RESONANT_SPEECH_MODEL = was;
  }
});

// The real models only run when they're here: RESONANT_CED_MODEL is a folder with CED (model.int8.onnx
// and class_labels_indices.csv), RESONANT_PARAKEET_MODEL one with Parakeet, RESONANT_SPEECH_SAMPLE a recording.
const ced = process.env.RESONANT_CED_MODEL;
test("CED names a real sound", { skip: !(ced && fs.existsSync(ced)) && "RESONANT_CED_MODEL isn't set" }, async () => {
  const was = process.env.RESONANT_SOUND_MODEL;
  process.env.RESONANT_SOUND_MODEL = ced;
  try {
    const tagger = new CedTagger(tmp);
    const wave = Float32Array.from({ length: 4 * SAMPLE_RATE }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 1000 * i) / SAMPLE_RATE));
    const rows = await tagger.scores(wave);
    // Windows start each second; the last one, a second long, is half a window.
    assert.equal(rows.length, 4);
    const best = [...rows[0]!.keys()].sort((a, b) => rows[0]![b]! - rows[0]![a]!)[0]!;
    assert.match(LABELS[best]!.name, /Sine wave|Beep|Tone|Hum/, LABELS[best]!.name);
  } finally {
    if (was === undefined) delete process.env.RESONANT_SOUND_MODEL;
    else process.env.RESONANT_SOUND_MODEL = was;
  }
});

const parakeet = process.env.RESONANT_PARAKEET_MODEL;
const sample = process.env.RESONANT_SPEECH_SAMPLE;
test(
  "Parakeet writes down a real recording, with the voice measured",
  { skip: !(parakeet && fs.existsSync(parakeet) && sample && fs.existsSync(sample)) && "RESONANT_PARAKEET_MODEL and RESONANT_SPEECH_SAMPLE aren't set" },
  async () => {
    const was = process.env.RESONANT_SPEECH_MODEL;
    process.env.RESONANT_SPEECH_MODEL = parakeet;
    try {
      const w = await new BuiltInSpeech(fs.mkdtempSync(path.join(tmp, "parakeet-"))).transcribe(sample!, 60);
      assert.match(w.text.toLowerCase(), /yellow lamps would light up/);
      assert.equal(w.language, "en");
      assert.ok(w.voice && w.voice.wordsPerMinute && w.voice.pitch, JSON.stringify(w.voice));
    } finally {
      if (was === undefined) delete process.env.RESONANT_SPEECH_MODEL;
      else process.env.RESONANT_SPEECH_MODEL = was;
    }
  },
);
