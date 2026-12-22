import { spawn } from "node:child_process";
import { SAMPLE_RATE } from "./listen/dsp.js";
import { findFfmpeg } from "./listen/engine.js";

// The pieces of voice in the cloud (cloud-voice.ts) that don't talk to OpenRouter: cutting long
// recordings, reading a transcription's word times, the audio model's instructions and the shape
// of its answer, and making an mp3 of raw speech.

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** One stretch of words, with when it was said (seconds). */
export interface CloudSegment {
  at: number;
  end: number;
  text: string;
}

export interface CloudWords {
  segments: CloudSegment[];
  /** Where talk was found, from the word times (or the segments when a model gives no word times). */
  spans: { start: number; end: number }[];
  language: string | null;
  model: string;
}

/** What the audio model heard, as Resonant asks for it. */
export interface CloudListened {
  summary: string;
  mix: { speech: number; singing: number; music: number; quiet: number; other: number };
  sounds: { label: string; from: "voice" | "room"; start: number; end: number }[];
  instruments: string[];
  tone: string;
  background: string;
  model: string;
  /** How much of the recording was sent (seconds), when it was cut. */
  cutAt: number | null;
}

/** The quietest tenth of a second in [from, to), as a sample index: a good place to cut. */
function quietest(wave: Float32Array, from: number, to: number): number {
  const step = Math.floor(SAMPLE_RATE / 10);
  let best = to;
  let low = Infinity;
  for (let i = Math.max(0, from); i + step <= to; i += step) {
    let sum = 0;
    for (let j = i; j < i + step; j++) sum += wave[j]! * wave[j]!;
    if (sum < low) {
      low = sum;
      best = i + Math.floor(step / 2);
    }
  }
  return best;
}

/** Cut a long recording into pieces of at most `seconds`, each at a quiet moment near its end. */
export function pieces(wave: Float32Array, seconds = 240): { start: number; wave: Float32Array }[] {
  const max = seconds * SAMPLE_RATE;
  const out: { start: number; wave: Float32Array }[] = [];
  let a = 0;
  while (wave.length - a > max) {
    const b = quietest(wave, a + max - 10 * SAMPLE_RATE, a + max);
    out.push({ start: a / SAMPLE_RATE, wave: wave.subarray(a, b) });
    a = b;
  }
  out.push({ start: a / SAMPLE_RATE, wave: wave.subarray(a) });
  return out;
}

type RawWord = { word?: unknown; start?: unknown; end?: unknown; type?: unknown };
type RawSegment = { start?: unknown; end?: unknown; text?: unknown };

/** Stretches of talk from word times: words closer than this are one stretch. */
const SPAN_GAP = 0.35;
/** Words become a new line after a pause this long, or once a line runs this long. */
const LINE_GAP = 1;
const LINE_SECONDS = 25;

/** A transcription answer as Resonant's segments and spans, `offset` seconds into the recording. */
export function wordsFrom(
  body: { text?: unknown; segments?: unknown; words?: unknown },
  offset: number,
  seconds: number,
): Omit<CloudWords, "language" | "model"> {
  const words = (Array.isArray(body.words) ? (body.words as RawWord[]) : [])
    .filter((w) => w && w.type !== "audio_event" && w.type !== "spacing")
    .map((w) => ({ text: String(w.word ?? "").trim(), start: num(w.start) + offset, end: num(w.end) + offset }))
    .filter((w) => w.text && w.end >= w.start);
  let segments: CloudSegment[] = (Array.isArray(body.segments) ? (body.segments as RawSegment[]) : [])
    .map((s) => ({ at: num(s.start) + offset, end: num(s.end) + offset, text: String(s.text ?? "").trim() }))
    .filter((s) => s.text);
  if (!segments.length && words.length) {
    for (const w of words) {
      const last = segments[segments.length - 1];
      if (last && w.start - last.end < LINE_GAP && w.end - last.at < LINE_SECONDS) {
        last.text += ` ${w.text}`;
        last.end = w.end;
      } else segments.push({ at: w.start, end: w.end, text: w.text });
    }
  }
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!segments.length && text) segments = [{ at: offset, end: offset + seconds, text }];
  const spans: { start: number; end: number }[] = [];
  for (const w of words.length ? words : segments.map((s) => ({ start: s.at, end: s.end }))) {
    const last = spans[spans.length - 1];
    if (last && w.start - last.end < SPAN_GAP) last.end = Math.max(last.end, w.end);
    else spans.push({ start: w.start, end: w.end });
  }
  const r1 = (v: number) => Math.round(v * 10) / 10;
  return {
    segments: segments.map((s) => ({ at: r1(s.at), end: r1(s.end), text: s.text })),
    spans: spans.map((s) => ({ start: Math.round(s.start * 100) / 100, end: Math.round(s.end * 100) / 100 })),
  };
}

export const LISTEN_PROMPT = `You listen to one recording (usually a voice note) for someone who can't hear it, and say what is there.
- Observations, not verdicts. For the voice: pace, energy, warmth, steadiness, breath, laughter, sighs, a catch in the voice, and when it changes. For the rest: the room or place, traffic, wind, music, other people, animals, with times when something stands out.
- Don't guess who is speaking, their age, accent, health or personality, or what they "really" feel. Don't diagnose.
- Don't write down the words: another model does that.
- mix: rough shares of the recording (0 to 1) that are speech, singing, music, quiet and anything else.
- sounds: things heard, each with "voice" (from the speaker: a laugh, a sigh, a cough) or "room" (everything else), in seconds from the start. Leave out plain talking.
- tone: two to four short sentences on how the voice sounded, or "" when there is no voice. background: one or two short sentences on what is around it, or "nothing stands out".
- summary: one sentence on the whole recording.
Answer in English, briefly, as JSON.`;

export const LISTEN_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "mix", "sounds", "instruments", "tone", "background"],
  properties: {
    summary: { type: "string" },
    mix: {
      type: "object",
      additionalProperties: false,
      required: ["speech", "singing", "music", "quiet", "other"],
      properties: { speech: { type: "number" }, singing: { type: "number" }, music: { type: "number" }, quiet: { type: "number" }, other: { type: "number" } },
    },
    sounds: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["label", "from", "start", "end"],
        properties: { label: { type: "string" }, from: { type: "string", enum: ["voice", "room"] }, start: { type: "number" }, end: { type: "number" } },
      },
    },
    instruments: { type: "array", items: { type: "string" } },
    tone: { type: "string" },
    background: { type: "string" },
  },
};

/** The audio model's answer, kept to what Resonant understands (it may wrap JSON in a code fence). */
export function listenedFrom(text: string, model: string, cutAt: number | null): CloudListened {
  const json = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  let r: Record<string, unknown>;
  try {
    r = JSON.parse(json) as Record<string, unknown>;
  } catch {
    throw new Error("the audio model's answer wasn't the JSON Resonant asked for");
  }
  const share = (v: unknown) => Math.max(0, Math.min(1, num(v)));
  const mix = (r.mix ?? {}) as Record<string, unknown>;
  const str = (v: unknown, n: number) => (typeof v === "string" ? v.trim().slice(0, n) : "");
  return {
    summary: str(r.summary, 600) || "Heard in the cloud.",
    mix: { speech: share(mix.speech), singing: share(mix.singing), music: share(mix.music), quiet: share(mix.quiet), other: share(mix.other) },
    sounds: (Array.isArray(r.sounds) ? r.sounds : [])
      .slice(0, 16)
      .map((s: any) => ({
        label: str(s?.label, 60),
        from: s?.from === "voice" ? ("voice" as const) : ("room" as const),
        start: Math.max(0, num(s?.start)),
        end: Math.max(0, num(s?.end)),
      }))
      .filter((s) => s.label),
    instruments: (Array.isArray(r.instruments) ? r.instruments : [])
      .map((x) => str(x, 40))
      .filter(Boolean)
      .slice(0, 6),
    tone: str(r.tone, 900),
    background: str(r.background, 400),
    model,
    cutAt,
  };
}

/** Raw 24 kHz 16-bit samples as an mp3, with this machine's ffmpeg. */
export async function pcmToMp3(pcm: Buffer, rate = 24_000): Promise<Buffer> {
  const ffmpeg = await findFfmpeg();
  if (!ffmpeg) throw new Error("this model gives raw audio, and ffmpeg isn't on this machine to make an mp3 of it");
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, ["-v", "error", "-f", "s16le", "-ar", String(rate), "-ac", "1", "-i", "pipe:0", "-f", "mp3", "-b:a", "96k", "pipe:1"], {
      windowsHide: true,
    });
    const out: Buffer[] = [];
    let err = "";
    p.stdout.on("data", (b: Buffer) => out.push(b));
    p.stderr.on("data", (b: Buffer) => (err = (err + b.toString()).slice(-1000)));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`ffmpeg couldn't make an mp3 (${err.trim().slice(-200)})`))));
    p.stdin.end(pcm);
  });
}
