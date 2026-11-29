import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { decodeAudio } from "./engine.js";
import { SAMPLE_RATE } from "./dsp.js";
import { download, ensurePacked, loadSherpa, RELEASES, unpacked } from "./fetch.js";
import { measureVoice, type VoiceMeasures } from "./voice.js";

// Resonant's speech to text, run on this machine with sherpa-onnx (Apache 2.0, prebuilt for Windows,
// macOS and Linux, so nothing to compile): NVIDIA's Parakeet for English, or OpenAI's Whisper. A
// voice-activity model (Silero VAD, MIT) finds the stretches where someone talks, and the model
// writes each one down; the same stretches give the plain measurements of the voice (voice.ts).
// A model comes from sherpa-onnx's GitHub releases the first time, is checked against its
// SHA-256, and is kept in Resonant's data folder (data/hearing), like the sound model.
//
// Each machine picks its model in Settings › General (stored as speechModel). Unpicked, it uses
// the recommended one, and while that downloads, the best one already here. RESONANT_SPEECH_MODEL
// wins over both: a model's name (tiny, base, small, small.en, turbo, parakeet), a folder holding
// a sherpa-onnx export (Whisper's encoder, decoder and tokens, or a transducer's with a joiner),
// or "off". RESONANT_SPEECH_LANGUAGE fixes the language (en, de, ...); otherwise Whisper guesses.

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
  /** What the model thinks the language is ("en"), when it says. */
  language: string | null;
  /** What wrote it down, as text ("Whisper base", "Parakeet TDT 0.6B"). */
  model: string;
  /** How the voice sounded, as plain measurements (pace, loudness, pauses, pitch). */
  voice?: VoiceMeasures | null;
  /** Why a smaller model wrote this one down instead of the one chosen. */
  fellBack?: string | null;
}

/** What turns speech into words. Swappable in tests. */
export interface Speech {
  /** What it runs on, or why it can't. May download the model the first time. */
  locate(): Promise<{ command: string } | { reason: string }>;
  transcribe(file: string, maxSeconds: number): Promise<Words>;
  /** Called when what it runs on changes (a better model finished downloading). */
  onChange?: (() => void) | null;
}

export interface SpeechModel {
  /** As Resonant names it to Claude and on Settings. */
  label: string;
  kind: "whisper" | "nemo";
  sha256: string;
  mb: number;
  /** Only hears English. */
  english?: boolean;
  /** The archive's name in sherpa-onnx's asr-models release, without .tar.bz2. */
  archive: string;
  /** Its folder in data/hearing. */
  dir: string;
  files: { encoder: string; decoder: string; joiner?: string; tokens: string };
}

const whisper = (id: string, sha256: string, mb: number, english = false): SpeechModel => ({
  label: `Whisper ${id}`,
  kind: "whisper",
  sha256,
  mb,
  english,
  archive: `sherpa-onnx-whisper-${id}`,
  dir: `whisper-${id}`,
  files: { encoder: `${id}-encoder.int8.onnx`, decoder: `${id}-decoder.int8.onnx`, tokens: `${id}-tokens.txt` },
});

/**
 * The speech models Resonant knows, as sherpa-onnx packs them (int8). Whisper (OpenAI, MIT) hears
 * many languages; Parakeet (NVIDIA, CC BY 4.0) only English, but it makes far fewer mistakes,
 * with accents too, and is about as quick as Whisper base.
 */
export const SPEECH_MODELS: Record<string, SpeechModel> = {
  tiny: whisper("tiny", "c46116994e539aa165266d96b325252728429c12535eb9d8b6a2b10f129e66b1", 116),
  base: whisper("base", "911b2083efd7c0dca2ac3b358b75222660dc09fb716d64fbfc417ba6c99ff3de", 208),
  small: whisper("small", "486a46afbb7ba798507190ffe02fea2dd726049af212e774537efac6afb210a6", 639),
  "small.en": whisper("small.en", "0cdba2b8aaab69e04847f3427cc9709574112e67913a1a84b7fec3a8729faa9a", 636, true),
  turbo: whisper("turbo", "b11acbbcd660b44a8e0df33724feb5aaa709cf65668f2823d59f656312544f22", 564),
  parakeet: {
    label: "Parakeet TDT 0.6B",
    kind: "nemo",
    sha256: "6fc4426b54aa549a0019b8a75b8dea59164e71790a37ac56a045ad57f915f714",
    mb: 482,
    english: true,
    archive: "sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8",
    dir: "parakeet-tdt-0.6b-v2",
    files: { encoder: "encoder.int8.onnx", decoder: "decoder.int8.onnx", joiner: "joiner.int8.onnx", tokens: "tokens.txt" },
  },
};
/** The same list, by its older name. */
export const WHISPER_MODELS = SPEECH_MODELS;
/** Best first: what "best available" falls back to while the recommended one downloads. */
const BEST_FIRST = ["parakeet", "turbo", "small.en", "small", "base", "tiny"];
/** What a machine uses unless it picks: Parakeet for English, Whisper turbo for other languages. */
export const recommendedSpeech = (language = speechLanguage()): string => (!language || language === "en" ? "parakeet" : "turbo");
/** The model a machine without one fetches when nothing better is on hand (the old default). */
export const DEFAULT_WHISPER = "base";
const VAD = { file: "silero_vad.onnx", sha256: "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6" };

/** Whether a speech model is already unpacked in a data folder. */
export const speechModelInstalled = (dataDir: string, id: string): boolean => {
  const m = SPEECH_MODELS[id];
  return Boolean(m) && unpacked({ dir: path.join(dataDir, "hearing", m!.dir), files: Object.values(m!.files) });
};

/** The language set with RESONANT_SPEECH_LANGUAGE ("en"), or "" to let the model tell. */
const speechLanguage = () => process.env.RESONANT_SPEECH_LANGUAGE?.trim().toLowerCase() || "";

/** The recognizer (a few hundred MB in memory) is let go after this long with nothing to hear. */
const IDLE_MS = 3 * 60 * 1000;
/** Whisper hears 30 seconds at a time; the VAD cuts longer talk into pieces shorter than that. */
const MAX_PIECE_SECONDS = 20;
const VAD_WINDOW = 512;

interface ModelFiles {
  name: string;
  kind: "whisper" | "nemo";
  encoder: string;
  decoder: string;
  joiner?: string;
  tokens: string;
  vad: string;
  /** Why this one and not the one chosen. */
  fellBack?: string;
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
export interface Sherpa {
  OfflineRecognizer: { createAsync(config: unknown): Promise<SherpaRecognizer> };
  Vad: new (config: unknown, bufferSeconds: number) => SherpaVad;
}

/** Whisper sometimes writes these over music or noise; they aren't words anyone said. */
const NOT_WORDS = /^[\s\p{P}♪♫]*$|^\s*[[(][^\])]*[\])]\s*$/u;

const piece = (start: number, samples: Float32Array) => ({ start, samples: Float32Array.from(samples) });

export class BuiltInSpeech implements Speech {
  private readonly models = new Map<string, Promise<Omit<ModelFiles, "vad">>>();
  private vadFile: Promise<string> | null = null;
  private recognizer: { name: string; r: Promise<SherpaRecognizer> } | null = null;
  private idle: NodeJS.Timeout | null = null;
  private readonly sherpa: Sherpa | null;
  onChange: (() => void) | null = null;

  constructor(
    private readonly dataDir: string,
    private readonly opts: {
      /** Where sherpa-onnx's asr-models release lives (tests serve their own). */
      baseUrl?: string;
      decode?: (file: string, maxSeconds: number) => Promise<Float32Array>;
      sherpa?: Sherpa | null;
      /** The model this machine picked in Settings ("auto", or one of SPEECH_MODELS). */
      want?: () => string | null | undefined;
    } = {},
  ) {
    this.sherpa = opts.sherpa === undefined ? loadSherpa<Sherpa>() : opts.sherpa;
  }

  /**
   * Which model: RESONANT_SPEECH_MODEL first (a model, a folder, or off), then this machine's choice
   * in Settings, else "auto": the recommended one, or the best one already here while it downloads.
   */
  choice(): { off: true } | { size: string } | { folder: string } | { auto: true } {
    const env = process.env.RESONANT_SPEECH_MODEL?.trim();
    if (env) {
      if (/^(off|none|no|false|0)$/i.test(env)) return { off: true };
      if (/^auto$/i.test(env)) return { auto: true };
      if (SPEECH_MODELS[env.toLowerCase()]) return { size: env.toLowerCase() };
      return { folder: path.resolve(env) };
    }
    const want = this.opts.want?.()?.trim().toLowerCase();
    if (want && SPEECH_MODELS[want]) return { size: want };
    return { auto: true };
  }

  private get home() {
    return path.join(this.dataDir, "hearing");
  }

  private filesOf(id: string): Omit<ModelFiles, "vad"> {
    const m = SPEECH_MODELS[id]!;
    const dir = path.join(this.home, m.dir);
    const at = (f: string) => path.join(dir, f);
    return {
      name: m.label,
      kind: m.kind,
      encoder: at(m.files.encoder),
      decoder: at(m.files.decoder),
      ...(m.files.joiner ? { joiner: at(m.files.joiner) } : {}),
      tokens: at(m.files.tokens),
    };
  }

  /** Whether a model is already on this machine. */
  installed(id: string): boolean {
    return speechModelInstalled(this.dataDir, id);
  }

  /** The best model already here that hears this machine's language. */
  private bestInstalled(except?: string): string | null {
    const lang = speechLanguage();
    return BEST_FIRST.find((id) => id !== except && !(lang && lang !== "en" && SPEECH_MODELS[id]!.english) && this.installed(id)) ?? null;
  }

  /** A model's files, downloading it the first time. A failure is tried again after a minute. */
  private fetchModel(id: string): Promise<Omit<ModelFiles, "vad">> {
    let job = this.models.get(id);
    if (job) return job;
    const m = SPEECH_MODELS[id]!;
    const url = `${this.opts.baseUrl ?? `${RELEASES}/asr-models`}/${m.archive}.tar.bz2`;
    job = ensurePacked({ dir: path.join(this.home, m.dir), url, sha256: m.sha256, inside: m.archive, files: Object.values(m.files) }).then(
      () => this.filesOf(id),
      (e: Error) => {
        throw new Error(
          `Resonant couldn't get its speech model (${e.message}). It downloads ${url} (about ${m.mb} MB) the first time; to place it by hand, unpack that file and set RESONANT_SPEECH_MODEL to the folder.`,
        );
      },
    );
    this.models.set(id, job);
    job.catch(() => setTimeout(() => this.models.get(id) === job && this.models.delete(id), 60_000).unref?.());
    return job;
  }

  /** The voice-activity model, next to a folder's model or in data/hearing. */
  private ensureVad(folder?: string): Promise<string> {
    const beside = folder && path.join(folder, VAD.file);
    if (beside && fs.existsSync(beside)) return Promise.resolve(beside);
    this.vadFile ??= (async () => {
      const vad = path.join(this.home, VAD.file);
      if (fs.existsSync(vad)) return vad;
      const base = this.opts.baseUrl ?? `${RELEASES}/asr-models`;
      fs.mkdirSync(this.home, { recursive: true });
      try {
        await download(`${base}/${VAD.file}`, vad, VAD.sha256);
        return vad;
      } catch (e) {
        throw new Error(`Resonant couldn't get its voice-activity model (${(e as Error).message}). Save ${base}/${VAD.file} as ${vad}.`);
      }
    })();
    const job = this.vadFile;
    job.catch(() => setTimeout(() => this.vadFile === job && (this.vadFile = null), 60_000).unref?.());
    return job;
  }

  /** The model to hear with now, downloading it the first time. */
  async ensureModel(): Promise<ModelFiles> {
    const c = this.choice();
    if ("off" in c) throw new Error("words are turned off (RESONANT_SPEECH_MODEL=off).");
    let files: Omit<ModelFiles, "vad">;
    if ("folder" in c) files = findWhisper(c.folder);
    else if ("size" in c) {
      try {
        files = await this.fetchModel(c.size);
      } catch (e) {
        // The chosen one can't be had right now: keep hearing with the best one that's here.
        const alt = this.bestInstalled(c.size);
        if (!alt) throw e;
        files = {
          ...this.filesOf(alt),
          fellBack: `${SPEECH_MODELS[c.size]!.label} isn't ready (${(e as Error).message.replace(/^Resonant couldn't get its speech model \((.*?)\)\..*$/s, "$1")})`,
        };
      }
    } else {
      const rec = recommendedSpeech();
      const have = this.installed(rec) ? rec : this.bestInstalled();
      if (have && have !== rec) {
        // Use what's here, and fetch the better one for next time.
        if (!this.models.has(rec))
          void this.fetchModel(rec).then(
            () => this.onChange?.(),
            () => undefined,
          );
        files = this.filesOf(have);
      } else files = await this.fetchModel(rec);
    }
    const vad = await this.ensureVad("folder" in c ? c.folder : undefined);
    return { ...files, vad };
  }

  async locate(): Promise<{ command: string } | { reason: string }> {
    if ("off" in this.choice()) return { reason: "words are turned off (RESONANT_SPEECH_MODEL=off)." };
    if (!this.sherpa) return { reason: "Resonant's speech package (sherpa-onnx) isn't installed for this machine. Run npm install again." };
    try {
      const m = await this.ensureModel();
      const c = this.choice();
      const rec = recommendedSpeech();
      const coming = "auto" in c && !this.installed(rec) ? `; ${SPEECH_MODELS[rec]!.label} (${SPEECH_MODELS[rec]!.mb} MB) is downloading, to use next` : "";
      return { command: `${m.name} on this machine${m.fellBack ? ` (${m.fellBack})` : ""}${coming}` };
    } catch (e) {
      return { reason: (e as Error).message };
    }
  }

  private load(m: ModelFiles): Promise<SherpaRecognizer> {
    if (this.recognizer?.name === m.encoder) return this.recognizer.r;
    const threads = Math.max(1, Math.min(4, (os.availableParallelism?.() ?? os.cpus().length) - 1));
    const model =
      m.kind === "nemo"
        ? { transducer: { encoder: m.encoder, decoder: m.decoder, joiner: m.joiner }, modelType: "nemo_transducer" }
        : { whisper: { encoder: m.encoder, decoder: m.decoder, language: speechLanguage(), task: "transcribe", tailPaddings: -1 } };
    const r = this.sherpa!.OfflineRecognizer.createAsync({
      // sherpa-onnx takes a NeMo model's own feature size from the model itself.
      featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
      modelConfig: { ...model, tokens: m.tokens, numThreads: threads, provider: "cpu", debug: 0 },
    });
    const held = { name: m.encoder, r };
    this.recognizer = held;
    r.catch(() => this.recognizer === held && (this.recognizer = null));
    return r;
  }

  /** Let the recognizer go after a while with nothing to do, to give the memory back. */
  private rest() {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => (this.recognizer = null), IDLE_MS);
    this.idle.unref?.();
  }

  /** The stretches of the wave where someone talks, each short enough for the model. */
  async pieces(wave: Float32Array, vadModel: string): Promise<{ start: number; samples: Float32Array }[]> {
    const vad = new this.sherpa!.Vad(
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
      // Let the server answer between every ten seconds or so of audio.
      if (n % 300 === 299) await new Promise((r) => setImmediate(r));
    }
    vad.flush();
    drain();
    return out;
  }

  async transcribe(file: string, maxSeconds: number): Promise<Words> {
    if (!this.sherpa) throw new Error("Resonant's speech package (sherpa-onnx) isn't installed for this machine.");
    const m = await this.ensureModel();
    const wave = await (this.opts.decode ?? decodeAudio)(file, maxSeconds);
    if (this.idle) clearTimeout(this.idle);
    try {
      const rec = await this.load(m);
      const segments: WordSegment[] = [];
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
      const english = m.kind === "nemo" ? "en" : null;
      const language = [...langs].sort((a, b) => b[1] - a[1])[0]?.[0] ?? english ?? (speechLanguage() || null);
      const spans = pieces.map((p) => ({ start: p.start / SAMPLE_RATE, end: (p.start + p.samples.length) / SAMPLE_RATE }));
      const voice = segments.length ? measureVoice(wave, spans, segments) : null;
      return { text: segments.map((s) => s.text).join(" "), segments, language, model: m.name, voice, ...(m.fellBack ? { fellBack: m.fellBack } : {}) };
    } finally {
      this.rest();
    }
  }
}

/** A sherpa-onnx export in a folder: Whisper's encoder, decoder and tokens, or a transducer's with its joiner (int8 if there). */
export function findWhisper(folder: string): Omit<ModelFiles, "vad"> {
  const names = fs.existsSync(folder) ? fs.readdirSync(folder) : [];
  const pick = (re: RegExp) => names.filter((n) => re.test(n)).sort((a, b) => Number(b.includes("int8")) - Number(a.includes("int8")))[0];
  const encoder = pick(/encoder.*\.onnx$/);
  const decoder = pick(/decoder.*\.onnx$/);
  const joiner = pick(/joiner.*\.onnx$/);
  const tokens = pick(/tokens\.txt$/);
  if (!encoder || !decoder || !tokens) {
    throw new Error(
      `RESONANT_SPEECH_MODEL points at ${folder}, which needs a Whisper encoder, decoder and tokens file (from sherpa-onnx), or set it to one of ${Object.keys(SPEECH_MODELS).join(", ")}.`,
    );
  }
  const at = (f: string) => path.join(folder, f);
  if (joiner) return { name: path.basename(folder), kind: "nemo", encoder: at(encoder), decoder: at(decoder), joiner: at(joiner), tokens: at(tokens) };
  const size = encoder.match(/^([a-z0-9.-]+?)-encoder/i)?.[1];
  return { name: `Whisper ${size ?? path.basename(folder)}`, kind: "whisper", encoder: at(encoder), decoder: at(decoder), tokens: at(tokens) };
}
