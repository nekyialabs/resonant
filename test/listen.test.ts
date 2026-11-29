import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.ts";

// Resonant's own ears (server/listen). The model itself is only run when its weights are here:
// RESONANT_SOUND_MODEL points at yamnet.h5 (CI downloads it). Everything around it runs always.

const { Fft, chromaVector, estimateKey, estimateTempo, logMel, melMatrix, onsetEnvelope, padWaveform, patches, SAMPLE_RATE } = await import("../server/listen/dsp.ts");
const { describe, clock } = await import("../server/listen/describe.ts");
const { LABELS } = await import("../server/listen/labels.ts");
const { drawPicture } = await import("../server/listen/picture.ts");
const { BuiltInEars } = await import("../server/listen/engine.ts");
const { Hearing, builtInEars, isHeard } = await import("../server/hearing.ts");

const at = (name: string) => LABELS.findIndex((l) => l.name === name);
const tone = (seconds: number, hz: number[], rate = SAMPLE_RATE) =>
  Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => hz.reduce((s, f) => s + Math.sin((2 * Math.PI * f * i) / rate), 0) / hz.length / 2);

/** A 16-bit mono WAV, which ffmpeg (and so Resonant) can open. */
function wav(samples: Float32Array, rate = SAMPLE_RATE): Buffer {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((v, i) => data.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32767))), i * 2));
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

test("the FFT matches a plain DFT", () => {
  const n = 64;
  const x = Float64Array.from({ length: n }, (_, i) => Math.sin(i * 0.7) + 0.3 * Math.cos(i * 2.1) + (i % 5) * 0.1);
  const out = new Fft(n).magnitude(x, new Float64Array(n / 2 + 1));
  for (let k = 0; k <= n / 2; k++) {
    let re = 0;
    let im = 0;
    for (let t = 0; t < n; t++) {
      re += x[t]! * Math.cos((2 * Math.PI * k * t) / n);
      im -= x[t]! * Math.sin((2 * Math.PI * k * t) / n);
    }
    assert.ok(Math.abs(out[k]! - Math.hypot(re, im)) < 1e-9, `bin ${k}`);
  }
});

test("the front end is laid out the way YAMNet's is", () => {
  const mel = melMatrix();
  assert.equal(mel.length, 257);
  assert.ok(mel[0]!.every((v) => v === 0));
  assert.ok(mel.every((row) => row.every((v) => v >= 0 && v <= 1)));
  assert.equal(padWaveform(new Float32Array(0)).length, 15600);
  assert.equal(padWaveform(new Float32Array(15601)).length, 15600 + 7680);
  // One second: padded to 1.455 s, 144 frames, two patches of 96 x 64.
  const frames = logMel(new Float32Array(SAMPLE_RATE));
  assert.equal(frames.length, 144);
  const ps = patches(frames);
  assert.equal(ps.length, 2);
  assert.equal(ps[0]!.length, 96 * 64);
  assert.ok(Math.abs(ps[0]![0]! - Math.log(0.001)) < 1e-6, "silence is log(offset)");
});

test("scores become what a listener would say", () => {
  const n = 10;
  const rows = Array.from({ length: n }, () => new Float32Array(LABELS.length));
  const set = (name: string, from: number, to: number, v: number) => {
    for (let w = from; w < to; w++) rows[w]![at(name)] = v;
  };
  set("Speech", 0, 7, 0.9);
  set("Silence", 7, 10, 0.8);
  set("Dog", 2, 4, 0.7);
  set("Bark", 2, 4, 0.6);
  set("Animal", 2, 4, 0.8);
  const d = describe(rows, 5.3);
  assert.deepEqual(d.mix, { speech: 0.7, singing: 0, music: 0, quiet: 0.3, other: 0 });
  assert.equal(d.sounds.length, 1, "animal is folded away, bark folds into dog");
  assert.deepEqual(d.sounds[0]!.details, ["Bark"]);
  assert.deepEqual(d.sounds[0]!.times, [[0.96, 2.4]]);
  assert.equal(d.summary, "0:05 of audio: mostly speech (70%), with quiet (30%). Also heard: dog at 0:01.");
  assert.deepEqual(d.moments, [{ start: 1, end: 2.4, labels: [{ label: "Dog", score: 0.7 }], sure: "sure", from: "room" }]);
  assert.equal(describe([], 0).summary, "Nothing to hear: the file is empty.");
  assert.equal(clock(3725), "1:02:05");

  // The most specific instrument wins.
  const music = Array.from({ length: 4 }, () => {
    const r = new Float32Array(LABELS.length);
    r[at("Music")] = 0.9;
    r[at("Keyboard (musical)")] = 0.6;
    r[at("Piano")] = 0.5;
    return r;
  });
  assert.deepEqual(describe(music, 2.4).instruments.map((i) => i.label), ["Piano"]);
});

test("tempo and key come out of a steady beat and a C major chord", () => {
  const rate = SAMPLE_RATE;
  const beat = new Float32Array(rate * 8);
  for (let b = 0; b < 16; b++) for (let i = 0; i < 400; i++) beat[Math.round(b * 0.5 * rate) + i] = Math.sin(i * 0.9) * (1 - i / 400);
  const bpm = estimateTempo(onsetEnvelope(beat, 1024, 256), rate, 256)!;
  assert.ok(Math.abs(bpm - 120) < 4, `tempo ${bpm}`);
  const chord = tone(4, [261.63, 329.63, 392.0, 523.25]);
  const key = estimateKey(chromaVector(chord, rate))!;
  assert.equal(`${key.tonic} ${key.mode}`, "C major");
});

test("a picture of a sound is a PNG Claude can read", () => {
  const png = drawPicture(tone(3, [440]));
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(png.readUInt32BE(16), 1200);
  assert.ok(png.length < 5 * 1024 * 1024);
});

test("without its model, Resonant says where to put it", async () => {
  const before = process.env.RESONANT_SOUND_MODEL;
  process.env.RESONANT_SOUND_MODEL = path.join(tmp, "nowhere", "yamnet.h5");
  try {
    const ears = new BuiltInEars(path.join(tmp, "data"));
    const st = await ears.locate();
    assert.ok("reason" in st);
    assert.match(st.reason, /ffmpeg|RESONANT_SOUND_MODEL points at .*nowhere/);
  } finally {
    if (before === undefined) delete process.env.RESONANT_SOUND_MODEL;
    else process.env.RESONANT_SOUND_MODEL = before;
  }
});

const model = process.env.RESONANT_SOUND_MODEL;
test("Resonant's own ears hear a real file with the real model", { skip: !(model && fs.existsSync(model)) && "RESONANT_SOUND_MODEL isn't set" }, async () => {
  const dir = fs.mkdtempSync(path.join(tmp, "ears-"));
  const ears = new BuiltInEars(dir);
  const file = path.join(dir, "tone.wav");
  fs.writeFileSync(file, wav(tone(3, [440])));
  const { raw, picture } = await ears.listen(file, 60, { picture: true });
  const r = raw as { duration: number; top: { label: string }[]; summary: string };
  assert.equal(r.duration, 3);
  assert.ok(r.top.some((t) => t.label === "Sine wave"), JSON.stringify(r.top));
  assert.equal(picture, null, "a sine wave isn't music, so no picture");

  // Through Hearing, as chat and Home use it.
  const hearing = new Hearing(builtInEars(dir));
  assert.equal((await hearing.status()).available, true);
  const heard = await hearing.hear(file, true);
  assert.ok(isHeard(heard), JSON.stringify(heard));
  assert.match(heard.summary, /^0:03 of audio/);
  ears.stop();
});

// Speech to text (server/listen/speech.ts). Whisper itself only runs when RESONANT_SPEECH_MODEL
// names a folder holding it (CI fetches the tiny one), with a recording of someone talking.
const { BuiltInSpeech, findWhisper, WHISPER_MODELS } = await import("../server/listen/speech.ts");
const { unpackInWorker, TarReader } = await import("../server/listen/unpack.ts");
const http = await import("node:http");
const { execFileSync } = await import("node:child_process");

/** A tiny tar.bz2, made with the system's tar, for the unpacking tests. */
function tarBz2(dir: string, files: Record<string, string | Buffer>): string {
  const src = path.join(dir, "src");
  for (const [name, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(src, name)), { recursive: true });
    fs.writeFileSync(path.join(src, name), body);
  }
  // Relative paths, run from the folder: GNU tar (Git's, on Windows) reads "C:" as a remote host.
  execFileSync("tar", ["-cjf", "pack.tar.bz2", "-C", "src", ...Object.keys(files)], { cwd: dir });
  return path.join(dir, "pack.tar.bz2");
}
let hasTar = true;
try {
  execFileSync("tar", ["--version"], { stdio: "ignore" });
  execFileSync("bzip2", ["--help"], { stdio: "ignore" });
} catch {
  hasTar = false;
}

test("the speech model's archive is unpacked in plain JavaScript, only the files asked for", { skip: !hasTar && "no tar or bzip2 to make a test archive" }, async () => {
  const dir = fs.mkdtempSync(path.join(tmp, "unpack-"));
  const big = Buffer.alloc(70_000, 7);
  const archive = tarBz2(dir, { "m/a-encoder.onnx": big, "m/a-tokens.txt": "hello\n", "m/skip.onnx": "not this", "m/test_wavs/0.wav": "nor this" });
  const out = path.join(dir, "out");
  await unpackInWorker(archive, { "m/a-encoder.onnx": path.join(out, "enc.onnx"), "m/a-tokens.txt": path.join(out, "tokens.txt") });
  assert.deepEqual(fs.readdirSync(out).sort(), ["enc.onnx", "tokens.txt"]);
  assert.ok(fs.readFileSync(path.join(out, "enc.onnx")).equals(big));
  assert.equal(fs.readFileSync(path.join(out, "tokens.txt"), "utf8"), "hello\n");
  await assert.rejects(unpackInWorker(archive, { "m/missing.onnx": path.join(out, "x") }), /the archive has no m\/missing\.onnx/);
});

test("a tar stream is read right however it's cut up", () => {
  const dir = fs.mkdtempSync(path.join(tmp, "tar-"));
  const header = (name: string, size: number) => {
    const h = Buffer.alloc(512);
    h.write(name, 0);
    h.write(size.toString(8).padStart(11, "0"), 124);
    h.write("0", 156);
    h.write("ustar", 257);
    return h;
  };
  const body = Buffer.from("x".repeat(600));
  const tarball = Buffer.concat([header("a.txt", 600), body, Buffer.alloc(424), header("b.txt", 3), Buffer.from("abc"), Buffer.alloc(509), Buffer.alloc(1024)]);
  for (const step of [1, 7, 512, 513, tarball.length]) {
    const out = path.join(dir, `b-${step}.txt`);
    const r = new TarReader(new Map([["b.txt", out]]));
    for (let i = 0; i < tarball.length; i += step) r.write(tarball.subarray(i, i + step));
    r.close();
    assert.equal(fs.readFileSync(out, "utf8"), "abc", `in pieces of ${step}`);
  }
});

test("the speech model is downloaded once, checked, and unpacked into the data folder", { skip: !hasTar && "no tar or bzip2 to make a test archive" }, async () => {
  const dir = fs.mkdtempSync(path.join(tmp, "speech-dl-"));
  const archive = tarBz2(dir, {
    "sherpa-onnx-whisper-tiny/tiny-encoder.int8.onnx": "e",
    "sherpa-onnx-whisper-tiny/tiny-decoder.int8.onnx": "d",
    "sherpa-onnx-whisper-tiny/tiny-tokens.txt": "t",
  });
  const files: Record<string, Buffer> = { "/sherpa-onnx-whisper-tiny.tar.bz2": fs.readFileSync(archive), "/silero_vad.onnx": Buffer.from("vad") };
  const crypto = await import("node:crypto");
  const sum = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");
  const served: string[] = [];
  const server = http.createServer((req, res) => {
    served.push(req.url!);
    const body = files[req.url!];
    if (!body) return void res.writeHead(404).end();
    res.writeHead(200).end(body);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const before = { model: process.env.RESONANT_SPEECH_MODEL, tiny: WHISPER_MODELS.tiny!.sha256 };
  process.env.RESONANT_SPEECH_MODEL = "tiny";
  const fakeSherpa = { OfflineRecognizer: { createAsync: async () => ({}) }, Vad: class {} } as never;
  try {
    // A download that doesn't match its checksum is thrown away.
    const wrong = new BuiltInSpeech(path.join(dir, "data-wrong"), { baseUrl, sherpa: fakeSherpa });
    const bad = await wrong.locate();
    assert.ok("reason" in bad && /didn't match its checksum/.test(bad.reason) && /RESONANT_SPEECH_MODEL/.test(bad.reason), JSON.stringify(bad));
    assert.deepEqual(fs.readdirSync(path.join(dir, "data-wrong", "hearing")), []);

    WHISPER_MODELS.tiny!.sha256 = sum(files["/sherpa-onnx-whisper-tiny.tar.bz2"]!);
    // The voice-activity model is checked too, and this stand-in isn't the real one, so it's refused (but Whisper stays).
    const speech = new BuiltInSpeech(path.join(dir, "data"), { baseUrl, sherpa: fakeSherpa });
    const st = await speech.locate();
    assert.ok("reason" in st && /voice-activity model .*checksum/.test(st.reason), JSON.stringify(st));
    const home = path.join(dir, "data", "hearing");
    assert.deepEqual(fs.readdirSync(path.join(home, "whisper-tiny")).sort(), ["tiny-decoder.int8.onnx", "tiny-encoder.int8.onnx", "tiny-tokens.txt"]);
    assert.ok(!fs.existsSync(path.join(home, "whisper-tiny.tar.bz2")), "the archive is removed once unpacked");

    // With the VAD in place, it's ready, and nothing is downloaded again.
    fs.writeFileSync(path.join(home, "silero_vad.onnx"), "vad");
    served.length = 0;
    const again = await new BuiltInSpeech(path.join(dir, "data"), { baseUrl, sherpa: fakeSherpa }).locate();
    assert.deepEqual(again, { command: "Whisper tiny on this machine" });
    assert.deepEqual(served, []);

    process.env.RESONANT_SPEECH_MODEL = "off";
    assert.match(((await speech.locate()) as { reason: string }).reason, /turned off/);
    assert.match(((await new BuiltInSpeech(dir, { sherpa: null }).locate()) as { reason: string }).reason, /off/);
    process.env.RESONANT_SPEECH_MODEL = "tiny";
    assert.match(((await new BuiltInSpeech(dir, { sherpa: null }).locate()) as { reason: string }).reason, /sherpa-onnx\) isn't installed/);
  } finally {
    server.close();
    WHISPER_MODELS.tiny!.sha256 = before.tiny;
    if (before.model === undefined) delete process.env.RESONANT_SPEECH_MODEL;
    else process.env.RESONANT_SPEECH_MODEL = before.model;
  }
});

test("a Whisper folder is found by its files, int8 first", () => {
  const dir = fs.mkdtempSync(path.join(tmp, "whisper-"));
  for (const f of ["small-encoder.onnx", "small-encoder.int8.onnx", "small-decoder.int8.onnx", "small-tokens.txt"]) fs.writeFileSync(path.join(dir, f), "");
  const w = findWhisper(dir);
  assert.equal(w.name, "Whisper small");
  assert.equal(path.basename(w.encoder), "small-encoder.int8.onnx");
  assert.throws(() => findWhisper(path.join(dir, "nope")), /needs a Whisper encoder, decoder and tokens/);
});

const speechModel = process.env.RESONANT_SPEECH_MODEL;
const speechSample = process.env.RESONANT_SPEECH_SAMPLE;
test(
  "Whisper writes down a real recording of someone talking",
  { skip: !(speechModel && fs.existsSync(speechModel) && speechSample && fs.existsSync(speechSample)) && "RESONANT_SPEECH_MODEL (a folder) and RESONANT_SPEECH_SAMPLE aren't set" },
  async () => {
    const speech = new BuiltInSpeech(fs.mkdtempSync(path.join(tmp, "speech-")));
    const st = await speech.locate();
    assert.ok("command" in st, JSON.stringify(st));
    const w = await speech.transcribe(speechSample!, 60);
    // sherpa-onnx's sample: "After early nightfall, the yellow lamps would light up here and there..."
    assert.match(w.text.toLowerCase(), /yellow lamps would light up/);
    assert.equal(w.language, "en");
    assert.ok(w.segments.length >= 1 && w.segments[0]!.at < 1);
  },
);
