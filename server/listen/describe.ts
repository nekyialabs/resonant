import { LABELS, type Label } from "./labels.js";
import { PATCH_HOP_SECONDS, PATCH_SECONDS } from "./dsp.js";
import { findMoments, type Moment } from "./moments.js";

// Turning YAMNet's scores (one row of 521 per 0.48 s) into what a listener would say: how much
// is speech, music or quiet, which sounds happen and when, which instruments play, and a summary.
// The same rules as hear-music's listen (listen.py), so both say the same things.

/** A class counts as "present" in a window at or above this score. */
const PRESENT = 0.2;
/** Voice and music share of a window: the strongest class of that kind at or above this. */
const KIND_PRESENT = 0.3;
/** Sound events need to be this strong at their peak to be named. */
const EVENT_PEAK = 0.3;
/** Instruments and styles are named only when music plays for at least this long, all told. */
const MIN_MUSIC_SECONDS = 1.5;
/** A heard sound with at most this many kinds under it (dog: bark, howl...) gathers them as details. */
const FOLD_LIMIT = 10;

const GENERIC = new Set([
  "Music", "Musical instrument", "Speech", "Silence", "Sound effect", "Inside, small room", "Inside, large room or hall",
  "Outside, urban or manmade", "Outside, rural or natural", "Noise", "Environmental noise", "Static",
  "Hubbub, speech noise, speech babble",
  // A voice through a phone's or a browser's processing often scores as synthetic; it isn't a voice to name.
  "Speech synthesizer",
]);
const AMBIENCE_GROUP = "Channel, environment and background";

export interface Ranked {
  label: string;
  score: number;
  peak: number;
  seconds: number;
}

export interface Sound {
  label: string;
  group: string;
  peak: number;
  seconds: number;
  times: [number, number][];
  ambience: boolean;
  details: string[];
}

export interface Description {
  summary: string;
  mix: Record<string, number>;
  voices: Ranked[];
  instruments: Ranked[];
  genres: Ranked[];
  sounds: Sound[];
  timeline: { start: number; end: number; label: string; also: string[] }[];
  top: { label: string; kind: string; mean: number; peak: number }[];
  /** Each sound once, with its likeliest one or two names and how sure, from the voice or the room. */
  moments: Moment[];
}

const round = (v: number, places: number) => Math.round(v * 10 ** places) / 10 ** places;

export function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

const join = (words: string[]) => (words.length <= 1 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);

/** Window ranges [start, end] where mask is true, joining runs split by one window. */
function runs(mask: boolean[], gap = 1): [number, number][] {
  const out: [number, number][] = [];
  mask.forEach((on, i) => {
    if (!on) return;
    const last = out.at(-1);
    if (last && i - last[1] <= gap + 1) last[1] = i;
    else out.push([i, i]);
  });
  return out;
}

/** How the model's windows sit in time, in seconds. */
export interface Timing {
  window: number;
  hop: number;
}
const YAMNET_TIMING: Timing = { window: PATCH_SECONDS, hop: PATCH_HOP_SECONDS };

const spanOf = (t: Timing) => (a: number, b: number, duration: number): [number, number] => [
  round(a * t.hop, 2),
  round(Math.min(b * t.hop + t.window, duration), 2),
];

/** Drop a label when a more specific one under it was also heard (piano over keyboard). */
function mostSpecific<T extends { label: string }>(rows: T[], index: Map<string, number>, labels: Label[]): T[] {
  const heard = rows.map((r) => index.get(r.label)!);
  return rows.filter((r) => !heard.some((h) => labels[h]!.ancestors.includes(index.get(r.label)!)));
}

/** Fold variants into what they belong to (bark into dog), and drop broad families (animal) when something more specific was heard. */
function foldSounds(rows: Sound[], index: Map<string, number>, labels: Label[]): Sound[] {
  const heard = new Set(rows.map((r) => index.get(r.label)!));
  const kept = new Map<number, Sound>();
  const folded = new Map<number, string[]>();
  for (const r of rows) {
    const i = index.get(r.label)!;
    const broad = labels[i]!.descendants > FOLD_LIMIT;
    if (broad && [...heard].some((h) => labels[h]!.ancestors.includes(i))) continue;
    const owners = labels[i]!.ancestors.filter((a) => heard.has(a) && labels[a]!.descendants <= FOLD_LIMIT);
    if (owners.length) {
      const owner = owners.reduce((best, a) => (labels[a]!.ancestors.length > labels[best]!.ancestors.length ? a : best));
      folded.set(owner, [...(folded.get(owner) ?? []), r.label]);
      continue;
    }
    kept.set(i, r);
  }
  for (const [owner, details] of folded) {
    const k = kept.get(owner);
    if (k) k.details = details.slice(0, 4);
  }
  return [...kept.values()];
}

/** A moment in a few words: "laughter at 0:12", "a cat or a dog at 0:30 (unsure)". */
export function momentWords(m: Moment): string {
  const names = m.labels.map((l) => l.label.toLowerCase()).join(" or ");
  return `${names} at ${clock(m.start)}${m.sure === "unsure" ? " (unsure)" : ""}`;
}

function summary(mix: Record<string, number>, voices: Ranked[], instruments: Ranked[], genres: Ranked[], sounds: Sound[], duration: number, moments: Moment[]): string {
  const parts: string[] = [];
  const shares = Object.entries(mix)
    .filter(([k, v]) => k !== "other" && v >= 0.1)
    .sort((a, b) => b[1] - a[1]);
  if (shares.length) {
    const lead = shares.map(([k, v]) => `${k} (${Math.round(v * 100)}%)`);
    const amount = shares[0]![1] >= 0.5 ? "mostly" : "some";
    parts.push(`${clock(duration)} of audio: ${amount} ${lead[0]}${lead.length > 1 ? `, with ${join(lead.slice(1))}` : ""}.`);
  } else parts.push(`${clock(duration)} of audio, mostly other sounds.`);
  // Only voices that run through the file, not a passing score (a talking voice briefly called "mantra").
  const named = voices.filter((v) => v.label !== "Speech" && v.label !== "Singing" && v.score >= 0.15).map((v) => v.label.toLowerCase());
  if (named.length) parts.push(`Voices: ${join(named.slice(0, 3))}.`);
  if (instruments.length) parts.push(`Instruments: ${join(instruments.slice(0, 5).map((i) => i.label.toLowerCase()))}.`);
  if (genres.length && (mix.music ?? 0) >= 0.3) parts.push(`Sounds like ${join(genres.slice(0, 2).map((g) => g.label))}.`);
  const events = moments.filter((m) => m.labels[0]!.label !== "Music").slice(0, 6);
  if (events.length) parts.push(`Also heard: ${join(events.map(momentWords))}.`);
  const rooms = sounds.filter((s) => s.ambience).slice(0, 2).map((s) => s.label.toLowerCase());
  if (rooms.length) parts.push(`Space: ${join(rooms)}.`);
  return parts.join(" ");
}

/** Summarise per-window scores (one Float32Array of 521 per window). */
export function describe(scores: Float32Array[], duration: number, top = 8, labels: Label[] = LABELS, timing: Timing = YAMNET_TIMING): Description {
  const n = scores.length;
  const span = spanOf(timing);
  const names = labels.map((l) => l.name);
  const index = new Map(names.map((name, i) => [name, i]));
  if (n === 0) {
    return { summary: "Nothing to hear: the file is empty.", mix: {}, voices: [], instruments: [], genres: [], sounds: [], timeline: [], top: [], moments: [] };
  }
  const strongest = (kinds: string[]) => {
    const cols = labels.flatMap((l, i) => (kinds.includes(l.kind) ? [i] : []));
    return scores.map((row) => cols.reduce((m, i) => Math.max(m, row[i]!), 0));
  };
  const silence = index.get("Silence")!;
  const speech = strongest(["speech"]).map((v) => v >= KIND_PRESENT);
  const singing = strongest(["singing"]).map((v) => v >= KIND_PRESENT);
  const music = strongest(["music", "instrument", "genre"]).map((v) => v >= KIND_PRESENT);
  const quiet = scores.map((row, w) => row[silence]! >= 0.5 && !speech[w] && !music[w] && !singing[w]);
  const other = scores.map((_, w) => !(speech[w] || singing[w] || music[w] || quiet[w]));
  const share = (mask: boolean[]) => round(mask.filter(Boolean).length / n, 2);
  const mix = { speech: share(speech), singing: share(singing), music: share(music), quiet: share(quiet), other: share(other) };

  const classes = labels.length;
  const mean = new Float64Array(classes);
  const peak = new Float64Array(classes);
  const present = new Float64Array(classes);
  for (const row of scores) {
    for (let i = 0; i < classes; i++) {
      const v = row[i]!;
      mean[i] += v / n;
      if (v > peak[i]!) peak[i] = v;
      if (v >= PRESENT) present[i] += 1;
    }
  }
  const seconds = (i: number) => round(present[i]! * timing.hop, 1);

  const musical = scores.map((_, w) => music[w]! || singing[w]!);
  const ranked = (kinds: string[], minPeak: number, within?: boolean[]): Ranked[] => {
    const inside = within && within.some(Boolean) ? within : null;
    const rows: Ranked[] = [];
    labels.forEach((l, i) => {
      if (!kinds.includes(l.kind) || GENERIC.has(l.name) || peak[i]! < minPeak) return;
      let score = mean[i]!;
      if (inside) {
        let sum = 0;
        let count = 0;
        scores.forEach((row, w) => {
          if (inside[w]) (sum += row[i]!), count++;
        });
        score = sum / count;
      }
      rows.push({ label: l.name, score: round(score, 3), peak: round(peak[i]!, 3), seconds: seconds(i) });
    });
    rows.sort((a, b) => b.score - a.score || b.peak - a.peak);
    return mostSpecific(rows, index, labels).slice(0, top);
  };
  // A blip of music under talk (one window a breath scored as music) names no instrument or style.
  const someMusic = musical.filter(Boolean).length * timing.hop >= MIN_MUSIC_SECONDS;
  const instruments = someMusic ? ranked(["instrument"], 0.15, musical) : [];
  const genres = someMusic ? ranked(["genre"], 0.2, musical).slice(0, 3) : [];
  const voices = ranked(["speech", "singing"], KIND_PRESENT);

  let sounds: Sound[] = [];
  labels.forEach((l, i) => {
    if (l.kind !== "sound" || GENERIC.has(l.name) || peak[i]! < EVENT_PEAK) return;
    const times = runs(scores.map((row) => row[i]! >= PRESENT)).map(([a, b]) => span(a, b, duration));
    sounds.push({
      label: l.name, group: l.group, peak: round(peak[i]!, 3), seconds: seconds(i), times: times.slice(0, 6),
      ambience: l.group === AMBIENCE_GROUP, details: [],
    });
  });
  sounds.sort((a, b) => b.peak - a.peak || b.seconds - a.seconds);
  sounds = foldSounds(sounds, index, labels).slice(0, top * 2);

  const timeline: Description["timeline"] = [];
  scores.forEach((row, w) => {
    const best = [...row.keys()]
      .sort((a, b) => row[b]! - row[a]!)
      .slice(0, 3)
      .filter((c) => row[c]! >= PRESENT * 0.5);
    const label = best.length ? names[best[0]!]! : "Quiet";
    const also = best.slice(1).map((c) => names[c]!);
    const [start, end] = span(w, w, duration);
    const last = timeline.at(-1);
    if (last && last.label === label) {
      last.end = end;
      last.also = [...new Set([...last.also, ...also])].sort().slice(0, 4);
    } else timeline.push({ start, end, label, also });
  });

  const order = [...mean.keys()].sort((a, b) => mean[b]! - mean[a]!).slice(0, top);
  const topRows = order.map((i) => ({ label: names[i]!, kind: labels[i]!.kind, mean: round(mean[i]!, 3), peak: round(peak[i]!, 3) }));

  const moments = findMoments(scores, labels, timing, duration);
  return {
    summary: summary(mix, voices, instruments, genres, sounds, duration, moments),
    mix, voices, instruments, genres, sounds, timeline: timeline.slice(0, 200), top: topRows, moments,
  };
}
