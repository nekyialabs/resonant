import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, test } from "node:test";
import { tmp } from "./helpers.ts";

// A song heard on OpenRouter with its measured timeline: what is sent, what the agent reads, the
// song model's own switch, and a miss. A stand-in OpenRouter answers; the measuring is made up.

const { CloudVoice } = await import("../server/cloud-voice.js");
const { songAsk, songFrom } = await import("../server/cloud-song.js");
const { CloudEars } = await import("../server/listen/cloud.js");
const { fromListen, heardText } = await import("../server/hearing.js");

const part = (start: number, end: number, letter: string, over = {}) => ({
  start,
  end,
  letter,
  returns: 0,
  shift: 0,
  level: -15,
  step: 0,
  builds: null,
  fades: null,
  ...over,
});
const PARTS = [part(0, 20, "A"), part(20, 40, "B", { step: 8 }), part(40, 60, "A", { returns: 1, step: -8 })];
const MEASURES = { tempo_bpm: 119.6, key: { tonic: "G", mode: "minor", confidence: 0.9 }, parts: PARTS };
const SONG = {
  overall: "A slow-burning song that opens up in part 2.",
  instruments: ["piano", "drums"],
  parts: [
    { part: 2, sound: "Drums come in,\nand the piano plays full chords." },
    { part: 1, sound: "A piano on its own." },
    { part: 9, sound: "Not there." },
  ],
};

async function setup(over: { mix?: object; song?: unknown; status?: number; settings?: object; parts?: typeof PARTS | null } = {}) {
  const asked: any[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString());
      asked.push(body);
      const isSong = body.response_format.json_schema.name === "song";
      res.writeHead(isSong ? (over.status ?? 200) : 200, { "content-type": "application/json" });
      if (isSong && over.status) return res.end(JSON.stringify({ error: { message: "the provider is down" } }));
      const content = isSong
        ? (over.song ?? SONG)
        : {
            summary: "A song.",
            mix: over.mix ?? { speech: 0, singing: 0, music: 1, quiet: 0, other: 0 },
            sounds: [],
            instruments: ["synth"],
            tone: "",
            background: "",
          };
      res.end(
        JSON.stringify({
          choices: [{ message: { content: typeof content === "string" ? content : JSON.stringify(content) } }],
          usage: { cost: isSong ? 0.005 : 0.001 },
        }),
      );
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  after(() => server.close());
  const cloud = new CloudVoice(path.join(fs.mkdtempSync(path.join(tmp, "s-")), "cloud.json"), `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  cloud.update({
    key: "sk-or-v1-made-up-0000000000000000",
    listening: { on: true, maxSeconds: 10 },
    songs: { on: true, model: "google/gemini-4-hydrogen" },
    ...over.settings,
  });
  const wave = new Float32Array(60 * 16_000).map((_, i) => 0.2 * Math.sin((2 * Math.PI * 220 * i) / 16_000));
  const local = { locate: async () => ({ reason: "no" }), listen: async () => assert.fail("nothing is heard here") };
  const measure = async () => ({ measures: { ...MEASURES, parts: over.parts === undefined ? PARTS : over.parts }, picture: Buffer.from("png") });
  const hear = async () => fromListen((await new CloudEars(local as never, cloud, async () => wave, measure as never).listen("song.mp3", 900)).raw);
  return { cloud, asked, hear };
}

test("a song is heard a second time, whole, with its measured timeline, by the song model", async () => {
  const { cloud, asked, hear } = await setup();
  const text = heardText(await hear());
  assert.deepEqual(
    asked.map((a) => a.model),
    ["google/gemini-3.5-flash-lite", "google/gemini-4-hydrogen"],
  );
  const [ask, sound] = asked[1].messages[1].content;
  assert.match(
    ask.text,
    /^Music of 1:00, about 120 beats a minute, in G minor\. Its measured parts:\n1\. 0:00–0:20 part A[^\n]*\n2\. 0:20–0:40 part B, comes in louder \(\+8 dB\)\n3\. /,
  );
  assert.equal(sound.input_audio.format, "mp3");
  const mp3 = Buffer.from(sound.input_audio.data, "base64");
  assert.ok(mp3.length > 60 * 10_000, "the whole minute, though listening stops at ten seconds");
  assert.deepEqual(asked[1].provider, { zdr: true });

  assert.match(text, /The song, as Gemini 4 Hydrogen heard it on OpenRouter \(observations; where they differ, trust what was measured\): A slow-burning song/);
  assert.match(
    text,
    /\n0:00–0:20 part A[^\n]*: A piano on its own\.\n0:20–0:40 part B, comes in louder \(\+8 dB\): Drums come in, and the piano plays full chords\.\n0:40–1:00 part A again[^:\n]*\n/,
  );
  assert.match(text, /\nInstruments: piano, drums/);
  assert.doesNotMatch(text, /Not there|first guess/);
  const { usage, spentUsd } = cloud.info();
  assert.deepEqual(usage.songs, { seconds: 60, cost: 0.005 });
  assert.equal(spentUsd, 0.006);
});

test("only songs are heard twice, and only while it's switched on", async () => {
  const cases = [{ mix: { speech: 0.9, singing: 0, music: 0.1, quiet: 0, other: 0 } }, { settings: { songs: { on: false } } }, { parts: null }];
  for (const over of cases) {
    const { asked, hear } = await setup(over);
    const heard = await hear();
    assert.equal(asked.length, 1);
    assert.equal(heard.song, undefined);
    assert.match(heardText(heard), /Instruments \(a first guess\): synth/);
  }
});

test("when the song model misses, the rest is kept and the agent reads why", async () => {
  const down = heardText(await (await setup({ status: 503 })).hear());
  assert.match(down, /What the song is like, part by part, wasn't heard: the provider is down\./);
  assert.match(down, /0:20–0:40 part B, comes in louder \(\+8 dB\)\n/);
  assert.match(heardText(await (await setup({ song: "Sorry, no." })).hear()), /wasn't heard: the song model's answer wasn't the JSON/);
  for (const odd of ["null", "[]", '{"parts":[null,{"part":"x"}],"overall":3}']) assert.throws(() => songFrom(odd, PARTS, "M"), /nothing about the song/);
});

test("settings from before songs had their own model: songs go where listening goes", () => {
  const file = path.join(fs.mkdtempSync(path.join(tmp, "old-")), "cloud.json");
  const month = new Date().toISOString().slice(0, 7);
  const usage = { month, words: { seconds: 1, cost: 0.1 }, listening: { seconds: 2, cost: 0.2 }, speaking: { characters: 3, cost: 0.3 } };
  for (const on of [true, false]) {
    fs.writeFileSync(file, JSON.stringify({ key: "", listening: { on }, usage }));
    const info = new CloudVoice(file).info();
    assert.deepEqual(info.songs, { on, model: "google/gemini-3.5-flash-lite" });
    assert.equal(info.spentUsd, 0.6, "this month's use is kept");
  }
  const cloud = new CloudVoice(file);
  cloud.setAll(true);
  assert.equal(cloud.settings.songs.on, true, "API only hears songs too");
  assert.throws(() => cloud.update({ songs: { model: "not a model" } }), /OpenRouter model id/);
});

test("a tempo or key that couldn't be told is left out of what the model is given", () => {
  assert.match(songAsk({ tempo_bpm: null, key: { tonic: "C", mode: "major", confidence: 0.3 }, parts: PARTS }, 60), /^Music of 1:00\. Its/);
});
