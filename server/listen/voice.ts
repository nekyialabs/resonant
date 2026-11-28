import { SAMPLE_RATE } from "./dsp.js";

// A voice as plain measurements: how fast, how loud, how long the pauses, how high. No feelings
// are read into it: the agent knows the person, and reads these itself. Worked out from the
// stretches of talk the voice-activity model found (speech.ts), the words written down, and the
// samples themselves. Laughter comes from the sound model, in hearing.ts.

export interface VoiceMeasures {
  /** Seconds of talk. */
  talking: number;
  /** Words a minute, counted over the time spent talking. */
  wordsPerMinute: number | null;
  /** Loudness while talking, in dBFS (0 is the loudest a file can be): the middle, and the quieter and louder ends (10th and 90th percentile of half-seconds). */
  loudness: { median: number; low: number; high: number; /** Last third against the first, in dB. */ change: number } | null;
  /** Gaps of half a second or more between stretches of talk. */
  pauses: { count: number; perMinute: number; average: number; longest: number; longestAt: number } | null;
  /** How high the voice is, in Hz: the middle, and the 10th and 90th percentile. */
  pitch: { median: number; low: number; high: number } | null;
}

/** A pause is a gap between stretches of talk at least this long. */
const PAUSE = 0.5;
const BLOCK = SAMPLE_RATE / 2;
const FRAME = 400; // 25 ms, the pitch window
const HOP = 320; // 20 ms
const MIN_HZ = 65;
const MAX_HZ = 500;

const round = (v: number, places = 0) => Math.round(v * 10 ** places) / 10 ** places;
const db = (meanSquare: number) => 10 * Math.log10(Math.max(meanSquare, 1e-10));

function percentile(xs: number[], p: number): number {
  const s = [...xs].sort((a, b) => a - b);
  const i = Math.min(s.length - 1, Math.max(0, (s.length - 1) * p));
  const lo = Math.floor(i);
  return s[lo]! + (s[Math.ceil(i)]! - s[lo]!) * (i - lo);
}

/** Words in what was said, not counting stray marks. */
export const countWords = (text: string) => text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

/** The fundamental frequency of one frame (YIN), or null when it isn't voiced. */
function yin(x: Float32Array, at: number, diff: Float64Array): number | null {
  const tauMin = Math.floor(SAMPLE_RATE / MAX_HZ);
  const tauMax = Math.ceil(SAMPLE_RATE / MIN_HZ);
  if (at + FRAME + tauMax > x.length) return null;
  for (let tau = 1; tau <= tauMax; tau++) {
    let sum = 0;
    for (let j = 0; j < FRAME; j++) {
      const d = x[at + j]! - x[at + j + tau]!;
      sum += d * d;
    }
    diff[tau] = sum;
  }
  // Cumulative mean normalised difference; the first dip under the threshold is the period.
  let running = 0;
  diff[0] = 1;
  for (let tau = 1; tau <= tauMax; tau++) {
    running += diff[tau]!;
    diff[tau] = running > 0 ? (diff[tau]! * tau) / running : 1;
  }
  for (let tau = tauMin; tau < tauMax; tau++) {
    if (diff[tau]! < 0.15) {
      while (tau + 1 < tauMax && diff[tau + 1]! < diff[tau]!) tau++;
      const a = diff[tau - 1]!;
      const b = diff[tau]!;
      const c = diff[tau + 1]!;
      const shift = a + c - 2 * b ? (a - c) / (2 * (a + c - 2 * b)) : 0;
      return SAMPLE_RATE / (tau + shift);
    }
  }
  return null;
}

/**
 * Measure a voice. `spans` are the stretches of talk in seconds, in order; `segments` what was
 * said in them. Pitch is only looked for in the stretches that had words.
 */
export function measureVoice(
  wave: Float32Array,
  spans: { start: number; end: number }[],
  segments: { at: number; end: number; text: string }[],
): VoiceMeasures {
  const talking = spans.reduce((n, s) => n + (s.end - s.start), 0);
  const words = segments.reduce((n, s) => n + countWords(s.text), 0);

  // Loudness, by half-second blocks of talk.
  const blocks: number[] = [];
  for (const s of spans) {
    const a = Math.floor(s.start * SAMPLE_RATE);
    const b = Math.min(wave.length, Math.floor(s.end * SAMPLE_RATE));
    for (let i = a; i + BLOCK / 2 <= b; i += BLOCK) {
      const end = Math.min(b, i + BLOCK);
      let sum = 0;
      for (let j = i; j < end; j++) sum += wave[j]! * wave[j]!;
      blocks.push(db(sum / (end - i)));
    }
  }
  let loudness: VoiceMeasures["loudness"] = null;
  if (blocks.length) {
    const third = Math.max(1, Math.floor(blocks.length / 3));
    const mean = (xs: number[]) => xs.reduce((n, v) => n + v, 0) / xs.length;
    loudness = {
      median: round(percentile(blocks, 0.5)),
      low: round(percentile(blocks, 0.1)),
      high: round(percentile(blocks, 0.9)),
      change: blocks.length >= 3 ? round(mean(blocks.slice(-third)) - mean(blocks.slice(0, third))) : 0,
    };
  }

  // Pauses: the gaps between stretches, not the quiet before the first word or after the last.
  const gaps = spans
    .slice(1)
    .map((s, i) => ({ at: spans[i]!.end, length: s.start - spans[i]!.end }))
    .filter((g) => g.length >= PAUSE);
  const span = spans.length ? spans.at(-1)!.end - spans[0]!.start : 0;
  let pauses: VoiceMeasures["pauses"] = null;
  if (spans.length) {
    const longest = gaps.reduce((m, g) => (g.length > m.length ? g : m), { at: 0, length: 0 });
    pauses = {
      count: gaps.length,
      perMinute: span > 0 ? round((gaps.length / span) * 60, 1) : 0,
      average: gaps.length ? round(gaps.reduce((n, g) => n + g.length, 0) / gaps.length, 1) : 0,
      longest: round(longest.length, 1),
      longestAt: round(longest.at, 1),
    };
  }

  // Pitch, over the voiced frames of the stretches with words in them.
  const said = spans.filter((s) => segments.some((w) => w.at < s.end && w.end > s.start));
  const diff = new Float64Array(Math.ceil(SAMPLE_RATE / MIN_HZ) + 2);
  const floor = blocks.length ? Math.max(...blocks) - 30 : -60;
  const f0: number[] = [];
  for (const s of said) {
    const a = Math.floor(s.start * SAMPLE_RATE);
    const b = Math.min(wave.length, Math.floor(s.end * SAMPLE_RATE));
    for (let i = a; i + FRAME < b; i += HOP) {
      let sum = 0;
      for (let j = i; j < i + FRAME; j++) sum += wave[j]! * wave[j]!;
      if (db(sum / FRAME) < floor) continue;
      const hz = yin(wave, i, diff);
      if (hz && hz >= MIN_HZ && hz <= MAX_HZ) f0.push(hz);
    }
  }
  // Drop the octave slips pitch trackers make (half or double the voice's own pitch).
  const middle = f0.length ? percentile(f0, 0.5) : 0;
  const kept = f0.filter((hz) => hz > middle / 1.6 && hz < middle * 1.6);
  const pitch = kept.length >= 10 ? { median: round(percentile(kept, 0.5)), low: round(percentile(kept, 0.1)), high: round(percentile(kept, 0.9)) } : null;

  return {
    talking: round(talking, 1),
    wordsPerMinute: talking >= 2 && words ? round((words / talking) * 60) : null,
    loudness,
    pauses,
    pitch,
  };
}
