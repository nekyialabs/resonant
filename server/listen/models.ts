import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SAMPLE_RATE } from "./dsp.js";
import { LABELS } from "./labels.js";
import type { VoicesFiles, VoicesRunner } from "./voices.js";

// The speech and sound models at work: the recognizer (Parakeet or Whisper), the voice-activity
// model that cuts talk into pieces for it, and the CED sound model. sherpa-onnx keeps each one
// in native memory (Parakeet holds about 2 GB while loaded), and nothing in its Node binding
// gives that back: letting go of the JavaScript object frees it only if V8 happens to collect
// it, and glibc may keep the pages even then. So the server runs these in a child process that
// exits when idle (process.ts, child.ts). This file is what that process does; tests with a
// stand-in sherpa-onnx run it in the server's own process.

export interface RecognizerFiles {
  kind: "whisper" | "nemo";
  encoder: string;
  decoder: string;
  joiner?: string;
  tokens: string;
  vad: string;
  /** RESONANT_SPEECH_LANGUAGE ("en"), or "" to let Whisper tell. */
  language: string;
}

export interface Written {
  segments: { at: number; end: number; text: string }[];
  /** The language heard most, as the model says it ("en"), when it says. */
  language: string | null;
  /** Where talk was found (seconds), for the voice measures. */
  spans: { start: number; end: number }[];
  /** What wrote it down, when a voice server did (its model's name). */
  model?: string;
  /** Where it was heard, when a voice server is connected (remote.ts). */
  heardOn?: HeardOn;
  /** How the voice sounded, from the voice server's tone model. */
  tone?: Tone | null;
  /** Why there's no tone, when a voice server is connected but gave none. */
  toneMissing?: string | null;
}

/** Where a recording was heard, when a voice server is connected: on it, or here, and why. */
export interface HeardOn {
  /** "studio-pc's graphics card", or null when this machine heard it. */
  server: string | null;
  /** Why this machine heard it instead ("the voice server didn't answer"). */
  why?: string;
}

/** How a voice sounded, in a few plain sentences, and what said so. */
export interface Tone {
  text: string;
  model: string;
  /** Where it was heard, when not where the words were ("OpenRouter, in the cloud"). */
  on?: string | null;
}

/** What runs the models: here (ModelRunner) or in the hearing process (HearingProcess). */
export interface Runner {
  transcribe(files: RecognizerFiles, wave: Float32Array): Promise<Written>;
  /** CED's scores for each window (two seconds, a second apart), as rows of Resonant's 521 labels. */
  tag(dir: string, wave: Float32Array): Promise<Float32Array[]>;
  /** Let the models go. */
  rest(): void;
}

// The little of sherpa-onnx-node that Resonant uses.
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
interface SherpaTagger {
  createStream(): { acceptWaveform(w: { samples: Float32Array; sampleRate: number }): void };
  compute(stream: unknown, topK?: number): { name: string; index: number; prob: number }[];
}
export interface Sherpa {
  OfflineRecognizer: { createAsync(config: unknown): Promise<SherpaRecognizer> };
  Vad: new (config: unknown, bufferSeconds: number) => SherpaVad;
  AudioTagging?: new (config: unknown) => SherpaTagger;
  OfflineSpeakerDiarization?: new (config: unknown) => { process(samples: Float32Array): { start: number; end: number; speaker: number }[] };
}

/** Whisper hears 30 seconds at a time; the VAD cuts longer talk into pieces shorter than that. */
const MAX_PIECE_SECONDS = 20;
const VAD_WINDOW = 512;
export const TAG_WINDOW_SECONDS = 2;
export const TAG_HOP_SECONDS = 1;
/** The loudness the sound model hears a recording at (its loud parts), whatever the microphone gave. */
const TARGET_DB = -20;
const MAX_GAIN_DB = 30;

/** Whisper sometimes writes these over music or noise; they aren't words anyone said. */
const NOT_WORDS = /^[\s\p{P}♪♫]*$|^\s*[[(][^\])]*[\])]\s*$/u;

const piece = (start: number, samples: Float32Array) => ({ start, samples: Float32Array.from(samples) });

/**
 * The wave made as loud as the clips the sound model learnt from. A phone's microphone without
 * the browser's automatic gain records far quieter (a phone's voice note can come in at about
 * -42 dBFS), and quiet sounds score lower: a giggle under the talk goes unnamed. The loud parts
 * (95th percentile of 50 ms stretches) go to TARGET_DB, with no peak pushed past full scale.
 */
export function evenOut(wave: Float32Array): Float32Array {
  const frame = SAMPLE_RATE / 20;
  const levels: number[] = [];
  let peak = 0;
  for (let i = 0; i + frame <= wave.length; i += frame) {
    let sum = 0;
    for (let j = i; j < i + frame; j++) {
      sum += wave[j]! * wave[j]!;
      peak = Math.max(peak, Math.abs(wave[j]!));
    }
    levels.push(sum / frame);
  }
  if (!levels.length || peak === 0) return wave;
  levels.sort((a, b) => a - b);
  const loud = 10 * Math.log10(Math.max(levels[Math.floor(levels.length * 0.95)]!, 1e-10));
  const gain = Math.min(10 ** (Math.min(MAX_GAIN_DB, TARGET_DB - loud) / 20), 0.99 / peak);
  return gain > 1.05 ? wave.map((v) => v * gain) : wave;
}

/** The model's rows, by index, as rows of Resonant's label list (or -1 where Resonant has none). */
export function labelMap(csv: string): Int32Array {
  const index = new Map(LABELS.map((l, i) => [l.name, i]));
  const rows = csv.trim().split(/\r?\n/).slice(1);
  const map = new Int32Array(rows.length).fill(-1);
  for (const row of rows) {
    const m = row.match(/^(\d+),[^,]*,"?(.*?)"?$/);
    if (m) map[Number(m[1])] = index.get(m[2]!) ?? -1;
  }
  return map;
}

/** Runs the models in this process, keeping each loaded until rest(). */
/** How far apart two stretches of talk must sound to be two people. Tried on 46 recordings: docs/hearing.md. */
const VOICES_APART = 0.6;

export class ModelRunner implements Runner, VoicesRunner {
  private recognizer: { name: string; r: Promise<SherpaRecognizer> } | null = null;
  private tagger: { dir: string; net: SherpaTagger; map: Int32Array } | null = null;

  constructor(private readonly sherpa: Sherpa) {}

  rest(): void {
    this.recognizer = null;
    this.tagger = null;
  }

  private load(m: RecognizerFiles): Promise<SherpaRecognizer> {
    if (this.recognizer?.name === m.encoder) return this.recognizer.r;
    const threads = Math.max(1, Math.min(4, (os.availableParallelism?.() ?? os.cpus().length) - 1));
    const model =
      m.kind === "nemo"
        ? { transducer: { encoder: m.encoder, decoder: m.decoder, joiner: m.joiner }, modelType: "nemo_transducer" }
        : { whisper: { encoder: m.encoder, decoder: m.decoder, language: m.language, task: "transcribe", tailPaddings: -1 } };
    const r = this.sherpa.OfflineRecognizer.createAsync({
      // sherpa-onnx takes a NeMo model's own feature size from the model itself.
      featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
      modelConfig: { ...model, tokens: m.tokens, numThreads: threads, provider: "cpu", debug: 0 },
    });
    const held = { name: m.encoder, r };
    this.recognizer = held;
    r.catch(() => this.recognizer === held && (this.recognizer = null));
    return r;
  }

  /** The stretches of the wave where someone talks, each short enough for the model. */
  async pieces(wave: Float32Array, vadModel: string): Promise<{ start: number; samples: Float32Array }[]> {
    const vad = new this.sherpa.Vad(
      {
        sileroVad: {
          model: vadModel,
          threshold: 0.5,
          minSpeechDuration: 0.25,
          minSilenceDuration: 0.5,
          maxSpeechDuration: MAX_PIECE_SECONDS,
          windowSize: VAD_WINDOW,
        },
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
      // Let other work in between every ten seconds or so of audio.
      if (n % 300 === 299) await new Promise((r) => setImmediate(r));
    }
    vad.flush();
    drain();
    return out;
  }

  async transcribe(m: RecognizerFiles, wave: Float32Array): Promise<Written> {
    const rec = await this.load(m);
    const segments: Written["segments"] = [];
    const langs = new Map<string, number>();
    const pieces = await this.pieces(wave, m.vad);
    for (const p of pieces) {
      const s = rec.createStream();
      s.acceptWaveform({ samples: p.samples, sampleRate: SAMPLE_RATE });
      await rec.decodeAsync(s);
      const r = rec.getResult(s);
      const text = (r.text ?? "").trim();
      if (!text || NOT_WORDS.test(text)) continue;
      const at = Math.round((p.start / SAMPLE_RATE) * 10) / 10;
      segments.push({ at, end: Math.round((at + p.samples.length / SAMPLE_RATE) * 10) / 10, text });
      const lang = r.lang?.replace(/[<|>]/g, "");
      if (lang) langs.set(lang, (langs.get(lang) ?? 0) + p.samples.length);
    }
    const language = [...langs].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    const spans = pieces.map((p) => ({ start: p.start / SAMPLE_RATE, end: (p.start + p.samples.length) / SAMPLE_RATE }));
    return { segments, language, spans };
  }

  async voices(m: VoicesFiles, wave: Float32Array): ReturnType<VoicesRunner["voices"]> {
    if (!this.sherpa.OfflineSpeakerDiarization) throw new Error("this sherpa-onnx can't tell voices apart");
    // Looked for first: with a file missing, sherpa-onnx might end the process.
    for (const f of [m.segmentation, m.embedding]) fs.accessSync(f);
    // Not held on to: it loads in a moment, and most recordings have one voice.
    const d = new this.sherpa.OfflineSpeakerDiarization({
      segmentation: { pyannote: { model: m.segmentation }, numThreads: 2, debug: 0 },
      embedding: { model: m.embedding, numThreads: 2, debug: 0 },
      clustering: { numClusters: -1, threshold: VOICES_APART },
      minDurationOn: 0.3,
      minDurationOff: 0.5,
    });
    return d.process(wave).map((t) => ({ start: t.start, end: t.end, speaker: t.speaker }));
  }

  private loadTagger(dir: string) {
    if (this.tagger?.dir === dir) return this.tagger;
    if (!this.sherpa.AudioTagging) throw new Error("this sherpa-onnx can't name sounds");
    const onnx = fs.existsSync(path.join(dir, "model.int8.onnx")) ? "model.int8.onnx" : "model.onnx";
    const labels = path.join(dir, "class_labels_indices.csv");
    // Read first: a missing file is a plain error here, where sherpa-onnx might end the process.
    const map = labelMap(fs.readFileSync(labels, "utf8"));
    const net = new this.sherpa.AudioTagging({ model: { ced: path.join(dir, onnx), numThreads: 2, debug: 0 }, labels, topK: 5 });
    this.tagger = { dir, net, map };
    return this.tagger;
  }

  async tag(dir: string, input: Float32Array): Promise<Float32Array[]> {
    if (input.length < SAMPLE_RATE / 10) return [];
    const { net, map } = this.loadTagger(dir);
    const wave = evenOut(input);
    const w = TAG_WINDOW_SECONDS * SAMPLE_RATE;
    const hop = TAG_HOP_SECONDS * SAMPLE_RATE;
    // Window n starts at n hops; the last ones may run short of a full window, never under half.
    const starts: number[] = [];
    for (let i = 0; i === 0 || i + w / 2 <= wave.length; i += hop) starts.push(i);
    const rows: Float32Array[] = [];
    for (const [n, i] of starts.entries()) {
      const s = net.createStream();
      s.acceptWaveform({ samples: wave.subarray(i, Math.min(wave.length, i + w)), sampleRate: SAMPLE_RATE });
      const row = new Float32Array(LABELS.length);
      for (const e of net.compute(s, -1)) {
        const at = map[e.index] ?? -1;
        if (at >= 0) row[at] = e.prob;
      }
      rows.push(row);
      // Let other work in between every twenty seconds or so of audio.
      if (n % 20 === 19) await new Promise((r) => setImmediate(r));
    }
    return rows;
  }
}
