import type { Label } from "./labels.js";

// Sounds as moments, each with the one or two likeliest names and how sure the model is, and
// whether it came from the person's own voice (a laugh, a sigh, a cough) or the room around
// them (music, a kettle, rain, a cat, a car). The sound model often scores several close names
// for one sound (one yawn as wail, moan, gasp, sob and whimper, all at once); those become one
// moment with the best one or two, and "unsure" when none stands out.

/** A sound counts in a window at or above this score, and is named when its peak reaches NAMED. */
const PRESENT = 0.2;
const NAMED = 0.3;
/** How sure, from the best score and how far ahead of the next name it is. */
const SURE = 0.7;
const LIKELY = 0.45;
const MAX_MOMENTS = 24;
/** Gaps up to this long don't split a sound that goes on. */
const JOIN_SECONDS = 3;

/** Sounds a person makes with their own voice and body, as heard on their own recording. */
export const VOICE_SOUNDS = new Set([
  "Shout",
  "Bellow",
  "Whoop",
  "Yell",
  "Screaming",
  "Whispering",
  "Laughter",
  "Giggle",
  "Snicker",
  "Belly laugh",
  "Chuckle, chortle",
  "Crying, sobbing",
  "Whimper",
  "Wail, moan",
  "Sigh",
  "Humming",
  "Groan",
  "Grunt",
  "Whistling",
  "Breathing",
  "Wheeze",
  "Snoring",
  "Gasp",
  "Pant",
  "Snort",
  "Cough",
  "Throat clearing",
  "Sneeze",
  "Sniff",
  "Chewing, mastication",
  "Biting",
  "Gargling",
  "Stomach rumble",
  "Burping, eructation",
  "Hiccup",
  "Fart",
]);
export const LAUGHTER = new Set(["Laughter", "Giggle", "Snicker", "Belly laugh", "Chuckle, chortle"]);
/**
 * Laughter, pooled: the model splits a short laugh under talk across its kinds (giggle .28,
 * laughter .18, snicker .09), each too low to name alone, though together they say "a laugh".
 * Window by window, the kinds count as the chance that any of them is there, and the moment is
 * named by the kind that scored highest. (Crying, whimper and moan aren't pooled: they say
 * different things, and a yawn scores across all three.)
 */
const FAMILIES = [LAUGHTER];

/** Names too broad to tell anyone anything, or that are the talk itself. */
const SKIP = new Set([
  "Musical instrument",
  "Silence",
  "Sound effect",
  "Noise",
  "Environmental noise",
  "Static",
  "Inside, small room",
  "Inside, large room or hall",
  "Outside, urban or manmade",
  "Outside, rural or natural",
  "Hubbub, speech noise, speech babble",
  "Animal",
  "Domestic animals, pets",
  "Vehicle",
  "Mechanisms",
  "Liquid",
  "Wood",
  "Glass",
  "Domestic sounds, home sounds",
]);

export type Sureness = "sure" | "likely" | "unsure";

export interface Moment {
  /** Seconds into the file. */
  start: number;
  end: number;
  /** The likeliest name first, and a second when it's close; each with the model's score (0 to 1). */
  labels: { label: string; score: number }[];
  sure: Sureness;
  /** From the person's own voice and body, or the room around them. */
  from: "voice" | "room";
}

interface Run {
  label: number;
  from: Moment["from"];
  a: number;
  b: number;
  peak: number;
  /** The window where it peaks. */
  top: number;
}

const round = (v: number, places: number) => Math.round(v * 10 ** places) / 10 ** places;

/** One label is a kind of the other (giggle and laughter): the same sound named more or less closely. */
const related = (labels: Label[], x: number, y: number) => x === y || labels[x]!.ancestors.includes(y) || labels[y]!.ancestors.includes(x);

/** How much of the shorter of two window ranges they share. */
function overlap(r: Run, s: Run): number {
  const shared = Math.min(r.b, s.b) - Math.max(r.a, s.a) + 1;
  return shared <= 0 ? 0 : shared / Math.min(r.b - r.a + 1, s.b - s.a + 1);
}

/** How sure, from the best score, the next name's, and whether it was heard in more than one window. */
export function sureness(score: number, next: number, brief = false): Sureness {
  // Scores come as 32-bit floats (0.7 is 0.69999...): judge them as shown, to two places.
  const best = round(score, 2);
  if (best >= SURE && next < best * 0.5) return "sure";
  // A sound in a single window (a bump, a breath) needs a clearer score to be called likely.
  if (best >= (brief ? 0.6 : LIKELY) && next < best * 0.75) return "likely";
  return "unsure";
}

/** The moments in per-window scores, in time order. `hop` and `window` are the windows' spacing and length in seconds. */
export function findMoments(scores: Float32Array[], labels: Label[], timing: { window: number; hop: number }, duration: number): Moment[] {
  const runs: Run[] = [];
  // A sound heard again within a few seconds is the same one going on (rain, a kettle, music).
  const join = Math.max(2, Math.ceil(JOIN_SECONDS / timing.hop));
  const families = FAMILIES.map((f) => labels.flatMap((l, i) => (f.has(l.name) ? [i] : [])));
  const inFamily = new Set(families.flat());
  const track = (i: number, from: Moment["from"], score: (row: Float32Array) => number, name: (a: number, b: number) => number) => {
    let open: Run | null = null;
    const close = () => {
      if (open && open.peak >= NAMED) runs.push({ ...open, label: name(open.a, open.b) });
    };
    scores.forEach((row, w) => {
      const v = score(row);
      if (v >= PRESENT) {
        // Join runs split by a single quiet window.
        if (open && w - open.b <= join) {
          open.b = w;
          if (v > open.peak) ((open.peak = v), (open.top = w));
        } else {
          close();
          open = { label: i, from, a: w, b: w, peak: v, top: w };
        }
      }
    });
    close();
  };
  labels.forEach((l, i) => {
    const room = l.kind === "sound" ? l.group !== "Channel, environment and background" : l.kind === "music" || l.kind === "instrument";
    if (SKIP.has(l.name) || !room || inFamily.has(i)) return;
    track(i, VOICE_SOUNDS.has(l.name) ? "voice" : "room", (row) => row[i]!, () => i);
  });
  // A family, pooled: 1 - (1 - a)(1 - b)..., named by the kind with the most score over the run.
  for (const members of families) {
    if (!members.length) continue;
    const pooled = (row: Float32Array) => 1 - members.reduce((n, i) => n * (1 - row[i]!), 1);
    const best = (a: number, b: number) => {
      const total = (i: number) => scores.slice(a, b + 1).reduce((n, row) => n + row[i]!, 0);
      return members.reduce((m, i) => (total(i) > total(m) ? i : m), members[0]!);
    };
    track(members[0]!, "voice", pooled, best);
  }
  runs.sort((x, y) => y.peak - x.peak);

  // Strongest first: a run joins a moment on the same side that it overlaps and peaks with, as
  // another name for the same sound. A sound peaking elsewhere (the dog after the cat) is its own.
  // A closer or broader name for the moment's sound (trickle for pour) a few seconds on extends it.
  const near = Math.max(1, Math.ceil(1 / timing.hop));
  const groups: { top: Run; a: number; b: number; others: Run[] }[] = [];
  for (const r of runs) {
    const home = groups.find((g) => {
      if (g.top.from !== r.from) return false;
      if (related(labels, g.top.label, r.label)) return r.a <= g.b + join && r.b >= g.a - join;
      return overlap(g.top, r) >= 0.5 && Math.abs(g.top.top - r.top) <= near;
    });
    if (!home) {
      groups.push({ top: r, a: r.a, b: r.b, others: [] });
      continue;
    }
    if (related(labels, home.top.label, r.label)) {
      home.a = Math.min(home.a, r.a);
      home.b = Math.max(home.b, r.b);
    } else if (!home.others.some((o) => related(labels, o.label, r.label))) home.others.push(r);
  }

  const at = (w: number) => round(w * timing.hop, 1);
  const end = (w: number) => round(Math.min(w * timing.hop + timing.window, duration), 1);
  return groups
    .slice(0, MAX_MOMENTS)
    .map(({ top, a, b, others }) => {
      const next = others[0]?.peak ?? 0;
      const sure = sureness(top.peak, next, top.a === top.b);
      const names = [{ label: labels[top.label]!.name, score: round(top.peak, 2) }];
      if (others[0] && sure !== "sure" && next >= top.peak * 0.5) names.push({ label: labels[others[0].label]!.name, score: round(next, 2) });
      return { start: at(a), end: end(b), labels: names, sure, from: top.from };
    })
    .sort((x, y) => x.start - y.start || x.from.localeCompare(y.from));
}
