import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import { SAMPLE_RATE } from "./listen/dsp.js";
import { toWav } from "./listen/remote.js";
import {
  LISTEN_PROMPT,
  LISTEN_SCHEMA,
  listenedFrom,
  pcmToMp3,
  pieces,
  wordsFrom,
  type CloudListened,
  type CloudSegment,
  type CloudWords,
} from "./cloud-audio.js";

export type { CloudListened, CloudSegment, CloudWords } from "./cloud-audio.js";

// Voice in the cloud: the person's own OpenRouter key does the voice jobs this machine (or a
// voice server) would otherwise do. Each job has its own switch, so it can be all cloud ("API
// only": nothing to download or run here) or a mix:
//
//   words      writing down what was said in a voice note (a speech-to-text model)
//   listening  how the voice sounded, what was around it, and the sounds heard (an audio model)
//   speaking   the agent's words read aloud (a text-to-speech model), when Speaking is "Cloud"
//
// Every request asks OpenRouter for providers that keep nothing (zero data retention), so a
// model with no such provider fails rather than going somewhere that keeps the audio. When a
// cloud job fails, this machine does it instead, unless "hear here too" is switched off.
//
// The key and the choices live in data/cloud-voice.json (only Resonant can read it); the key is
// never sent to the page. What was sent this month (seconds of audio, characters spoken, and the
// cost OpenRouter reports) is kept beside them, with an optional monthly cap.

export const OPENROUTER_URL = "https://openrouter.ai/api/v1";
/** Where it was heard, for the agent: "Heard on OpenRouter, in the cloud." */
export const CLOUD_PLACE = "OpenRouter, in the cloud";

export interface CloudModel {
  id: string;
  label: string;
  /** Speaking: the voice used when none is picked. */
  voice?: string;
  /** Speaking: gives raw 24 kHz samples only (no mp3), so Resonant makes the mp3 itself. */
  pcm?: boolean;
  /** Speaking: can copy a voice from a short sample. */
  clones?: boolean;
  /** Rough US dollars, for the month's estimate when OpenRouter doesn't say: per hour of audio, or per million characters. */
  perHour?: number;
  perMillionChars?: number;
}

/** Offered first in Settings; any other OpenRouter model id works too. Checked 22 December 2026. */
export const CLOUD_MODELS: { words: CloudModel[]; listening: CloudModel[]; speaking: CloudModel[] } = {
  words: [
    { id: "cohere/transcribe-2", label: "Cohere Transcribe 2", perHour: 0.09 },
    { id: "elevenlabs/scribe-v2", label: "ElevenLabs Scribe v2", perHour: 0.22 },
    { id: "cohere/transcribe-2-nano", label: "Cohere Transcribe 2 Nano", perHour: 0.03 },
    { id: "deepgram/nova-3", label: "Deepgram Nova-3", perHour: 0.26 },
  ],
  listening: [
    { id: "google/gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite", perHour: 0.04 },
    { id: "google/gemini-3.1-flash-lite", label: "Gemini 3.1 Flash-Lite", perHour: 0.06 },
    { id: "google/gemini-3.8-flash", label: "Gemini 3.8 Flash", perHour: 0.1 },
  ],
  speaking: [
    { id: "mistralai/voxtral-mini-tts-3-0", label: "Voxtral TTS 3", voice: "en_paul_neutral", clones: true, perMillionChars: 13 },
    { id: "google/gemini-3.8-flash-tts", label: "Gemini 3.8 Flash TTS", voice: "Kore", pcm: true, perMillionChars: 18 },
    { id: "hexgrad/kokoro-82m", label: "Kokoro", voice: "af_heart", perMillionChars: 1 },
  ],
};

type Job = "words" | "listening" | "speaking";

export interface CloudUsage {
  /** "2026-12": the month these count. */
  month: string;
  words: { seconds: number; cost: number };
  listening: { seconds: number; cost: number };
  speaking: { characters: number; cost: number };
}

export interface CloudSettings {
  key: string;
  words: { on: boolean; model: string };
  /** At most maxSeconds of each recording is sent to listen to (the words are written down in full). */
  listening: { on: boolean; model: string; maxSeconds: number };
  /** sample: a short recording of the voice to copy, kept in data/cloud-voice/, for models that clone. */
  speaking: { model: string; voice: string; instructions: string; sample: { file: string; transcript: string } | null };
  /** When a cloud job fails, this machine does it (it may need to download its models first). */
  hereToo: boolean;
  /** Stop using the cloud this month once its cost reaches this many US dollars. Null: no cap. */
  capUsd: number | null;
  /** Speaking's choice before "API only" was switched on, to go back to. */
  speakingBefore: string | null;
  usage: CloudUsage;
}

/** What the page sees (never the key). */
export interface CloudVoiceInfo {
  hasKey: boolean;
  words: CloudSettings["words"];
  listening: CloudSettings["listening"];
  speaking: Omit<CloudSettings["speaking"], "sample"> & { sample: { transcript: string; bytes: number } | null };
  hereToo: boolean;
  capUsd: number | null;
  capReached: boolean;
  usage: CloudUsage;
  /** This month's cost so far: what OpenRouter reported, plus an estimate where it didn't. */
  spentUsd: number;
  models: typeof CLOUD_MODELS;
}

const thisMonth = () => new Date().toISOString().slice(0, 7);
const freshUsage = (): CloudUsage => ({
  month: thisMonth(),
  words: { seconds: 0, cost: 0 },
  listening: { seconds: 0, cost: 0 },
  speaking: { characters: 0, cost: 0 },
});
const MODEL_ID = /^[a-z0-9][a-z0-9._-]*\/[A-Za-z0-9._:-]{1,120}$/;
const VOICE_ID = /^[A-Za-z0-9 _.:-]{1,80}$/;
/** OpenRouter takes at most 15 MiB of sample audio. */
export const MAX_SAMPLE_BYTES = 15 * 1024 * 1024;

const DEFAULTS = (): CloudSettings => ({
  key: "",
  words: { on: false, model: CLOUD_MODELS.words[0]!.id },
  listening: { on: false, model: CLOUD_MODELS.listening[0]!.id, maxSeconds: 300 },
  speaking: { model: CLOUD_MODELS.speaking[0]!.id, voice: CLOUD_MODELS.speaking[0]!.voice!, instructions: "", sample: null },
  hereToo: true,
  capUsd: null,
  speakingBefore: null,
  usage: freshUsage(),
});

/** A model's name for people and the agent: its label when offered, else its id. */
export function modelLabel(id: string): string {
  for (const list of Object.values(CLOUD_MODELS)) {
    const m = list.find((x) => x.id === id);
    if (m) return m.label;
  }
  return id;
}

const findModel = (job: Job, id: string) => CLOUD_MODELS[job].find((m) => m.id === id);
const round = (v: number, places = 4) => Math.round(v * 10 ** places) / 10 ** places;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** The message in an OpenRouter error ({error: {message}}), or the status. */
async function errorOf(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: { message?: string } | string } | null;
  const msg = typeof body?.error === "string" ? body.error : body?.error?.message;
  if (res.status === 401) return `the OpenRouter key wasn't accepted${msg ? ` (${msg})` : ""}`;
  if (res.status === 402) return `the OpenRouter account is out of credit${msg ? ` (${msg})` : ""}`;
  return (msg || `HTTP ${res.status}`).slice(0, 300);
}

function unreachable(e: unknown): string {
  const err = e as Error;
  if (err?.name === "TimeoutError" || err?.name === "AbortError") return "OpenRouter didn't answer in time";
  return `OpenRouter couldn't be reached (${(err?.message || "no answer").slice(0, 200)})`;
}

const fingerprint = (wave: Float32Array) =>
  crypto
    .createHash("sha1")
    .update(new Uint8Array(wave.buffer, wave.byteOffset, wave.byteLength))
    .digest("hex");
const LISTENED_CACHE_MS = 2 * 60 * 1000;

/** This machine's cloud settings, and the calls to OpenRouter. */
export class CloudVoice {
  private s: CloudSettings;
  private readonly listened = new Map<string, { at: number; job: Promise<CloudListened> }>();
  /** Called after the settings change, so hearing looks again at what it runs on. */
  onChange: (() => void) | null = null;

  constructor(
    private readonly file: string,
    /** OpenRouter's address (tests point it at a stand-in). */
    public base = OPENROUTER_URL,
  ) {
    this.s = this.read();
  }

  private read(): CloudSettings {
    const d = DEFAULTS();
    try {
      const v = JSON.parse(fs.readFileSync(this.file, "utf8")) as Partial<CloudSettings>;
      const u = (v.usage ?? {}) as Partial<CloudUsage>;
      return {
        key: typeof v.key === "string" ? v.key : "",
        words: { on: v.words?.on === true, model: String(v.words?.model || d.words.model) },
        listening: {
          on: v.listening?.on === true,
          model: String(v.listening?.model || d.listening.model),
          maxSeconds: num(v.listening?.maxSeconds) || d.listening.maxSeconds,
        },
        speaking: {
          model: String(v.speaking?.model || d.speaking.model),
          voice: String(v.speaking?.voice || d.speaking.voice),
          instructions: String(v.speaking?.instructions ?? ""),
          sample:
            v.speaking?.sample && typeof v.speaking.sample.file === "string"
              ? { file: path.basename(v.speaking.sample.file), transcript: String(v.speaking.sample.transcript ?? "") }
              : null,
        },
        hereToo: v.hereToo !== false,
        capUsd: typeof v.capUsd === "number" && v.capUsd > 0 ? v.capUsd : null,
        speakingBefore: typeof v.speakingBefore === "string" ? v.speakingBefore : null,
        usage: u.month === thisMonth() && u.words && u.listening && u.speaking ? (u as CloudUsage) : freshUsage(),
      };
    } catch {
      return d;
    }
  }

  private write(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.s, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  /** The folder kept beside the settings for the voice sample. */
  private get sampleDir(): string {
    return path.join(path.dirname(this.file), "cloud-voice");
  }

  get settings(): Readonly<CloudSettings> {
    return this.s;
  }

  get hereToo(): boolean {
    return this.s.hereToo;
  }

  /** This month's cost: OpenRouter's own figures, plus an estimate from the model's price where it gave none. */
  spent(): number {
    this.rollMonth();
    const u = this.s.usage;
    return round(u.words.cost + u.listening.cost + u.speaking.cost, 4);
  }

  get capReached(): boolean {
    return this.s.capUsd !== null && this.spent() >= this.s.capUsd;
  }

  private usable(on: boolean): boolean {
    return on && Boolean(this.s.key) && !this.capReached;
  }

  /** Voice notes are written down in the cloud. */
  get wantsWords(): boolean {
    return this.usable(this.s.words.on);
  }

  /** Recordings are listened to in the cloud (tone, background, sounds). */
  get wantsListening(): boolean {
    return this.usable(this.s.listening.on);
  }

  /** Every voice job in the cloud: words, listening, and speaking (Speaking set to Cloud). */
  apiOnly(speakingChoice: string): boolean {
    return this.s.words.on && this.s.listening.on && speakingChoice === "cloud";
  }

  info(): CloudVoiceInfo {
    const sample = this.s.speaking.sample;
    let bytes = 0;
    if (sample) {
      try {
        bytes = fs.statSync(path.join(this.sampleDir, sample.file)).size;
      } catch {
        /* gone: shown as none */
      }
    }
    return {
      hasKey: Boolean(this.s.key),
      words: { ...this.s.words },
      listening: { ...this.s.listening },
      speaking: {
        model: this.s.speaking.model,
        voice: this.s.speaking.voice,
        instructions: this.s.speaking.instructions,
        sample: sample && bytes ? { transcript: sample.transcript, bytes } : null,
      },
      hereToo: this.s.hereToo,
      capUsd: this.s.capUsd,
      capReached: this.capReached,
      usage: this.s.usage,
      spentUsd: this.spent(),
      models: CLOUD_MODELS,
    };
  }

  /** Change the settings. key: a new key, or "" to forget it; left out, the kept key stays. */
  update(patch: {
    key?: unknown;
    words?: { on?: unknown; model?: unknown };
    listening?: { on?: unknown; model?: unknown; maxSeconds?: unknown };
    speaking?: { model?: unknown; voice?: unknown; instructions?: unknown };
    hereToo?: unknown;
    capUsd?: unknown;
  }): CloudVoiceInfo {
    const next: CloudSettings = structuredClone(this.s);
    if (patch.key !== undefined) {
      const k = typeof patch.key === "string" ? patch.key.trim() : "";
      if (k && !/^[A-Za-z0-9_-]{16,200}$/.test(k)) throw new Error("That doesn't look like an OpenRouter key (it starts with sk-or-).");
      next.key = k;
    }
    const model = (v: unknown) => {
      if (typeof v !== "string" || !MODEL_ID.test(v.trim())) throw new Error("A model is an OpenRouter model id, like cohere/transcribe-2.");
      return v.trim();
    };
    const bool = (v: unknown, what: string) => {
      if (typeof v !== "boolean") throw new Error(`${what} is true or false`);
      return v;
    };
    if (patch.words?.on !== undefined) next.words.on = bool(patch.words.on, "words.on");
    if (patch.words?.model !== undefined) next.words.model = model(patch.words.model);
    if (patch.listening?.on !== undefined) next.listening.on = bool(patch.listening.on, "listening.on");
    if (patch.listening?.model !== undefined) next.listening.model = model(patch.listening.model);
    if (patch.listening?.maxSeconds !== undefined) {
      const m = Number(patch.listening.maxSeconds);
      if (!Number.isFinite(m) || m < 10 || m > 900) throw new Error("listening.maxSeconds is between 10 and 900.");
      next.listening.maxSeconds = Math.round(m);
    }
    if (patch.speaking?.model !== undefined) {
      const id = model(patch.speaking.model);
      if (id !== next.speaking.model) {
        next.speaking.model = id;
        // A new model has its own voices: start from its usual one unless a voice comes too.
        next.speaking.voice = findModel("speaking", id)?.voice ?? "";
      }
    }
    if (patch.speaking?.voice !== undefined) {
      const v = typeof patch.speaking.voice === "string" ? patch.speaking.voice.trim() : "";
      if (v && !VOICE_ID.test(v)) throw new Error("A voice is a name like en_paul_neutral or Kore.");
      next.speaking.voice = v;
    }
    if (patch.speaking?.instructions !== undefined)
      next.speaking.instructions = String(patch.speaking.instructions ?? "")
        .trim()
        .slice(0, 500);
    if (patch.hereToo !== undefined) next.hereToo = bool(patch.hereToo, "hereToo");
    if (patch.capUsd !== undefined) {
      const c = patch.capUsd === null || patch.capUsd === "" ? null : Number(patch.capUsd);
      if (c !== null && (!Number.isFinite(c) || c <= 0)) throw new Error("The monthly cap is a number of dollars above 0, or empty for none.");
      next.capUsd = c === null ? null : round(c, 4);
    }
    this.s = next;
    this.listened.clear();
    this.write();
    this.onChange?.();
    return this.info();
  }

  /** Switch every job to the cloud, or back. Speaking's own choice is kept by the caller (speak.ts). */
  setAll(on: boolean, speakingBefore?: string | null): void {
    this.s.words.on = on;
    this.s.listening.on = on;
    if (speakingBefore !== undefined) this.s.speakingBefore = speakingBefore;
    this.listened.clear();
    this.write();
    this.onChange?.();
  }

  /** Keep a short recording of the voice to copy (for models that clone). Only sent when speaking with such a model. */
  setSample(audio: Buffer, ext: string, transcript: string): CloudVoiceInfo {
    if (!audio.length) throw new Error("The sample is empty.");
    if (audio.length > MAX_SAMPLE_BYTES) throw new Error("The sample is too big: keep it under 15 MB (10 to 30 seconds is plenty).");
    const e = /^\.(wav|mp3|m4a|ogg|opus|webm|flac)$/i.test(ext) ? ext.toLowerCase() : ".wav";
    fs.mkdirSync(this.sampleDir, { recursive: true });
    this.clearSampleFile();
    const file = `sample${e}`;
    fs.writeFileSync(path.join(this.sampleDir, file), audio, { mode: 0o600 });
    this.s.speaking.sample = { file, transcript: transcript.trim().slice(0, 10_000) };
    this.write();
    return this.info();
  }

  clearSample(): CloudVoiceInfo {
    this.clearSampleFile();
    this.s.speaking.sample = null;
    this.write();
    return this.info();
  }

  private clearSampleFile() {
    const old = this.s.speaking.sample;
    if (old) fs.rmSync(path.join(this.sampleDir, old.file), { force: true });
  }

  private rollMonth() {
    if (this.s.usage.month !== thisMonth()) this.s.usage = freshUsage();
  }

  private count(job: Job, amount: number, cost: number | null, model: string) {
    this.rollMonth();
    const m = findModel(job, model);
    const guess = job === "speaking" ? ((m?.perMillionChars ?? 0) * amount) / 1e6 : ((m?.perHour ?? 0) * amount) / 3600;
    const add = cost ?? guess;
    if (job === "speaking") {
      this.s.usage.speaking.characters += amount;
      this.s.usage.speaking.cost = round(this.s.usage.speaking.cost + add);
    } else {
      this.s.usage[job].seconds = round(this.s.usage[job].seconds + amount, 1);
      this.s.usage[job].cost = round(this.s.usage[job].cost + add);
    }
    try {
      this.write();
    } catch {
      /* the next count writes it */
    }
  }

  private async post(pathname: string, body: unknown, timeoutMs: number): Promise<Response> {
    if (!this.s.key) throw new Error("no OpenRouter key is set (Settings › Hearing › Cloud)");
    if (this.capReached) throw new Error("this month's cloud cap is reached");
    let res: Response;
    try {
      res = await fetch(`${this.base}${pathname}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.s.key}`, "Content-Type": "application/json", "X-Title": "Resonant" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(Math.ceil(timeoutMs)),
      });
    } catch (e) {
      throw new Error(unreachable(e), { cause: e });
    }
    if (!res.ok) throw new Error(await errorOf(res));
    return res;
  }

  /** Is the key good? Asks OpenRouter about it (no audio sent). */
  async test(): Promise<{ ok: boolean; message: string }> {
    if (!this.s.key) return { ok: false, message: "Add an OpenRouter key first." };
    try {
      const res = await fetch(`${this.base}/key`, { headers: { Authorization: `Bearer ${this.s.key}` }, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) return { ok: false, message: `OpenRouter said no: ${await errorOf(res)}.` };
      const d = ((await res.json().catch(() => ({}))) as { data?: { limit_remaining?: number | null } }).data;
      const left = typeof d?.limit_remaining === "number" ? ` It has $${d.limit_remaining.toFixed(2)} left on its limit.` : "";
      return { ok: true, message: `The OpenRouter key works.${left}` };
    } catch (e) {
      return { ok: false, message: `${unreachable(e)}.` };
    }
  }

  /** Write down what was said, in pieces of up to four minutes. Throws with a plain reason. */
  async transcribe(wave: Float32Array): Promise<CloudWords> {
    const model = this.s.words.model;
    const lang = process.env.RESONANT_SPEECH_LANGUAGE?.trim().toLowerCase() || undefined;
    const segments: CloudSegment[] = [];
    const spans: { start: number; end: number }[] = [];
    let language: string | null = null;
    for (const piece of pieces(wave)) {
      const seconds = piece.wave.length / SAMPLE_RATE;
      if (seconds < 0.2) continue;
      const ask = (verbose: boolean) =>
        this.post(
          "/audio/transcriptions",
          {
            model,
            input_audio: { data: toWav(piece.wave).toString("base64"), format: "wav" },
            ...(lang ? { language: lang } : {}),
            ...(verbose ? { response_format: "verbose_json", timestamp_granularities: ["word", "segment"] } : {}),
            provider: { zdr: true },
          },
          90_000,
        );
      // Some models give no times: ask again for the words alone.
      const res = await ask(true).catch((e: Error) => (/verbose|timestamp|granularit/i.test(e.message) ? ask(false) : Promise.reject(e)));
      const body = (await res.json()) as { text?: unknown; segments?: unknown; words?: unknown; language?: unknown; usage?: { cost?: unknown } };
      const w = wordsFrom(body, piece.start, seconds);
      segments.push(...w.segments);
      spans.push(...w.spans);
      if (!language && typeof body.language === "string" && body.language) language = body.language.toLowerCase();
      this.count("words", seconds, typeof body.usage?.cost === "number" ? body.usage.cost : null, model);
    }
    return { segments, spans, language, model: modelLabel(model) };
  }

  /**
   * Listen to a recording with the audio model: how the voice sounded, what was around it, the
   * sounds. Calls for the same samples (the sounds, then the words) share one answer.
   */
  hear(wave: Float32Array): Promise<CloudListened> {
    const id = fingerprint(wave);
    const now = Date.now();
    for (const [k, v] of this.listened) if (now - v.at > LISTENED_CACHE_MS) this.listened.delete(k);
    const kept = this.listened.get(id);
    if (kept) return kept.job;
    const job = this.ask(wave);
    const entry = { at: now, job };
    this.listened.set(id, entry);
    void job.then(
      () => (entry.at = Date.now()),
      () => this.listened.delete(id),
    );
    return job;
  }

  private async ask(wave: Float32Array): Promise<CloudListened> {
    const model = this.s.listening.model;
    const max = this.s.listening.maxSeconds * SAMPLE_RATE;
    const sent = wave.length > max ? wave.subarray(0, max) : wave;
    const seconds = sent.length / SAMPLE_RATE;
    const cutAt = wave.length > max ? this.s.listening.maxSeconds : null;
    const res = await this.post(
      "/chat/completions",
      {
        model,
        messages: [
          { role: "system", content: LISTEN_PROMPT },
          {
            role: "user",
            content: [
              { type: "text", text: `A recording of ${seconds.toFixed(1)} seconds${cutAt ? " (the start of a longer one)" : ""}.` },
              { type: "input_audio", input_audio: { data: toWav(sent).toString("base64"), format: "wav" } },
            ],
          },
        ],
        response_format: { type: "json_schema", json_schema: { name: "heard", strict: true, schema: LISTEN_SCHEMA } },
        temperature: 0.2,
        provider: { zdr: true },
      },
      30_000 + seconds * 300,
    );
    const body = (await res.json()) as { choices?: { message?: { content?: unknown } }[]; usage?: { cost?: unknown } };
    const content = body.choices?.[0]?.message?.content;
    const text = typeof content === "string" ? content : Array.isArray(content) ? content.map((c: any) => String(c?.text ?? "")).join("") : "";
    this.count("listening", seconds, typeof body.usage?.cost === "number" ? body.usage.cost : null, model);
    return listenedFrom(text, modelLabel(model), cutAt);
  }

  /** Whether speaking in the cloud can work now. */
  speakReady(): { ready: boolean; why?: string } {
    if (!this.s.key) return { ready: false, why: "Add an OpenRouter key in Settings › Hearing › Cloud." };
    if (this.capReached) return { ready: false, why: "This month's cloud cap is reached (Settings › Hearing › Cloud)." };
    return { ready: true };
  }

  /** Part of a kept copy's name: a different model, voice, style or sample is a different copy. */
  get speakerId(): string {
    const sp = this.s.speaking;
    const extra = crypto
      .createHash("sha1")
      .update(`${sp.instructions}\n${sp.sample?.file ?? ""}\n${sp.sample?.transcript ?? ""}`)
      .digest("hex")
      .slice(0, 8);
    return `cloud:${sp.model}:${sp.voice}:${extra}`;
  }

  /** The words as mp3, in the chosen model and voice (or the sample's voice, for a model that clones). */
  async speak(words: string): Promise<Buffer> {
    const sp = this.s.speaking;
    const known = findModel("speaking", sp.model);
    const pcm = Boolean(known?.pcm);
    let references: unknown[] | undefined;
    if (sp.sample) {
      const file = path.join(this.sampleDir, sp.sample.file);
      if (fs.existsSync(file)) {
        const ext = path.extname(file).slice(1).toLowerCase();
        const type = ext === "mp3" ? "mpeg" : ext === "m4a" ? "mp4" : ext;
        references = [
          { type: "input_audio", input_audio: { data: `data:audio/${type};base64,${fs.readFileSync(file).toString("base64")}` } },
          ...(sp.sample.transcript ? [{ type: "text", text: sp.sample.transcript }] : []),
        ];
      }
    }
    const res = await this.post(
      "/audio/speech",
      {
        model: sp.model,
        input: words,
        ...(sp.voice ? { voice: sp.voice } : {}),
        ...(sp.instructions ? { instructions: sp.instructions } : {}),
        ...(references ? { input_references: references } : {}),
        response_format: pcm ? "pcm" : "mp3",
        provider: { zdr: true },
      },
      30_000 + words.length * 60,
    );
    const audio = Buffer.from(await res.arrayBuffer());
    if (!audio.length) throw new Error("OpenRouter gave back no audio");
    const type = res.headers.get("content-type") ?? "";
    this.count("speaking", words.length, null, sp.model);
    return pcm || /pcm|l16/i.test(type) ? pcmToMp3(audio) : audio;
  }
}

/** This machine's cloud settings. */
export const cloudVoice = new CloudVoice(path.join(config.dataDir, "cloud-voice.json"));
