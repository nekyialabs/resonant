import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { tmp } from "./helpers.ts";

// A voice server (Resonant Voice on a PC with a graphics card) hears voice notes first, and this
// machine hears them itself whenever it can't: off, paused, slow, refusing the key, or switched
// off here. These tests run a stand-in voice server that answers the way voice/resonant_voice/api.py does.

const { VoiceServer, VoiceServerRunner, parseConnectLink, soundRows, toWav } = await import("../server/listen/remote.ts");
const { BuiltInSpeech } = await import("../server/listen/speech.ts");
const { heardText, wordsText, placeText, toneText, fromListen } = await import("../server/hearing.ts");
const { LABELS } = await import("../server/listen/labels.ts");
const { SAMPLE_RATE } = await import("../server/listen/dsp.ts");
const express = (await import("express")).default;
const auth = await import("../server/auth.ts");
const { registerVoiceServer } = await import("../server/voice-server-routes.ts");

type Mode = "on" | "paused" | "slow" | "slow-health" | "no-tone" | "no-words";
const stand = {
  mode: "on" as Mode,
  codes: new Set(["K7QXM2PD"]),
  keys: new Set<string>(),
  health: 0,
  listens: 0,
  disconnects: 0,
  /** Keys the voice server wants replaced (its health check says "rotate"). */
  rotateAsk: new Set<string>(),
  /** A new key handed out, and the old key it replaces once it's first used. */
  pending: new Map<string, string>(),
  rotations: 0,
  lastParts: "",
  lastBody: Buffer.alloc(0),
};

const json = (res: http.ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};
const refuse = (res: http.ServerResponse, status: number, code: string, message: string) =>
  json(res, status, { error: { message, type: status < 500 ? "invalid_request_error" : "server_error", code } });

const voice = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => chunks.push(c));
  req.on("end", () => {
    const body = Buffer.concat(chunks);
    const key = (req.headers.authorization ?? "").replace(/^Bearer /, "");
    if (req.url === "/v1/connect" && req.method === "POST") {
      const { code, name } = JSON.parse(body.toString()) as { code: string; name: string };
      if (!stand.codes.delete(code)) return refuse(res, 400, "bad_link", "this connect link is used up or too old; make a new one on the voice server's page");
      const secret = `rvk_${Math.random().toString(36).slice(2)}`;
      stand.keys.add(secret);
      return json(res, 200, { key: secret, name, server: "studio-pc", url: "https://studio-pc.your-tailnet.ts.net:8443" });
    }
    if (!stand.keys.has(key)) return refuse(res, 401, "invalid_api_key", "a voice server key is needed (Authorization: Bearer rvk_...)");
    const old = stand.pending.get(key);
    if (old) {
      // The new key's first use: the old one stops working.
      stand.pending.delete(key);
      stand.keys.delete(old);
    }
    if (req.url === "/v1/rotate" && req.method === "POST") {
      stand.rotations++;
      const fresh = `rvk_${Math.random().toString(36).slice(2)}`;
      stand.keys.add(fresh);
      stand.pending.set(fresh, key);
      stand.rotateAsk.delete(key);
      return json(res, 200, { key: fresh, name: "VPS" });
    }
    if (req.url === "/v1/health") {
      stand.health++;
      const paused = stand.mode === "paused";
      const answer = () =>
        json(res, 200, {
          ok: !paused,
          paused,
          name: "studio-pc",
          version: "0.1.0",
          jobs: ["words", "sounds", "tone"],
          card: { name: "NVIDIA GeForce RTX 5060 Ti" },
          ...(stand.rotateAsk.has(key) ? { rotate: true } : {}),
        });
      if (stand.mode === "slow-health") setTimeout(answer, 150);
      else answer();
      return;
    }
    if (req.url === "/v1/disconnect") {
      stand.disconnects++;
      stand.keys.delete(key);
      return json(res, 200, { ok: true });
    }
    if (req.url === "/v1/audio/listen") {
      stand.listens++;
      stand.lastBody = body;
      stand.lastParts = body.toString("latin1").match(/name="parts"\r\n\r\n([^\r]*)/)?.[1] ?? "";
      if (stand.mode === "paused") return refuse(res, 503, "paused", "the voice server is paused");
      const answer = () =>
        json(res, 200, {
          duration: 4,
          heard_on: "studio-pc",
          words:
            stand.mode === "no-words"
              ? null
              : {
                  text: "hello there love",
                  language: "en",
                  segments: [
                    { start: 0.2, end: 1.6, text: "hello there" },
                    { start: 2.0, end: 3.4, text: " love" },
                  ],
                  spans: [
                    { start: 0.2, end: 1.6 },
                    { start: 2.0, end: 3.4 },
                  ],
                  model: "Cohere Transcribe 2",
                },
          sounds: {
            model: "CED base",
            window: 2,
            hop: 1,
            rows: [0, 1, 2, 3].map((at) => ({
              at,
              scores: [
                { label: "Speech", score: 0.9 },
                { label: at === 2 ? "Laughter" : "Silence", score: 0.6 },
                { label: "Not a sound we know", score: 0.5 },
              ],
            })),
          },
          tone: stand.mode === "no-tone" ? null : { model: "MOSS-Audio 4B", description: "A soft, unhurried voice that brightens near the end." },
          errors: stand.mode === "no-tone" ? { tone: "no room on the card" } : stand.mode === "no-words" ? { words: "no words model" } : {},
        });
      if (stand.mode === "slow") setTimeout(answer, 600);
      else answer();
      return;
    }
    if (req.url === "/v1/audio/speech") {
      stand.lastBody = body;
      if (stand.mode === "paused") return refuse(res, 503, "paused", "the voice server is paused");
      const { input } = JSON.parse(body.toString()) as { input: string };
      if (!input.trim()) return refuse(res, 400, "no_text", "there's no text to say");
      res.writeHead(200, { "content-type": "audio/mpeg", "x-audio-seconds": "1.5" });
      return res.end(Buffer.from(`ID3 ${input}`));
    }
    refuse(res, 404, "not_found", "no such endpoint");
  });
});
await new Promise<void>((r) => voice.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${(voice.address() as AddressInfo).port}`;
after(() => voice.close());

/** This machine's own hearing, standing in for the hearing process. */
const local = {
  transcribes: 0,
  tags: 0,
  async transcribe() {
    this.transcribes++;
    return { segments: [{ at: 0, end: 1, text: "heard here" }], language: "en", spans: [{ start: 0, end: 1 }] };
  },
  async tag(_dir: string, wave: Float32Array) {
    this.tags++;
    return [new Float32Array(LABELS.length).fill(wave.length ? 0.01 : 0)];
  },
  rest() {},
};
const files = { kind: "nemo" as const, encoder: "e", decoder: "d", joiner: "j", tokens: "t", vad: "v", language: "" };
let n = 0;
/** A different recording each time, so one test's answer isn't another's. */
const note = (seconds = 4) => {
  n++;
  return Float32Array.from({ length: seconds * SAMPLE_RATE }, (_, i) => 0.2 * Math.sin((2 * Math.PI * (200 + n) * i) / SAMPLE_RATE));
};
const reset = (mode: Mode = "on") => {
  stand.mode = mode;
  stand.health = stand.listens = 0;
  local.transcribes = local.tags = 0;
};
const connected = async (name = "vs") => {
  const code = `CODE${Math.random().toString(36).slice(2, 10)}`;
  stand.codes.add(code);
  const v = new VoiceServer(path.join(tmp, "data", `${name}-${n++}.json`));
  await v.connect(`${origin}/connect/${code}`, "VPS");
  return v;
};

test("a connect link is the voice server's address and a code; a key never needs typing", () => {
  assert.deepEqual(parseConnectLink("https://studio-pc.your-tailnet.ts.net:8443/connect/AbC-12_xyz"), {
    origin: "https://studio-pc.your-tailnet.ts.net:8443",
    code: "AbC-12_xyz",
  });
  assert.deepEqual(parseConnectLink("  http://127.0.0.1:7870/connect/K7QXM2PD/ "), { origin: "http://127.0.0.1:7870", code: "K7QXM2PD" });
  assert.deepEqual(parseConnectLink("http://100.101.1.2:7870/connect/K7QXM2PD").origin, "http://100.101.1.2:7870", "a tailnet address may be plain http");
  assert.throws(() => parseConnectLink("rvk_abcdef"), /isn't a link/);
  assert.throws(() => parseConnectLink("https://pc.example/#pair=K7QX"), /ends in \/connect\//);
  assert.throws(() => parseConnectLink("http://example.com/connect/K7QXM2PD"), /needs https/);
});

test("connecting trades the link for a key, keeps it on this machine only, and a used link says so", async () => {
  const file = path.join(tmp, "data", "voice-server.json");
  const v = new VoiceServer(file);
  assert.equal(v.connection, null);
  const state = await v.connect(`${origin}/connect/K7QXM2PD`, "VPS");
  assert.deepEqual(state, { state: "on", jobs: ["words", "sounds", "tone"], card: "NVIDIA GeForce RTX 5060 Ti", version: "0.1.0" });
  const kept = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.match(kept.key, /^rvk_/);
  assert.equal(kept.server, "studio-pc");
  assert.equal(kept.keyName, "VPS");
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal("key" in v.connection!, false, "the page is never given the key");
  // A restart reads it back.
  assert.equal(new VoiceServer(file).connection?.server, "studio-pc");
  await assert.rejects(
    () => new VoiceServer(path.join(tmp, "data", "other.json")).connect(`${origin}/connect/K7QXM2PD`, "VPS"),
    /said no: this connect link is used up/,
  );
  // Disconnect forgets the key here and asks the voice server to drop it.
  const before = stand.disconnects;
  await v.disconnect();
  assert.equal(stand.disconnects, before + 1);
  assert.equal(fs.existsSync(file), false);
  assert.equal(v.connection, null);
});

test("with the voice server on, a note is uploaded once and its words, sounds and tone come back from it", async () => {
  reset();
  const v = await connected();
  const runner = new VoiceServerRunner(local, v);
  const wave = note();
  const rows = await runner.tag("ced", wave);
  const written = await runner.transcribe(files, wave);
  assert.equal(stand.listens, 1, "the sounds and the words share one upload");
  assert.equal(stand.lastParts, "words,sounds,tone");
  assert.equal(stand.lastBody.includes(Buffer.from("RIFF")), true, "it sends the 16 kHz WAV it already has");
  assert.equal(local.transcribes + local.tags, 0, "this machine heard nothing itself");
  assert.equal(rows.length, 4);
  const speech = LABELS.findIndex((l) => l.name === "Speech");
  const laugh = LABELS.findIndex((l) => l.name === "Laughter");
  assert.equal(rows[0]![speech]!.toFixed(2), "0.90");
  assert.equal(rows[2]![laugh]!.toFixed(2), "0.60");
  assert.deepEqual(written.segments, [
    { at: 0.2, end: 1.6, text: "hello there" },
    { at: 2, end: 3.4, text: "love" },
  ]);
  assert.equal(written.model, "Cohere Transcribe 2");
  assert.deepEqual(written.heardOn, { server: "studio-pc's graphics card" });
  assert.deepEqual(written.tone, { text: "A soft, unhurried voice that brightens near the end.", model: "MOSS-Audio 4B" });
  assert.equal(written.toneMissing, null);
  assert.ok(v.connection?.lastUsed, "last used is kept for the page");
});

test("with the voice server off, the note is heard here and the agent is told why; notes in a row don't each ask again", async () => {
  reset();
  const v = await connected();
  // The PC goes to sleep: nothing listens at its address any more.
  (v as unknown as { link: { url: string } }).link.url = "http://127.0.0.1:9";
  const runner = new VoiceServerRunner(local, v);
  const a = await runner.transcribe(files, note());
  assert.deepEqual(a.segments, [{ at: 0, end: 1, text: "heard here" }]);
  assert.equal(a.heardOn?.server, null);
  assert.match(a.heardOn?.why ?? "", /^the voice server didn't answer \(.+\)$/, "with the reason it couldn't be reached");
  assert.equal(a.tone, null);
  assert.equal(a.toneMissing, "the voice server is off");
  assert.equal(v.last?.state, "off");
  const checks = v.last;
  await runner.transcribe(files, note());
  await runner.transcribe(files, note());
  assert.equal(local.transcribes, 3);
  assert.equal(v.last, checks, "later notes didn't ask again");
});

test("a note whose length isn't whole seconds is heard on the voice server too", async () => {
  reset();
  const v = await connected();
  const runner = new VoiceServerRunner(local, v);
  const wave = note(5).subarray(0, 69144); // 4.3215 s: a time limit of 12160.75 ms
  const w = await runner.transcribe(files, wave);
  assert.equal(w.heardOn?.server, "studio-pc's graphics card");
  assert.equal(local.transcribes, 0);
});

test("an 'off' from a while ago is looked at again before a note gives up on the voice server", async () => {
  reset();
  const v = await connected();
  const link = (v as unknown as { link: { url: string } }).link;
  const real = link.url;
  link.url = "http://127.0.0.1:9";
  assert.equal((await v.check(true)).state, "off");
  link.url = real; // the PC is back
  (v as unknown as { checked: { at: number } }).checked.at -= 5000;
  const runner = new VoiceServerRunner(local, v);
  const w = await runner.transcribe(files, note());
  assert.equal(w.heardOn?.server, "studio-pc's graphics card");
  assert.equal(local.transcribes, 0);
});

test("a first check gets longer to answer than later ones, so a slow first route over the tailnet isn't taken for off", async () => {
  reset("slow-health");
  const code = `CODE${Math.random().toString(36).slice(2, 10)}`;
  stand.codes.add(code);
  const v = new VoiceServer(path.join(tmp, "data", `cold-${n++}.json`));
  v.healthLimit = (warm) => (warm ? 50 : 1000);
  assert.equal((await v.connect(`${origin}/connect/${code}`, "VPS")).state, "on", "cold: waited for the slow answer");
  assert.equal((await v.check(true)).state, "off", "warm: a slow answer is off");
  assert.equal((await v.check(true)).state, "on", "off last time: cold again");
});

test("paused, slow, or missing a part: whatever it can't do is heard here, and the rest still comes from it", async () => {
  reset("paused");
  const paused = new VoiceServerRunner(local, await connected());
  const p = await paused.transcribe(files, note());
  assert.deepEqual(p.heardOn, { server: null, why: "the voice server is paused" });
  assert.equal(p.toneMissing, "the voice server is paused");
  assert.equal(stand.listens, 0, "a paused server isn't sent the note");

  reset("slow");
  const sv = await connected();
  sv.timeLimit = () => 200;
  const s = await new VoiceServerRunner(local, sv).transcribe(files, note());
  assert.deepEqual(s.heardOn, { server: null, why: "the voice server took too long" });
  assert.equal(local.transcribes, 1);

  reset("no-tone");
  const t = await new VoiceServerRunner(local, await connected()).transcribe(files, note());
  assert.equal(t.heardOn?.server, "studio-pc's graphics card");
  assert.equal(t.tone, null);
  assert.equal(t.toneMissing, "the voice server couldn't (no room on the card)");

  reset("no-words");
  const r = new VoiceServerRunner(local, await connected());
  const wave = note();
  await r.tag("ced", wave);
  const w = await r.transcribe(files, wave);
  assert.equal(local.tags, 0, "its sounds were used");
  assert.equal(local.transcribes, 1, "the words were written down here");
  assert.match(w.heardOn?.why ?? "", /couldn't write it down \(no words model\)/);
});

test("switched off here, or never connected, nothing changes: this machine hears it and says nothing of a voice server", async () => {
  reset();
  const v = await connected();
  v.setOn(false);
  const off = await new VoiceServerRunner(local, v).transcribe(files, note());
  assert.equal(off.heardOn, undefined);
  assert.equal(stand.listens, 0);
  const none = await new VoiceServerRunner(local, new VoiceServer(path.join(tmp, "data", "none.json"))).transcribe(files, note());
  assert.equal(none.heardOn, undefined);
  assert.equal(local.transcribes, 2);
});

test("a key the voice server forgot is noticed, and the note is heard here", async () => {
  reset();
  const v = await connected();
  stand.keys.clear();
  const w = await new VoiceServerRunner(local, v).transcribe(files, note());
  assert.equal(w.heardOn?.server, null);
  assert.match(w.heardOn?.why ?? "", /doesn't know this machine's key/);
  assert.equal(v.last?.state, "refused");
});

test("asked to rotate, this machine takes a new key by itself, keeps it, and the old key stops working", async () => {
  reset();
  const v = await connected("rotate");
  const file = (v as unknown as { file: string }).file;
  const oldKey = JSON.parse(fs.readFileSync(file, "utf8")).key as string;
  const before = stand.rotations;
  // Not asked: nothing changes.
  await v.check(true);
  assert.equal(stand.rotations, before);
  stand.rotateAsk.add(oldKey);
  assert.equal((await v.check(true)).state, "on");
  for (let i = 0; i < 100 && JSON.parse(fs.readFileSync(file, "utf8")).key === oldKey; i++) await new Promise((r) => setTimeout(r, 20));
  const newKey = JSON.parse(fs.readFileSync(file, "utf8")).key as string;
  assert.notEqual(newKey, oldKey);
  assert.match(newKey, /^rvk_/);
  assert.equal(stand.rotations, before + 1);
  for (let i = 0; i < 100 && stand.keys.has(oldKey); i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(stand.keys.has(oldKey), false, "the new key was used at once, so the old one is retired");
  assert.equal((await v.check(true)).state, "on");
  assert.equal(stand.rotations, before + 1, "asked once, rotated once");
  // A restart reads the new key back.
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).key, newKey);
});

test("the speech model reports what the voice server used, and measures the voice from its spans", async () => {
  reset();
  const folder = path.join(tmp, "fake-whisper");
  fs.mkdirSync(folder, { recursive: true });
  for (const f of ["base-encoder.int8.onnx", "base-decoder.int8.onnx", "base-tokens.txt", "silero_vad.onnx"]) fs.writeFileSync(path.join(folder, f), "");
  const was = process.env.RESONANT_SPEECH_MODEL;
  process.env.RESONANT_SPEECH_MODEL = folder;
  try {
    const wave = note();
    const speech = new BuiltInSpeech(path.join(tmp, "data"), {
      sherpa: {} as never,
      runner: new VoiceServerRunner(local, await connected()),
      decode: async () => wave,
    });
    const w = await speech.transcribe("note.wav", 60);
    assert.equal(w.model, "Cohere Transcribe 2");
    assert.equal(w.text, "hello there love");
    assert.equal(w.voice?.wordsPerMinute !== null, true);
    assert.match(wordsText(w), /^Words \(Cohere Transcribe 2 on studio-pc's graphics card, en; may have mistakes\):/);
    assert.match(toneText(w)!, /^How it sounded \(MOSS-Audio 4B on studio-pc's graphics card; observations, not verdicts\): A soft, unhurried voice/);
  } finally {
    if (was === undefined) delete process.env.RESONANT_SPEECH_MODEL;
    else process.env.RESONANT_SPEECH_MODEL = was;
  }
});

test("what the agent reads says where it was heard, and how it sounded or why not", () => {
  assert.equal(placeText({ server: "studio-pc's graphics card" }, { server: "studio-pc's graphics card" }), "Heard on studio-pc's graphics card.");
  assert.equal(placeText(null, { server: null, why: "the voice server didn't answer" }), "Heard here; the voice server didn't answer.");
  assert.equal(
    placeText({ server: "studio-pc's graphics card" }, { server: null, why: "x" }),
    "Sounds heard on studio-pc's graphics card; words heard here (x).",
  );
  assert.equal(placeText(null, null), null, "no voice server, no line");

  const raw = {
    summary: "Mostly speech.",
    duration: 4,
    mix: { speech: 0.9 },
    voices: [{ label: "Speech" }],
    model: { name: "CED base (AudioSet, 521 sounds)" },
    heard_on: { server: null, why: "the voice server didn't answer" },
  };
  const heard = fromListen(raw);
  assert.equal(heard.soundModel, "CED base");
  heard.words = {
    text: "hi",
    segments: [{ at: 0, end: 1, text: "hi" }],
    language: "en",
    model: "Parakeet TDT 0.6B",
    voice: { talking: 1, wordsPerMinute: 60, loudness: null, pauses: null, pitch: null },
    heardOn: { server: null, why: "the voice server didn't answer" },
    tone: null,
    toneMissing: "the voice server is off",
  };
  const text = heardText(heard);
  const lines = text.split("\n");
  assert.equal(lines[1], "Heard here; the voice server didn't answer.");
  assert.match(lines[2]!, /^Voice \(measured, not interpreted\)/);
  assert.equal(lines[3], "Tone not heard: the voice server is off.");
  assert.match(lines.at(-1)!, /^Words \(Parakeet TDT 0\.6B on this machine, en; may have mistakes\): hi$/);

  // Without a voice server, nothing new is said.
  const plain = fromListen({ ...raw, heard_on: undefined });
  plain.words = { text: "hi", segments: [{ at: 0, end: 1, text: "hi" }], language: "en", model: "Parakeet TDT 0.6B" };
  assert.doesNotMatch(heardText(plain), /Heard here|Heard on|Tone/);
});

test("sound rows map by name onto Resonant's labels, and a WAV is a WAV", () => {
  const rows = soundRows([
    {
      at: 0,
      scores: [
        { label: "Meow", score: 0.8 },
        { label: "Made up", score: 1 },
        { label: "Cat", score: 7 },
      ],
    },
  ]);
  assert.equal(rows[0]!.length, LABELS.length);
  assert.equal(rows[0]![LABELS.findIndex((l) => l.name === "Meow")]!.toFixed(1), "0.8");
  assert.equal(rows[0]![LABELS.findIndex((l) => l.name === "Cat")], 1, "scores stay within 0 to 1");
  const wav = toWav(Float32Array.from([0, 0.5, -1, 2]));
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.readUInt32LE(24), SAMPLE_RATE);
  assert.deepEqual([wav.readInt16LE(44), wav.readInt16LE(46), wav.readInt16LE(48), wav.readInt16LE(50)], [0, 16384, -32767, 32767]);
});

test("Settings › Hearing › Voice server: connect with a link, test, switch off, disconnect; the key never reaches the page", async () => {
  reset();
  const v = new VoiceServer(path.join(tmp, "data", "routes.json"));
  const app = express();
  app.use(express.json());
  app.post("/api/login", (req, res) => {
    auth.setSessionCookie(req, res);
    res.json({ ok: true });
  });
  registerVoiceServer(app, v);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    assert.equal((await fetch(`${base}/api/voice-server`)).status, 401, "it needs a login");
    const cookie = (await fetch(`${base}/api/login`, { method: "POST" })).headers.get("set-cookie")!.split(";")[0]!;
    const call = (p: string, method = "GET", body?: unknown) =>
      fetch(base + p, { method, headers: { cookie, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

    assert.deepEqual(await (await call("/api/voice-server")).json(), { connected: false });
    const bad = await call("/api/voice-server/connect", "POST", { link: "nonsense" });
    assert.equal(bad.status, 400);
    assert.match(((await bad.json()) as { error: string }).error, /isn't a link/);

    stand.codes.add("ROUTE1234");
    const res = await call("/api/voice-server/connect", "POST", { link: `${origin}/connect/ROUTE1234` });
    const text = await res.text();
    assert.equal(res.status, 200, text);
    assert.doesNotMatch(text, /rvk_/, "the key stays on the machine");
    const info = JSON.parse(text);
    assert.equal(info.server, "studio-pc");
    assert.equal(info.on, true);
    assert.deepEqual(info.status.jobs, ["words", "sounds", "tone"]);

    const tested = (await (await call("/api/voice-server/test", "POST", {})).json()) as { ok: boolean; message: string };
    assert.equal(tested.ok, true);
    assert.match(tested.message, /^Heard a test sound on studio-pc's graphics card in \d+\.\d s\. It offers words, sounds and tone\.$/);
    assert.equal(stand.lastParts, "words,sounds");

    assert.equal(((await (await call("/api/voice-server", "PATCH", { on: false })).json()) as { on: boolean }).on, false);
    assert.equal((await call("/api/voice-server", "PATCH", { on: "no" })).status, 400);

    stand.mode = "paused";
    const paused = (await (await call("/api/voice-server/test", "POST", {})).json()) as { ok: boolean; message: string };
    assert.equal(paused.ok, false);
    assert.equal(paused.message, "studio-pc is paused. Voice notes are heard here until it resumes.");

    assert.deepEqual(await (await call("/api/voice-server", "DELETE")).json(), { connected: false });
  } finally {
    server.close();
  }
});

test("speaking: the words go to the voice server and its audio comes back; a pause says why", async () => {
  reset();
  const v = await connected();
  const audio = await v.speak("Hello, love.");
  assert.equal(audio.toString(), "ID3 Hello, love.");
  assert.deepEqual(JSON.parse(stand.lastBody.toString()), { input: "Hello, love.", voice: "default", response_format: "mp3" });
  stand.mode = "paused";
  await assert.rejects(v.speak("Hello."), /studio-pc couldn't speak it: the voice server is paused/);
  reset();
  // Hearing switched off here doesn't silence the voice: speaking is chosen on its own.
  v.setOn(false);
  assert.equal((await v.speak("Hello.")).toString(), "ID3 Hello.");
  await assert.rejects(new VoiceServer(path.join(tmp, "data", "never.json")).speak("Hello."), /No voice server is connected/);
});
