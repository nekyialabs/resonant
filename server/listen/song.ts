import { clock } from "./describe.js";
import { Fft, hann, SAMPLE_RATE } from "./dsp.js";

// The shape of a song: where it changes, which part comes back, where it builds, drops or falls
// away, and where it moves to another key. Plain maths on the samples, on this machine, so it
// works the same whoever names the sounds (this machine, a voice server or the cloud).
//
// The way in is Foote's (2000): compare every half second of the song with every other one, by
// its notes (chroma) and its colour (how loud six bands are), and look for the moments where what
// comes before and what comes after are each alike but unlike each other. Parts are then compared
// whole, also moved up or down a few semitones, to find the ones that come back.
//
// It measures and doesn't name: "part B comes back", never "the chorus". Whoever reads it (the
// agent, or an audio model that hears the song too) can say what the parts are.

export interface SongPart {
  /** Seconds. */
  start: number;
  end: number;
  /** A, B, C...: the same letter is the same music coming back. */
  letter: string;
  /** Earlier parts with this letter: 0 the first time. */
  returns: number;
  /** How far this return is moved from the first time, in semitones (-4 to 4). */
  shift: number;
  /** Loudness against the whole song's middle, in dB. */
  level: number;
  /** How it starts, against the end of the part before, in dB (0 for the first). */
  step: number;
  /** Where it starts getting steadily louder on the way out, in seconds, if it does. */
  builds: number | null;
  /** Where it starts dying away on the way out, in seconds, if it does. */
  fades: number | null;
}

/** Shorter music than this has no shape worth telling. */
export const MIN_SONG_SECONDS = 30;
const STEP = 0.5;
const SIZE = 4096;
const HOP = 2048;
/** The band edges the colour is measured in, in Hz. */
const EDGES = [0, 120, 300, 700, 1500, 3000, 8000];
/** Half the width of the window slid along the song, in frames: eight seconds each way. */
const REACH = 16;
/** Parts are at least this long. */
const MIN_PART = 12;
const MAX_PARTS = 16;
/** Songs lift by a few semitones; five or more looks too much like the same key's other chords to tell. */
const SHIFTS = [0, 1, -1, 2, -2, 3, -3, 4, -4];
/** Two parts this alike, notes and colour together, are the same music. */
const SAME = 0.82;
/** Moved to another key, the notes alone have to fit this well, and the colour not be far off. */
const SAME_NOTES = 0.88;
const NEAR_COLOUR = 0.4;
/** A change this big, in dB, is a drop into a louder part or a fall into a quieter one. */
export const BIG_STEP = 5;
/** A part that rises or falls this much towards its end builds or fades. */
const RAMP = 5;
/** ...over at most this many frames: slower than that is just how the song goes. */
const LONGEST_RAMP = 60;

const r1 = (v: number) => Math.round(v * 10) / 10;
const mean = (xs: number[]) => (xs.length ? xs.reduce((n, v) => n + v, 0) / xs.length : 0);
function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : 0;
}
const dot = (a: number[], b: number[]) => a.reduce((n, v, i) => n + v * b[i]!, 0);

/** Centred and scaled to length one, so a dot product is a correlation. */
function unit(v: number[]): number[] {
  const m = mean(v);
  const c = v.map((x) => x - m);
  const l = Math.hypot(...c);
  return l > 1e-9 ? c.map((x) => x / l) : c.map(() => 0);
}

/** Each row averaged with its neighbours, `r` either side. */
function smooth(rows: number[][], r: number): number[][] {
  return rows.map((row, i) => {
    const near = rows.slice(Math.max(0, i - r), i + r + 1);
    return row.map((_, j) => mean(near.map((n) => n[j]!)));
  });
}

interface Frames {
  chroma: number[][];
  /** Each band's loudness against its own middle, in spreads. */
  colour: number[][];
  db: number[];
}

function framesOf(wave: Float32Array): Frames {
  const count = Math.floor(wave.length / SAMPLE_RATE / STEP);
  const chroma = Array.from({ length: count }, () => new Array<number>(12).fill(0));
  const power = Array.from({ length: count }, () => new Array<number>(EDGES.length - 1).fill(0));
  const seen = new Array<number>(count).fill(0);
  const fft = new Fft(SIZE);
  const window = hann(SIZE, true);
  const mag = new Float64Array(SIZE / 2 + 1);
  const pitch: number[] = [];
  const band: number[] = [];
  for (let k = 0; k <= SIZE / 2; k++) {
    const hz = (k * SAMPLE_RATE) / SIZE;
    pitch.push(hz >= 55 && hz <= 2000 ? ((Math.round(69 + 12 * Math.log2(hz / 440)) % 12) + 12) % 12 : -1);
    band.push(EDGES.findIndex((e, b) => hz >= e && hz < (EDGES[b + 1] ?? 0)));
  }
  for (let s = 0; s + SIZE <= wave.length; s += HOP) {
    const f = Math.min(count - 1, Math.floor((s + SIZE / 2) / SAMPLE_RATE / STEP));
    fft.magnitude(wave, mag, s, SIZE, window);
    seen[f]!++;
    for (let k = 1; k < mag.length; k++) {
      if (pitch[k]! >= 0) chroma[f]![pitch[k]!]! += mag[k]!;
      if (band[k]! >= 0) power[f]![band[k]!]! += mag[k]! * mag[k]!;
    }
  }
  const toDb = (p: number, n: number, floor: number) => 10 * Math.log10(p / Math.max(1, n) + floor);
  const perFrame = Math.round(STEP * SAMPLE_RATE);
  const db = chroma.map((_, i) => {
    let sum = 0;
    for (let j = i * perFrame; j < (i + 1) * perFrame; j++) sum += wave[j]! * wave[j]!;
    return 10 * Math.log10(sum / perFrame + 1e-7);
  });
  const bands = smooth(
    power.map((p, i) => p.map((v) => toDb(v, seen[i]!, 1e-3))),
    3,
  );
  const mid = bands[0]!.map((_, b) => mean(bands.map((r) => r[b]!)));
  const spread = mid.map((m, b) => Math.max(1, Math.sqrt(mean(bands.map((r) => (r[b]! - m) ** 2)))));
  return { chroma, colour: bands.map((r) => r.map((v, b) => (v - mid[b]!) / spread[b]!)), db };
}

/** How alike two colours are, 0 to 1. */
const alikeColour = (a: number[], b: number[], width: number) => Math.exp(-a.reduce((n, v, i) => n + (v - b[i]!) ** 2, 0) / width);

/** Where the song changes: how unlike the eight seconds before and after each frame are. */
function novelty(f: Frames): number[] {
  const notes = smooth(f.chroma, 6).map(unit);
  const n = notes.length;
  const alike = (i: number, j: number) => 0.5 * dot(notes[i]!, notes[j]!) + 0.5 * alikeColour(f.colour[i]!, f.colour[j]!, 6);
  const weight = Array.from({ length: 2 * REACH }, (_, i) => Math.exp(-((i - REACH + 0.5) ** 2) / (REACH * REACH) / 0.5));
  const out = new Array<number>(n).fill(0);
  for (let c = 4; c < n - 4; c++) {
    let sum = 0;
    let total = 0;
    for (let a = -REACH; a < REACH; a++) {
      if (c + a < 0 || c + a >= n) continue;
      for (let b = a + 1; b < REACH; b++) {
        if (c + b < 0 || c + b >= n) continue;
        const w = weight[a + REACH]! * weight[b + REACH]!;
        sum += (a < 0 === b < 0 ? w : -w) * alike(c + a, c + b);
        total += w;
      }
    }
    out[c] = total ? sum / total : 0;
  }
  return out;
}

/** The changes worth calling a new part: the clearest peaks, at least MIN_PART apart. */
function cutsOf(nov: number[]): number[] {
  const floor = Math.max(0.02, mean(nov) + 0.5 * Math.sqrt(mean(nov.map((v) => (v - mean(nov)) ** 2))));
  const peaks = nov
    .map((v, i) => ({ v, i }))
    .filter(({ v, i }) => v > floor && v === Math.max(...nov.slice(Math.max(0, i - 6), i + 7)))
    .sort((a, b) => b.v - a.v);
  const kept: number[] = [];
  for (const p of peaks) {
    if (kept.length >= MAX_PARTS - 1) break;
    if (p.i < MIN_PART / 2 || p.i > nov.length - MIN_PART / 2) continue;
    if (kept.every((k) => Math.abs(k - p.i) >= MIN_PART)) kept.push(p.i);
  }
  return kept.sort((a, b) => a - b);
}

/** Move a cut to the biggest jump in loudness within two seconds, when there is a clear one: that's where it's felt. */
function toTheJump(cut: number, db: number[]): number {
  let best = cut;
  let most = BIG_STEP;
  for (let i = Math.max(2, cut - 4); i <= Math.min(db.length - 2, cut + 4); i++) {
    const jump = Math.abs((db[i]! + db[i + 1]!) / 2 - (db[i - 1]! + db[i - 2]!) / 2);
    if (jump > most) {
      most = jump;
      best = i;
    }
  }
  return best;
}

/** Where a part starts rising (sign 1) or falling (-1) steadily to its end, in seconds, or null. */
function ramps(db: number[], a: number, b: number, sign: 1 | -1): number | null {
  const s = smooth(
    db.slice(a, b).map((v) => [v * sign]),
    2,
  ).map((r) => r[0]!);
  if (s.length < 8) return null;
  const end = mean(s.slice(-3));
  let from = s.length - 1;
  let low = s[from]!;
  // Walk back while it keeps getting quieter (or louder), forgiving small bumps.
  for (let i = s.length - 1; i >= Math.max(0, s.length - LONGEST_RAMP); i--) {
    if (s[i]! < low) {
      low = s[i]!;
      from = i;
    } else if (s[i]! > low + 2) break;
  }
  return end - low >= RAMP && s.length - from >= 6 ? (a + from) * STEP : null;
}

/** How much louder the start of a part is than the end of what came before it, in dB. */
function stepAt(db: number[], a: number): number {
  return a ? mean(db.slice(a + 1, a + 7)) - mean(db.slice(Math.max(0, a - 4), a)) : 0;
}

interface Span {
  a: number;
  b: number;
  letter: string;
  shift: number;
}

/** Which stretches are the same music, also when it comes back in another key. */
function lettersFor(cuts: number[], f: Frames): Span[] {
  const known: { letter: string; notes: number[]; colour: number[] }[] = [];
  const spans: Span[] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const [a, b] = [cuts[i]!, cuts[i + 1]!];
    const over = (rows: number[][]) => rows[0]!.map((_, p) => mean(rows.slice(a, b).map((r) => r[p]!)));
    const notes = over(f.chroma);
    const colour = over(f.colour);
    let best = { score: 0, letter: "", shift: 0 };
    for (const shift of SHIFTS) {
      const moved = unit(notes.map((_, p) => notes[(p + shift + 12) % 12]!));
      for (const k of known) {
        const fits = dot(moved, unit(k.notes));
        const colours = alikeColour(colour, k.colour, 4);
        const score = 0.6 * fits + 0.4 * colours;
        if (shift ? fits < SAME_NOTES || colours < NEAR_COLOUR : score < SAME) continue;
        // Staying put wins unless moving fits clearly better.
        if (score > best.score + (shift && best.letter && !best.shift ? 0.08 : 0)) best = { score, letter: k.letter, shift };
      }
    }
    if (!best.letter) {
      best = { score: 1, letter: String.fromCharCode(65 + known.length), shift: 0 };
      known.push({ letter: best.letter, notes, colour });
    }
    // The same music going on, no louder or quieter: still the same part.
    const last = spans.at(-1);
    if (last && last.letter === best.letter && last.shift === best.shift && Math.abs(stepAt(f.db, a)) < BIG_STEP) last.b = b;
    else spans.push({ a, b, letter: best.letter, shift: best.shift });
  }
  return spans;
}

/** The parts of a song, or null when it's too short or silent. */
export function songParts(wave: Float32Array): SongPart[] | null {
  if (wave.length < MIN_SONG_SECONDS * SAMPLE_RATE) return null;
  const f = framesOf(wave);
  const n = f.db.length;
  const middle = median(f.db);
  if (middle < -65) return null;
  const cuts = [0, ...new Set(cutsOf(novelty(f)).map((c) => toTheJump(c, f.db))), n];
  const times = new Map<string, number>();
  return lettersFor(cuts, f).map(({ a, b, letter, shift }) => {
    const returns = times.get(letter) ?? 0;
    times.set(letter, returns + 1);
    return {
      start: a * STEP,
      end: b === n ? r1(wave.length / SAMPLE_RATE) : b * STEP,
      letter,
      returns,
      shift,
      level: r1(mean(f.db.slice(a, b)) - middle),
      step: r1(stepAt(f.db, a)),
      builds: ramps(f.db, a, b, 1),
      fades: ramps(f.db, a, b, -1),
    };
  });
}

const NUMBERS = ["no", "one", "two", "three", "four"];

/** "part B", "part B again", "part B again, two semitones higher". */
export function partName(p: SongPart): string {
  const by = Math.abs(p.shift);
  const moved = by ? `, ${NUMBERS[by]} semitone${by === 1 ? "" : "s"} ${p.shift > 0 ? "higher" : "lower"}` : "";
  return `part ${p.letter}${p.returns ? " again" : ""}${moved}`;
}

/** The part playing at a time, in seconds. */
export const partAt = (parts: SongPart[], at: number): SongPart | null => parts.find((p) => at >= p.start && at < p.end) ?? null;

/** One part in words: "0:58 part D, much louder (+14 dB)". */
function partWords(p: SongPart, i: number, last: boolean): string {
  const bits = [partName(p)];
  const db = `${p.step > 0 ? "+" : ""}${Math.round(p.step)} dB`;
  if (p.step >= BIG_STEP) bits.push(`comes in ${p.step >= 2 * BIG_STEP ? "much " : ""}louder (${db})`);
  else if (p.step <= -BIG_STEP) bits.push(`drops ${p.step <= -2 * BIG_STEP ? "right " : ""}down (${db})`);
  else if (i === 0 && p.level <= -BIG_STEP) bits.push("starts quiet");
  if (p.builds !== null) bits.push(p.builds - p.start < 2 ? "builds all the way" : `builds from ${clock(p.builds)}`);
  if (p.fades !== null) bits.push(last ? `fades out from ${clock(p.fades)}` : `dies away from ${clock(p.fades)}`);
  return `${clock(p.start)}–${clock(p.end)} ${bits.join(", ")}`;
}

/** What an audio model said of a song it heard with these parts in hand (cloud-song.ts). */
export interface SongHeard {
  overall: string;
  instruments: string[];
  /** One for each part, in order; "" where the model said nothing. */
  parts: string[];
  model: string;
}

/** The shape of the song, for Claude (and for an audio model that hears it too), with what each part sounds like when a model said. */
export function songText(parts: SongPart[], sounds: string[] = []): string {
  return parts.map((p, i) => partWords(p, i, i === parts.length - 1) + (sounds[i] ? `: ${sounds[i]}` : "")).join("\n");
}
