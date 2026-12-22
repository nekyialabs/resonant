import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmp } from "./helpers.ts";

// Voice in the cloud: with the person's own OpenRouter key, voice notes are written down and
// listened to there, and the agent speaks through a speech model there. A stand-in OpenRouter
// answers here, so no test ever reaches the real one or spends anything.

const { CloudVoice, CLOUD_PLACE } = await import("../server/cloud-voice.ts");
const { pieces, wordsFrom, listenedFrom } = await import("../server/cloud-audio.ts");
const { CloudEars, CloudSpeech, rawOf } = await import("../server/listen/cloud.ts");
const { Speaking, speech } = await import("../server/speak.ts");
const { registerCloudVoice } = await import("../server/cloud-voice-routes.ts");
const { fromListen, heardText, toneText } = await import("../server/hearing.ts");
const auth = await import("../server/auth.ts");
const express = (await import("express")).default;
type Words = import("../server/listen/speech.ts").Words;

const KEY = "sk-or-v1-0123456789abcdef0123456789abcdef";
const RATE = 16_000;
const MP3 = Buffer.from("ID3\u0003fake-cloud-mp3");

/** A second of talk-like sound: a tone that swells and fades. */
function wave(seconds: number): Float32Array {
  const w = new Float32Array(Math.round(seconds * RATE));
  for (let i = 0; i < w.length; i++) w[i] = 0.3 * Math.sin((2 * Math.PI * 180 * i) / RATE) * (0.5 + 0.5 * Math.sin((2 * Math.PI * i) / RATE));
  return w;
}

type Asked = { path: string; body: any; auth: string | undefined };

/** A stand-in OpenRouter: answers transcription, chat (listening), speech and key checks. */
function standIn(over: { failWords?: number; failListen?: number; listenText?: string } = {}) {
  const asked: Asked[] = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : null;
      asked.push({ path: req.url ?? "", body, auth: req.headers.authorization });
      const json = (status: number, v: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(v));
      };
      if (req.url === "/key") return json(200, { data: { limit_remaining: 4.5 } });
      if (req.url === "/audio/transcriptions") {
        if (over.failWords) return json(over.failWords, { error: { code: over.failWords, message: "No endpoints found matching your data policy" } });
        return json(200, {
          text: "good morning it's raining",
          language: "en",
          words: [
            { word: "good", start: 0.1, end: 0.4, type: "word" },
            { word: "morning", start: 0.45, end: 0.9, type: "word" },
            { word: "(laughs)", start: 1.0, end: 1.3, type: "audio_event" },
            { word: "it's", start: 2.6, end: 2.8, type: "word" },
            { word: "raining", start: 2.85, end: 3.3, type: "word" },
          ],
          usage: { cost: 0.0001, seconds: 4 },
        });
      }
      if (req.url === "/chat/completions") {
        if (over.failListen) return json(over.failListen, { error: { message: "the provider is down" } });
        const content =
          over.listenText ??
          JSON.stringify({
            summary: "One person talking, with rain on a window.",
            mix: { speech: 0.8, singing: 0, music: 0, quiet: 0.1, other: 0.1 },
            sounds: [
              { label: "Laughter", from: "voice", start: 1, end: 1.3 },
              { label: "Rain", from: "room", start: 0, end: 4 },
              { label: "Rain", from: "room", start: 5, end: 6 },
            ],
            instruments: [],
            tone: "Unhurried and warm, with a short laugh after the first words.",
            background: "Steady rain on glass, close by.",
          });
        return json(200, { choices: [{ message: { content } }], usage: { cost: 0.0002 } });
      }
      if (req.url === "/audio/speech") {
        res.writeHead(200, { "content-type": "audio/mpeg" });
        return res.end(MP3);
      }
      json(404, { error: { message: "no such route" } });
    });
  });
  return { server, asked };
}

async function start(s: http.Server): Promise<string> {
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  after(() => s.close());
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}

let n = 0;
const fileFor = () => path.join(tmp, "data", `cloud-${++n}.json`);

async function cloudWith(over: Parameters<typeof standIn>[0] = {}, settings: Parameters<InstanceType<typeof CloudVoice>["update"]>[0] = {}) {
  const stand = standIn(over);
  const base = await start(stand.server);
  const cloud = new CloudVoice(fileFor(), base);
  cloud.update({ key: KEY, ...settings });
  return { cloud, asked: stand.asked };
}

/** This machine's own ears and speech, as stand-ins that say they were used. */
function local() {
  const used: string[] = [];
  const ears = {
    locate: async () => ({ command: "CED on this machine" }),
    listen: async () => {
      used.push("ears");
      return {
        raw: { summary: "Heard here.", duration: 4, mix: { speech: 1 }, voices: [{ label: "Speech" }], sounds: [] },
        draw: async () => false,
        layout: null,
      };
    },
  };
  const speech = {
    locate: async () => ({ command: "Parakeet on this machine" }),
    transcribe: async (): Promise<Words> => {
      used.push("speech");
      return { text: "heard here", segments: [{ at: 0, end: 1, text: "heard here" }], language: "en", model: "Parakeet" };
    },
  };
  return { ears, speech, used };
}

const decode = async () => wave(4);

test("settings start off, keep the key away from the page, and refuse odd values", () => {
  const file = fileFor();
  const cloud = new CloudVoice(file, "http://127.0.0.1:9");
  const info = cloud.info();
  assert.equal(info.hasKey, false);
  assert.equal(info.words.on, false);
  assert.equal(info.listening.on, false);
  assert.equal(cloud.wantsWords, false);
  cloud.update({ key: KEY, words: { on: true } });
  assert.equal(cloud.wantsWords, true);
  assert.equal(JSON.stringify(cloud.info()).includes(KEY), false, "the key never goes to the page");
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(new CloudVoice(file).settings.key, KEY, "kept across restarts");
  assert.throws(() => cloud.update({ key: "not a key!" }), /OpenRouter key/);
  assert.throws(() => cloud.update({ words: { model: "no slash" } }), /model id/);
  assert.throws(() => cloud.update({ listening: { maxSeconds: 5 } }), /between 10 and 900/);
  assert.throws(() => cloud.update({ capUsd: -1 }), /cap/);
  cloud.update({ speaking: { model: "google/gemini-3.8-flash-tts" } });
  assert.equal(cloud.settings.speaking.voice, "Kore", "a new speech model starts from its usual voice");
  cloud.update({ key: "" });
  assert.equal(cloud.wantsWords, false, "no key, no cloud");
});

test("long recordings are cut into pieces at a quiet moment near each end", () => {
  const w = wave(25);
  // A quiet stretch at 18.5 s: the cut lands there, not at 20 s.
  w.fill(0, Math.round(18.4 * RATE), Math.round(18.6 * RATE));
  const p = pieces(w, 20);
  assert.equal(p.length, 2);
  assert.ok(Math.abs(p[1]!.start - 18.5) < 0.11, `cut at ${p[1]!.start}`);
  assert.equal(p[0]!.wave.length + p[1]!.wave.length, w.length, "nothing lost");
  assert.equal(pieces(wave(3), 20).length, 1);
});

test("word times become lines and stretches of talk; sound tags stay out of the words", () => {
  const w = wordsFrom(
    {
      words: [
        { word: "hello", start: 0, end: 0.4 },
        { word: "(laughs)", start: 0.5, end: 0.9, type: "audio_event" },
        { word: "there", start: 0.5, end: 0.8 },
        { word: "later", start: 3, end: 3.4 },
      ],
    },
    10,
    5,
  );
  assert.deepEqual(w.segments, [
    { at: 10, end: 10.8, text: "hello there" },
    { at: 13, end: 13.4, text: "later" },
  ]);
  assert.deepEqual(w.spans, [
    { start: 10, end: 10.8 },
    { start: 13, end: 13.4 },
  ]);
  // Just the text: one line for the whole piece.
  assert.deepEqual(wordsFrom({ text: " all of it " }, 0, 4).segments, [{ at: 0, end: 4, text: "all of it" }]);
});

test("the audio model's answer is read even in a code fence, and kept in bounds", () => {
  const l = listenedFrom(
    '```json\n{"summary":"Talk.","mix":{"speech":2,"quiet":-1},"sounds":[{"label":"Dog","from":"x","start":1,"end":2}],"tone":"Calm.","background":"A dog."}\n```',
    "Gemini",
    null,
  );
  assert.equal(l.mix.speech, 1);
  assert.equal(l.mix.quiet, 0);
  assert.equal(l.sounds[0]!.from, "room");
  assert.throws(() => listenedFrom("I heard a dog", "Gemini", null), /JSON/);
});

test("words go to OpenRouter as a WAV with times asked for, privately, and come back measured", async () => {
  const { cloud, asked } = await cloudWith({}, { words: { on: true } });
  const l = local();
  const s = new CloudSpeech(l.speech, cloud, decode);
  assert.deepEqual(await s.locate(), { command: "cohere/transcribe-2 on OpenRouter (in the cloud)" });
  const w = await s.transcribe("note.webm", 900);
  assert.deepEqual(l.used, [], "nothing was heard here");
  const sent = asked.find((a) => a.path === "/audio/transcriptions")!;
  assert.equal(sent.auth, `Bearer ${KEY}`);
  assert.equal(sent.body.model, "cohere/transcribe-2");
  assert.equal(sent.body.input_audio.format, "wav");
  assert.equal(Buffer.from(sent.body.input_audio.data, "base64").subarray(0, 4).toString(), "RIFF");
  assert.equal(sent.body.response_format, "verbose_json");
  assert.deepEqual(sent.body.timestamp_granularities, ["word", "segment"]);
  assert.deepEqual(sent.body.provider, { zdr: true }, "only providers that keep nothing");
  assert.equal(w.text, "good morning it's raining");
  assert.equal(w.segments.length, 2, "a new line after the pause");
  assert.equal(w.model, "Cohere Transcribe 2");
  assert.deepEqual(w.heardOn, { server: CLOUD_PLACE });
  assert.ok(w.voice && w.voice.talking > 0, "pace and pauses still measured here");
  assert.equal(w.tone, undefined, "no tone unless listening is in the cloud");
  assert.ok(cloud.info().usage.words.seconds >= 4);
  assert.equal(cloud.info().usage.words.cost, 0.0001, "OpenRouter's own cost is kept");
});

test("a cloud miss is heard here and says why; with 'hear here too' off it fails instead", async () => {
  const { cloud } = await cloudWith({ failWords: 404 }, { words: { on: true } });
  const l = local();
  const w = await new CloudSpeech(l.speech, cloud, decode).transcribe("note.webm", 900);
  assert.deepEqual(l.used, ["speech"]);
  assert.equal(w.text, "heard here");
  assert.equal(w.heardOn?.server, null);
  assert.match(w.heardOn?.why ?? "", /cloud couldn't write it down \(No endpoints found matching your data policy\)/);
  cloud.update({ hereToo: false });
  await assert.rejects(new CloudSpeech(local().speech, cloud, decode).transcribe("note.webm", 900), /cloud couldn't write it down/);
});

test("listening in the cloud: sounds, tone and background in one call shared by ears and words", async () => {
  const { cloud, asked } = await cloudWith({}, { words: { on: true }, listening: { on: true } });
  const l = local();
  const ears = new CloudEars(l.ears, cloud, decode);
  const speechIn = new CloudSpeech(l.speech, cloud, decode);
  const { raw } = await ears.listen("note.webm", 900);
  const heard = fromListen(raw);
  heard.words = await speechIn.transcribe("note.webm", 900);
  assert.deepEqual(l.used, [], "API only: nothing heard here");
  const chats = asked.filter((a) => a.path === "/chat/completions");
  assert.equal(chats.length, 1, "one listen for both");
  const c = chats[0]!.body;
  assert.equal(c.model, "google/gemini-3.5-flash-lite");
  assert.equal(c.messages[1].content[1].type, "input_audio");
  assert.equal(c.response_format.type, "json_schema");
  assert.deepEqual(c.provider, { zdr: true });
  assert.equal(heard.summary, "One person talking, with rain on a window.");
  assert.equal(heard.soundModel, "Gemini 3.5 Flash-Lite in the cloud");
  assert.deepEqual(
    heard.sounds.map((s) => [s.label, s.at]),
    [
      ["Laughter", [1]],
      ["Rain", [0, 5]],
    ],
  );
  const text = heardText(heard);
  assert.match(text, /Heard on OpenRouter, in the cloud\./);
  assert.match(
    text,
    /How it sounded \(Gemini 3\.5 Flash-Lite on OpenRouter, in the cloud; observations, not verdicts\): Unhurried and warm.*Around the voice: Steady rain on glass/,
  );
  assert.match(text, /Words \(Cohere Transcribe 2 on OpenRouter, in the cloud/);
});

test("tone from the cloud beside words heard here says where each was heard", async () => {
  const { cloud } = await cloudWith({}, { listening: { on: true, maxSeconds: 10 } });
  const long = async () => wave(12);
  const w = await new CloudSpeech(local().speech, cloud, long).transcribe("note.webm", 900);
  assert.equal(w.model, "Parakeet");
  assert.match(toneText(w)!, /^How it sounded \(Gemini 3\.5 Flash-Lite, first 0:10 on OpenRouter, in the cloud;/);
  const broken = await cloudWith({ failListen: 503 }, { listening: { on: true } });
  const w2 = await new CloudSpeech(local().speech, broken.cloud, decode).transcribe("note.webm", 900);
  assert.equal(toneText(w2), "Tone not heard: the cloud couldn't listen (the provider is down).");
});

test("when the cloud can't listen, this machine's ears hear it and say why", async () => {
  const { cloud } = await cloudWith({ failListen: 500 }, { listening: { on: true } });
  const l = local();
  const { raw } = await new CloudEars(l.ears, cloud, decode).listen("note.webm", 900);
  assert.deepEqual(l.used, ["ears"]);
  assert.match(heardText(fromListen(raw)), /Heard here; the cloud couldn't listen \(the provider is down\)\./);
});

test("a cap stops cloud jobs for the month once reached", async () => {
  const { cloud } = await cloudWith({}, { words: { on: true }, capUsd: 0.0001 });
  const l = local();
  await new CloudSpeech(l.speech, cloud, decode).transcribe("note.webm", 900);
  assert.equal(cloud.capReached, true);
  assert.equal(cloud.wantsWords, false);
  await new CloudSpeech(l.speech, cloud, decode).transcribe("note.webm", 900);
  assert.deepEqual(l.used, ["speech"], "the next note is heard here");
});

test("rawOf says when only the start was listened to", () => {
  const l = listenedFrom(JSON.stringify({ summary: "Talk.", mix: { speech: 1 }, sounds: [], tone: "", background: "" }), "Gemini", 300);
  assert.match(String(rawOf(l, 600).summary), /only the first 5:00 was listened to/);
});

test("speaking in the cloud: the chosen model and voice, privately, kept as a copy", async () => {
  const { cloud, asked } = await cloudWith({}, { speaking: { model: "mistralai/voxtral-mini-tts-3-0", voice: "en_paul_neutral" } });
  const sp = new Speaking(fileFor(), undefined, undefined, cloud);
  sp.update({ choice: "cloud" });
  const speaker = sp.speaker();
  assert.deepEqual(await speaker.ready(), { ready: true });
  const root = fs.mkdtempSync(path.join(tmp, "cloud-speech-"));
  assert.deepEqual(await speech("Good night.", { root, speaker }), MP3);
  assert.deepEqual(await speech("Good night.", { root, speaker }), MP3);
  const said = asked.filter((a) => a.path === "/audio/speech");
  assert.equal(said.length, 1, "the kept copy plays again without asking");
  assert.equal(said[0]!.body.model, "mistralai/voxtral-mini-tts-3-0");
  assert.equal(said[0]!.body.voice, "en_paul_neutral");
  assert.equal(said[0]!.body.response_format, "mp3");
  assert.deepEqual(said[0]!.body.provider, { zdr: true });
  assert.equal(said[0]!.body.input_references, undefined, "no voice sample is sent unless one is set");
  assert.equal(cloud.info().usage.speaking.characters, "Good night.".length);
  cloud.update({ key: "" });
  assert.match((await sp.speaker().ready()).why ?? "", /OpenRouter key/);
});

test("a voice sample is kept on this machine and sent only with speech", async () => {
  const { cloud, asked } = await cloudWith();
  const clip = Buffer.from("RIFF....WAVEfake-sample");
  const before = cloud.speakerId;
  cloud.setSample(clip, ".wav", "A calm line.");
  assert.notEqual(cloud.speakerId, before, "a new voice is a new copy");
  assert.deepEqual(cloud.info().speaking.sample, { transcript: "A calm line.", bytes: clip.length });
  assert.equal(asked.length, 0, "keeping it sends nothing");
  await cloud.speak("Hello.");
  const refs = asked.find((a) => a.path === "/audio/speech")!.body.input_references;
  assert.equal(refs[0].type, "input_audio");
  assert.equal(refs[0].input_audio.data, `data:audio/wav;base64,${clip.toString("base64")}`);
  assert.deepEqual(refs[1], { type: "text", text: "A calm line." });
  cloud.clearSample();
  assert.equal(cloud.info().speaking.sample, null);
  assert.throws(() => cloud.setSample(Buffer.alloc(0), ".wav", ""), /empty/);
});

test("the routes: API only sends every job to the cloud and back, and the key test sends no audio", async () => {
  const stand = standIn();
  const orBase = await start(stand.server);
  const cloud = new CloudVoice(fileFor(), orBase);
  const sp = new Speaking(fileFor(), undefined, undefined, cloud);
  sp.update({ choice: "elevenlabs" });
  const app = express();
  app.use(express.json());
  app.post("/api/login", (req, res) => {
    auth.setSessionCookie(req, res);
    res.json({ ok: true });
  });
  registerCloudVoice(app, { cloud, speaking: sp });
  const base = await start(http.createServer(app));
  assert.equal((await fetch(`${base}/api/cloud-voice`)).status, 401);
  const cookie = (await fetch(`${base}/api/login`, { method: "POST" })).headers.get("set-cookie")!.split(";")[0]!;
  const patch = (body: unknown) =>
    fetch(`${base}/api/cloud-voice`, { method: "PATCH", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });

  const noKey = await patch({ apiOnly: true });
  assert.equal(noKey.status, 400);
  assert.match(((await noKey.json()) as { error: string }).error, /key first/);

  const on = (await (await patch({ key: KEY, apiOnly: true })).json()) as { apiOnly: boolean; speakingChoice: string; hasKey: boolean; words: { on: boolean } };
  assert.equal(on.apiOnly, true);
  assert.equal(on.speakingChoice, "cloud");
  assert.equal(on.words.on, true);
  assert.equal(JSON.stringify(on).includes(KEY), false);

  const t = (await (await fetch(`${base}/api/cloud-voice/test`, { method: "POST", headers: { cookie } })).json()) as { ok: boolean; message: string };
  assert.equal(t.ok, true);
  assert.match(t.message, /\$4\.50 left/);
  assert.deepEqual(
    stand.asked.map((a) => a.path),
    ["/key"],
    "the test only asks about the key",
  );

  const sample = await fetch(`${base}/api/cloud-voice/sample?name=clip.wav&transcript=${encodeURIComponent("Hi there.")}`, {
    method: "POST",
    headers: { cookie, "content-type": "audio/wav" },
    body: Buffer.from("RIFF-fake-clip"),
  });
  assert.equal(((await sample.json()) as { speaking: { sample: { transcript: string } } }).speaking.sample.transcript, "Hi there.");

  const off = (await (await patch({ apiOnly: false })).json()) as { apiOnly: boolean; speakingChoice: string; listening: { on: boolean } };
  assert.equal(off.apiOnly, false);
  assert.equal(off.speakingChoice, "elevenlabs", "Speaking goes back to what it was");
  assert.equal(off.listening.on, false);

  // ElevenLabs with a key and a voice is an API already: API only keeps it, and counts it.
  sp.update({ elevenlabs: { key: "el-made-up-key", voiceId: "voice-1" } });
  const withEleven = (await (await patch({ apiOnly: true })).json()) as { apiOnly: boolean; speakingChoice: string; words: { on: boolean } };
  assert.equal(withEleven.speakingChoice, "elevenlabs", "ElevenLabs stays the voice");
  assert.equal(withEleven.apiOnly, true);
  assert.equal(withEleven.words.on, true);
  const elevenOff = (await (await patch({ apiOnly: false })).json()) as { apiOnly: boolean; speakingChoice: string };
  assert.equal(elevenOff.speakingChoice, "elevenlabs");
  assert.equal(elevenOff.apiOnly, false);
});
