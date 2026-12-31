import { CLOUD_PLACE, type CloudListened, type CloudVoice } from "../cloud-voice.js";
import type { Ears } from "../hearing.js";
import fs from "node:fs";
import { MUSIC_SHARE, musicWords, PICTURE_SHARE } from "./core.js";
import { clock } from "./describe.js";
import { SAMPLE_RATE } from "./dsp.js";
import { decodeAudio } from "./engine.js";
import type { Tone } from "./models.js";
import { measureInThread, type MeasuredMusic } from "./music.js";
import { PICTURE_LAYOUT } from "./picture.js";
import type { Speech, Words } from "./speech.js";
import { measureVoice } from "./voice.js";

// Hearing with the cloud in front (cloud-voice.ts): when listening or writing down is switched
// to the cloud, a recording goes to OpenRouter first, and this machine's own ears and speech
// model (or its voice server) stay behind it for every miss, unless "hear here too" is off.
// With both in the cloud, nothing is downloaded or run here but ffmpeg to open the file and what
// is plain maths: the voice measures (pace, loudness, pauses, pitch), and for music the tempo,
// key, shape and picture. Those are the same whoever listened.

type Decode = (file: string, maxSeconds: number) => Promise<Float32Array>;

const why = (e: unknown) => ((e as Error)?.message || "it didn't answer").slice(0, 200);

/** The audio model's answer in hear-music's shape (what fromListen reads), heard on the cloud. */
export function rawOf(l: CloudListened, duration: number): Record<string, unknown> {
  const voices = [...(l.mix.speech > 0 ? [{ label: "Speech" }] : []), ...(l.mix.singing > 0 ? [{ label: "Singing" }] : [])];
  // One entry per name, with when it happens (the first few times).
  const byName = new Map<string, { label: string; details: string[]; times: [number, number][] }>();
  for (const s of l.sounds) {
    const e = byName.get(s.label.toLowerCase()) ?? { label: s.label, details: [], times: [] };
    if (e.times.length < 4) e.times.push([s.start, Math.max(s.start, s.end)]);
    byName.set(s.label.toLowerCase(), e);
  }
  const cut = l.cutAt ? ` (only the first ${clock(l.cutAt)} was listened to)` : "";
  return {
    summary: `${l.summary}${cut}`,
    duration,
    mix: l.mix,
    voices,
    instruments: l.instruments.map((label) => ({ label })),
    genres: [],
    sounds: [...byName.values()],
    model: { name: `${l.model} in the cloud` },
    heard_on: { server: CLOUD_PLACE },
  };
}

/** How it sounded, and what was around it, as the agent's "How it sounded" line. */
export function toneFrom(l: CloudListened): Tone | null {
  const text = [l.tone, l.background && !/^nothing stands out\.?$/i.test(l.background) ? `Around the voice: ${l.background}` : ""].filter(Boolean).join(" ");
  if (!text) return null;
  return { text, model: `${l.model}${l.cutAt ? `, first ${clock(l.cutAt)}` : ""}`, on: CLOUD_PLACE };
}

/** This machine's ears, with the cloud's audio model in front when listening is in the cloud. */
export class CloudEars implements Ears {
  constructor(
    private readonly local: Ears,
    private readonly cloud: CloudVoice,
    private readonly decode: Decode = decodeAudio,
    private readonly measure: (wave: Float32Array) => Promise<MeasuredMusic> = measureInThread,
  ) {}

  /** The music in it, measured here. Null for anything else, or when it can't be: the listening still counts. */
  private async musicOf(heard: CloudListened, wave: Float32Array): Promise<MeasuredMusic | null> {
    if (heard.mix.music + heard.mix.singing < PICTURE_SHARE || wave.length < 5 * SAMPLE_RATE) return null;
    return this.measure(wave).catch((e: unknown) => {
      console.warn(`[hearing] the music couldn't be measured: ${why(e)}`);
      return null;
    });
  }

  async locate(): Promise<{ command: string } | { reason: string }> {
    if (this.cloud.wantsListening) return { command: `${this.cloud.settings.listening.model} on OpenRouter (in the cloud)` };
    return this.local.locate();
  }

  async listen(file: string, maxSeconds: number) {
    if (!this.cloud.wantsListening) return this.local.listen(file, maxSeconds);
    let missed: string;
    try {
      const wave = await this.decode(file, maxSeconds);
      const heard = await this.cloud.hear(wave);
      const raw = rawOf(heard, wave.length / SAMPLE_RATE);
      const music = await this.musicOf(heard, wave);
      if (!music) return { raw, draw: async () => false, layout: null };
      if (heard.mix.music >= MUSIC_SHARE) {
        raw.music_analysis = music.measures;
        raw.summary = `${raw.summary as string}${musicWords(music.measures)}`;
        const { parts } = music.measures;
        if (this.cloud.wantsSongs && parts?.length) {
          // A miss here loses only the song model's description: the rest is already heard.
          raw.song = await this.cloud.hearSong(wave, { ...music.measures, parts }).catch((e: unknown) => ({ missing: why(e) }));
        }
      }
      const draw = async (out: string) => (fs.writeFileSync(out, music.picture), true);
      return { raw, draw, layout: PICTURE_LAYOUT };
    } catch (e) {
      missed = why(e);
    }
    if (!this.cloud.hereToo) throw new Error(`the cloud couldn't listen (${missed})`);
    const r = await this.local.listen(file, maxSeconds);
    const raw = r.raw && typeof r.raw === "object" ? { ...(r.raw as object), heard_on: { server: null, why: `the cloud couldn't listen (${missed})` } } : r.raw;
    return { ...r, raw };
  }
}

/** This machine's speech to text, with the cloud in front when writing down (or listening) is in the cloud. */
export class CloudSpeech implements Speech {
  onChange: (() => void) | null = null;

  constructor(
    private readonly local: Speech,
    private readonly cloud: CloudVoice,
    private readonly decode: Decode = decodeAudio,
  ) {
    local.onChange = () => this.onChange?.();
  }

  async locate(): Promise<{ command: string } | { reason: string }> {
    if (this.cloud.wantsWords) return { command: `${this.cloud.settings.words.model} on OpenRouter (in the cloud)` };
    return this.local.locate();
  }

  async transcribe(file: string, maxSeconds: number): Promise<Words> {
    const cloudWords = this.cloud.wantsWords;
    const cloudTone = this.cloud.wantsListening;
    if (!cloudWords && !cloudTone) return this.local.transcribe(file, maxSeconds);
    const wave = await this.decode(file, maxSeconds);
    // The ears asked first for the same recording, so this is usually already heard.
    const tone = cloudTone
      ? this.cloud.hear(wave).then(
          (l) => ({ l, missing: null }),
          (e) => ({ l: null, missing: `the cloud couldn't listen (${why(e)})` }),
        )
      : null;
    let words: Words;
    if (cloudWords) {
      try {
        const w = await this.cloud.transcribe(wave);
        words = {
          text: w.segments.map((s) => s.text).join(" "),
          segments: w.segments,
          language: w.language,
          model: w.model,
          voice: w.segments.length ? measureVoice(wave, w.spans, w.segments) : null,
          heardOn: { server: CLOUD_PLACE },
        };
      } catch (e) {
        const missed = `the cloud couldn't write it down (${why(e)})`;
        if (!this.cloud.hereToo) throw new Error(missed, { cause: e });
        const here = await this.local.transcribe(file, maxSeconds);
        words = { ...here, heardOn: { server: here.heardOn?.server ?? null, why: here.heardOn?.server ? undefined : missed } };
      }
    } else words = await this.local.transcribe(file, maxSeconds);
    if (tone) {
      const t = await tone;
      const heard = t.l ? toneFrom(t.l) : null;
      words = { ...words, tone: heard, toneMissing: heard ? null : (t.missing ?? "the cloud heard no voice to describe") };
    }
    return words;
  }
}
