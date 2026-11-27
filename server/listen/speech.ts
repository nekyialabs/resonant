import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { decodeAudio } from "./engine.js";
import { SAMPLE_RATE } from "./dsp.js";
import { unpackInWorker } from "./unpack.js";

// Clod's speech to text: OpenAI's Whisper (MIT), run on this machine with sherpa-onnx
// (Apache 2.0, prebuilt for Windows, macOS and Linux, so nothing to compile). A voice-activity
// model (Silero VAD, MIT) finds the stretches where someone talks, and Whisper writes each one
// down. The model comes from sherpa-onnx's GitHub releases the first time, is checked against
// its SHA-256, and is kept in Clod's data folder (data/hearing), like the sound model.
//
// CLOD_SPEECH_MODEL picks the model: tiny, base (the default), small, or a folder holding a
// sherpa-onnx Whisper export (*-encoder*.onnx, *-decoder*.onnx, *-tokens.txt). "off" turns
// words off. CLOD_SPEECH_LANGUAGE fixes the language (en, de, ...); otherwise Whisper guesses.

export interface WordSegment {
  /** Seconds into the file where it starts and ends. */
  at: number;
  end: number;
  text: string;
}

export interface Words {
  /** Everything said, in one go. */
  text: string;
  segments: WordSegment[];
  /** What Whisper thinks the language is ("en"), when it says. */
  language: string | null;
  /** What wrote it down, as text ("Whisper base"). */
  model: string;
}

/** What turns speech into words. Swappable in tests. */
export interface Speech {
  /** What it runs on, or why it can't. May download the model the first time. */
  locate(): Promise<{ command: string } | { reason: string }>;
  transcribe(file: string, maxSeconds: number): Promise<Words>;
}

const RELEASES = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models";

/** The Whisper sizes Clod knows, as sherpa-onnx packs them (int8, multilingual). */
export const WHISPER_MODELS: Record<string, { sha256: string; mb: number }> = {
  tiny: { sha256: "c46116994e539aa165266d96b325252728429c12535eb9d8b6a2b10f129e66b1", mb: 116 },
  base: { sha256: "911b2083efd7c0dca2ac3b358b75222660dc09fb716d64fbfc417ba6c99ff3de", mb: 208 },
  small: { sha256: "486a46afbb7ba798507190ffe02fea2dd726049af212e774537efac6afb210a6", mb: 639 },
};
export const DEFAULT_WHISPER = "base";
const VAD = { file: "silero_vad.onnx", sha256: "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6" };

const DOWNLOAD_TIMEOUT_MS = 30 * 60 * 1000;
/** The recognizer (a few hundred MB in memory) is let go after this long with nothing to hear. */
const IDLE_MS = 3 * 60 * 1000;
/** Whisper hears 30 seconds at a time; the VAD cuts longer talk into pieces shorter than that. */
const MAX_PIECE_SECONDS = 20;
const VAD_WINDOW = 512;

interface ModelFiles {
  name: string;
  encoder: string;
  decoder: string;
  tokens: string;
  vad: string;
}

// The little of sherpa-onnx-node that Clod uses.
interface SherpaResult {
  text: string;
  lang?: string;
}
interface SherpaStream {
  acceptWaveform(w: { samples: Float32Array; sampleRate: number }): void;
}
interface SherpaRecognizer {
  createStream(): SherpaStream;
  decodeAsync(s: SherpaStream): Promise<unknown>;
  getResult(s: SherpaStream): SherpaResult;
}
interface SherpaVad {
  acceptWaveform(samples: Float32Array): void;
  isEmpty(): boolean;
  front(enableExternalBuffer?: boolean): { start: number; samples: Float32Array };
  pop(): void;
  flush(): void;
}
interface Sherpa {
  OfflineRecognizer: { createAsync(config: unknown): Promise<SherpaRecognizer> };
  Vad: new (config: unknown, bufferSeconds: number) => SherpaVad;
}

/** sherpa-onnx, if npm install brought it for this machine (it's an optional dependency). */
function loadSherpa(): Sherpa | null {
  try {
    return createRequire(import.meta.url)("sherpa-onnx-node") as Sherpa;
  } catch {
    return null;
  }
}

const sha256 = (file: string) =>
  new Promise<string>((resolve, reject) => {
    const h = crypto.createHash("sha256");
    fs.createReadStream(file).on("error", reject).on("data", (b) => h.update(b)).on("end", () => resolve(h.digest("hex")));
  });

/** Download url to `to`, checking its SHA-256 on the way. Nothing is left behind if it fails. */
async function download(url: string, to: string, sha: string): Promise<void> {
  const part = `${to}.part`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const hash = crypto.createHash("sha256");
    const tap = new Transform({
      transform(chunk: Buffer, _enc, done) {
        hash.update(chunk);
        done(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), tap, fs.createWriteStream(part));
    if (hash.digest("hex") !== sha) throw new Error("the download didn't match its checksum");
    fs.renameSync(part, to);
  } catch (e) {
    fs.rmSync(part, { force: true });
    throw e;
  }
}

/** Whisper sometimes writes these over music or noise; they aren't words anyone said. */
const NOT_WORDS = /^[\s\p{P}♪♫]*$|^\s*[[(][^\])]*[\])]\s*$/u;

const piece = (start: number, samples: Float32Array) => ({ start, samples: Float32Array.from(samples) });

export class BuiltInSpeech implements Speech {
  private model: Promise<ModelFiles> | null = null;
  private recognizer: Promise<SherpaRecognizer> | null = null;
  private idle: NodeJS.Timeout | null = null;
  private readonly sherpa: Sherpa | null;

  constructor(
    private readonly dataDir: string,
    private readonly opts: { baseUrl?: string; decode?: (file: string, maxSeconds: number) => Promise<Float32Array>; sherpa?: Sherpa | null } = {},
  ) {
    this.sherpa = opts.sherpa === undefined ? loadSherpa() : opts.sherpa;
  }

  /** Which model: a Whisper size, a folder, or off. */
  choice(): { off: true } | { size: string } | { folder: string } {
    const v = process.env.CLOD_SPEECH_MODEL?.trim() || DEFAULT_WHISPER;
    if (/^(off|none|no|false|0)$/i.test(v)) return { off: true };
    if (WHISPER_MODELS[v.toLowerCase()]) return { size: v.toLowerCase() };
    return { folder: path.resolve(v) };
  }

  private get home() {
    return path.join(this.dataDir, "hearing");
  }

  /** The model's files, downloading them the first time. */
  ensureModel(): Promise<ModelFiles> {
    this.model ??= (async () => {
      const c = this.choice();
      if ("off" in c) throw new Error("words are turned off (CLOD_SPEECH_MODEL=off).");
      const base = this.opts.baseUrl ?? RELEASES;
      fs.mkdirSync(this.home, { recursive: true });
      let files: Omit<ModelFiles, "vad">;
      if ("folder" in c) {
        files = findWhisper(c.folder);
      } else {
        const name = c.size;
        const dir = path.join(this.home, `whisper-${name}`);
        const want = { encoder: `${name}-encoder.int8.onnx`, decoder: `${name}-decoder.int8.onnx`, tokens: `${name}-tokens.txt` };
        files = { name: `Whisper ${name}`, encoder: path.join(dir, want.encoder), decoder: path.join(dir, want.decoder), tokens: path.join(dir, want.tokens) };
        if (![files.encoder, files.decoder, files.tokens].every((f) => fs.existsSync(f))) {
          const { sha256: sum, mb } = WHISPER_MODELS[name]!;
          const archive = path.join(this.home, `whisper-${name}.tar.bz2`);
          const url = `${base}/sherpa-onnx-whisper-${name}.tar.bz2`;
          try {
            if (!fs.existsSync(archive) || (await sha256(archive)) !== sum) await download(url, archive, sum);
            const tmp = `${dir}.unpacking`;
            fs.rmSync(tmp, { recursive: true, force: true });
            const inside = `sherpa-onnx-whisper-${name}`;
            await unpackInWorker(archive, Object.fromEntries(Object.values(want).map((f) => [`${inside}/${f}`, path.join(tmp, f)])));
            fs.rmSync(dir, { recursive: true, force: true });
            fs.renameSync(tmp, dir);
            fs.rmSync(archive, { force: true });
          } catch (e) {
            throw new Error(
              `Clod couldn't get its speech model (${(e as Error).message}). It downloads ${url} (about ${mb} MB) the first time; to place it by hand, unpack that file and set CLOD_SPEECH_MODEL to the folder.`,
            );
          }
        }
      }
      let vad = path.join("folder" in c ? c.folder : this.home, VAD.file);
      if (!fs.existsSync(vad)) {
        vad = path.join(this.home, VAD.file);
        if (!fs.existsSync(vad)) {
          try {
            await download(`${base}/${VAD.file}`, vad, VAD.sha256);
          } catch (e) {
            throw new Error(`Clod couldn't get its voice-activity model (${(e as Error).message}). Save ${base}/${VAD.file} as ${vad}.`);
          }
        }
      }
      return { ...files, vad };
    })();
    this.model.catch(() => setTimeout(() => (this.model = null), 60_000).unref?.());
    return this.model;
  }

  async locate(): Promise<{ command: string } | { reason: string }> {
    if ("off" in this.choice()) return { reason: "words are turned off (CLOD_SPEECH_MODEL=off)." };
    if (!this.sherpa) return { reason: "Clod's speech package (sherpa-onnx) isn't installed for this machine. Run npm install again." };
    try {
      const m = await this.ensureModel();
      return { command: `${m.name} on this machine` };
    } catch (e) {
      return { reason: (e as Error).message };
    }
  }

  private load(m: ModelFiles): Promise<SherpaRecognizer> {
    if (this.recognizer) return this.recognizer;
    const threads = Math.max(1, Math.min(4, (os.availableParallelism?.() ?? os.cpus().length) - 1));
    const language = process.env.CLOD_SPEECH_LANGUAGE?.trim().toLowerCase() || "";
    const r = this.sherpa!.OfflineRecognizer.createAsync({
      featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
      modelConfig: {
        whisper: { encoder: m.encoder, decoder: m.decoder, language, task: "transcribe", tailPaddings: -1 },
        tokens: m.tokens,
        numThreads: threads,
        provider: "cpu",
        debug: 0,
      },
    });
    this.recognizer = r;
    r.catch(() => this.recognizer === r && (this.recognizer = null));
    return r;
  }

  /** Let the recognizer go after a while with nothing to do, to give the memory back. */
  private rest() {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => (this.recognizer = null), IDLE_MS);
    this.idle.unref?.();
  }

  /** The stretches of the wave where someone talks, each short enough for Whisper. */
  async pieces(wave: Float32Array, vadModel: string): Promise<{ start: number; samples: Float32Array }[]> {
    const vad = new this.sherpa!.Vad(
      {
        sileroVad: { model: vadModel, threshold: 0.5, minSpeechDuration: 0.25, minSilenceDuration: 0.5, maxSpeechDuration: MAX_PIECE_SECONDS, windowSize: VAD_WINDOW },
        sampleRate: SAMPLE_RATE,
        numThreads: 1,
        debug: 0,
      },
      MAX_PIECE_SECONDS * 3,
    );
    const out: { start: number; samples: Float32Array }[] = [];
    const drain = () => {
      while (!vad.isEmpty()) {
        const s = vad.front(false);
        out.push(piece(s.start, s.samples));
        vad.pop();
      }
    };
    for (let i = 0, n = 0; i < wave.length; i += VAD_WINDOW, n++) {
      vad.acceptWaveform(wave.subarray(i, i + VAD_WINDOW));
      drain();
      // Let the server answer between every ten seconds or so of audio.
      if (n % 300 === 299) await new Promise((r) => setImmediate(r));
    }
    vad.flush();
    drain();
    return out;
  }

  async transcribe(file: string, maxSeconds: number): Promise<Words> {
    if (!this.sherpa) throw new Error("Clod's speech package (sherpa-onnx) isn't installed for this machine.");
    const m = await this.ensureModel();
    const wave = await (this.opts.decode ?? decodeAudio)(file, maxSeconds);
    if (this.idle) clearTimeout(this.idle);
    try {
      const rec = await this.load(m);
      const segments: WordSegment[] = [];
      const langs = new Map<string, number>();
      for (const p of await this.pieces(wave, m.vad)) {
        const s = rec.createStream();
        s.acceptWaveform({ samples: p.samples, sampleRate: SAMPLE_RATE });
        await rec.decodeAsync(s);
        const r = rec.getResult(s);
        const text = (r.text ?? "").trim();
        if (!text || NOT_WORDS.test(text)) continue;
        const at = Math.round((p.start / SAMPLE_RATE) * 10) / 10;
        segments.push({ at, end: Math.round((at + p.samples.length / SAMPLE_RATE) * 10) / 10, text });
        if (r.lang) langs.set(r.lang, (langs.get(r.lang) ?? 0) + p.samples.length);
      }
      const language = [...langs].sort((a, b) => b[1] - a[1])[0]?.[0] ?? (process.env.CLOD_SPEECH_LANGUAGE?.trim().toLowerCase() || null);
      return { text: segments.map((s) => s.text).join(" "), segments, language, model: m.name };
    } finally {
      this.rest();
    }
  }
}

/** A sherpa-onnx Whisper export in a folder: the encoder, decoder and tokens (int8 if there). */
export function findWhisper(folder: string): Omit<ModelFiles, "vad"> {
  const names = fs.existsSync(folder) ? fs.readdirSync(folder) : [];
  const pick = (re: RegExp) => names.filter((n) => re.test(n)).sort((a, b) => Number(b.includes("int8")) - Number(a.includes("int8")))[0];
  const encoder = pick(/encoder.*\.onnx$/);
  const decoder = pick(/decoder.*\.onnx$/);
  const tokens = pick(/tokens\.txt$/);
  if (!encoder || !decoder || !tokens) {
    throw new Error(`CLOD_SPEECH_MODEL points at ${folder}, which needs a Whisper encoder, decoder and tokens file (from sherpa-onnx), or set it to tiny, base or small.`);
  }
  const size = encoder.match(/^([a-z0-9.\-]+?)-encoder/i)?.[1];
  return { name: `Whisper ${size ?? path.basename(folder)}`, encoder: path.join(folder, encoder), decoder: path.join(folder, decoder), tokens: path.join(folder, tokens) };
}
