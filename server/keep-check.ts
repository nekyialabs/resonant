import crypto from "node:crypto";
import { Invalid, text, type By } from "./home.js";
import { SCALE_KINDS, PET_EVENTS, type CareKind, type Side, type Stamp } from "./keep-types.js";

// Keep's small helpers: days and times in this machine's time zone, the checks a value passes
// before it's written, the checks a record from an export passes, and how a greeting is matched.

// ── Days and times in this machine's time zone ──

export function zone(): string {
  return process.env.RESONANT_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export function localParts(d: Date, tz = zone()): { day: string; time: string } {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

export const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** 0 Sunday … 6 Saturday. */
export const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();
export const mondayOf = (day: string) => addDays(day, -((weekday(day) + 6) % 7));
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

export function isDay(v: unknown, what: string): string {
  if (typeof v !== "string" || !DAY.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) throw new Invalid(`${what} must be a date like 2026-11-27.`);
  return v;
}
export function isTime(v: unknown, what: string): string {
  if (typeof v !== "string" || !TIME.test(v)) throw new Invalid(`${what} must be a time like 08:30.`);
  return v;
}
export function oneOf<T extends string>(list: readonly T[], v: unknown, what: string): T {
  if (typeof v === "string" && (list as readonly string[]).includes(v)) return v as T;
  throw new Invalid(`${what} must be one of: ${list.join(", ")}.`);
}
export function scale(v: unknown, what: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 5) throw new Invalid(`${what} is a whole number from 1 to 5.`);
  return n;
}
export const optText = (v: unknown, max: number, what: string) => (v === undefined || v === null || (typeof v === "string" && !v.trim()) ? null : text(v, max, what));
export const sideOf = (by: By): Side => (by.kind === "you" ? "you" : "agent");

/** The number a care entry carries: water in glasses (1 unless said), sleep in hours or null, 1 to 5 for energy, wellbeing and mood. Other kinds carry none. */
export function careValue(kind: CareKind, v: unknown): number | null {
  if ((SCALE_KINDS as readonly string[]).includes(kind)) return scale(v, `The ${kind}`);
  if (kind === "water") {
    const n = v === undefined || v === null ? 1 : Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 20) throw new Invalid("Water is a number of glasses, 1 to 20.");
    return n;
  }
  if (kind === "sleep" && v !== undefined && v !== null) {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > 24) throw new Invalid("Sleep is hours, 0 to 24.");
    return Math.round(n * 4) / 4;
  }
  return null;
}

/** A pet event's weight in kilograms; a weigh-in needs one. */
export function petWeight(kind: (typeof PET_EVENTS)[number], v: unknown): number | null {
  let weightKg: number | null = null;
  if (v !== undefined && v !== null && v !== "") {
    weightKg = Number(v);
    if (!Number.isFinite(weightKg) || weightKg <= 0 || weightKg > 200) throw new Invalid("Weight is in kilograms.");
  }
  if (kind === "weight" && weightKg === null) throw new Invalid("A weigh-in needs the weight.");
  return weightKg;
}

export const COLOUR = /^#[0-9a-f]{6}$/i;

/** A colouring page's drawing: one <svg>…</svg>, 200 KB at most. */
export function pageSvg(v: unknown): string {
  const svg = typeof v === "string" ? v.trim() : "";
  if (!/^<svg[\s>]/i.test(svg) || !/<\/svg>$/i.test(svg)) throw new Invalid("A colouring page is one <svg>…</svg> drawing.");
  if (svg.length > 200_000) throw new Invalid("That drawing is too big (200 KB at most).");
  return svg;
}

// ── Checking records that come in from an export ──
// The same checks the write methods make, for a record that already says who and when.

export type Rec = Record<string, unknown>;
export type Check = (r: Rec) => Rec;

export const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;
export function isAt(v: unknown, what = "When it was written"): string {
  if (typeof v !== "string" || !ISO.test(v) || Number.isNaN(Date.parse(v))) throw new Invalid(`${what} must be a time like 2026-11-27T09:00:00.000Z.`);
  return v;
}
export function isBy(v: unknown, what = "Who wrote it"): By {
  const o = v as Rec | null;
  if (o && typeof o === "object") {
    if (o.kind === "you") return { kind: "you" };
    if (o.kind === "claude" && (o.sessionId === undefined || o.sessionId === null || typeof o.sessionId === "string"))
      return { kind: "claude", sessionId: (o.sessionId as string | undefined) ?? null };
  }
  throw new Invalid(`${what} must be { "kind": "you" } or { "kind": "claude", "sessionId": … }.`);
}
export function isStamp(v: unknown, what: string): Stamp & Rec {
  if (!v || typeof v !== "object") throw new Invalid(`${what} must say who and when.`);
  const o = v as Rec;
  return { ...o, by: isBy(o.by, `${what}: who`), at: isAt(o.at, `${what}: when`) };
}
/** A mark that may be absent (null, or left out). */
export const optStamp = (v: unknown, what: string) => (v === undefined || v === null ? v : isStamp(v, what));
export function listOf(v: unknown, what: string): unknown[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new Invalid(`${what} must be a list.`);
  return v;
}
/** Older versions: each with who and when, and a value checked by `value`. */
export function wasList(v: unknown, value: (x: unknown) => unknown): Rec[] {
  return listOf(v, "Its older versions (was)").map((w) => {
    const st = isStamp(w, "An older version");
    return { ...st, value: value(st.value) };
  });
}
export const wasText = (x: unknown) => {
  if (typeof x !== "string") throw new Invalid("An older wording must be text.");
  return x;
};
export const wasShape = (x: unknown) => {
  if (!x || typeof x !== "object") throw new Invalid("An older version must be the record's fields as they were.");
  return x;
};
export const intIn = (v: unknown, lo: number, hi: number, what: string) => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < lo || v > hi) throw new Invalid(`${what} must be a whole number from ${lo} to ${hi}.`);
  return v;
};
export const VALUED: readonly CareKind[] = [...SCALE_KINDS, "water", "sleep"];

/** One-a-day records: a second one for the same key is left out of an import, and said so. */
export const ONE_A_DAY: Record<string, { key: (r: Rec) => string | null; what: (r: Rec) => string }> = {
  "routines.marks": { key: (r) => (r.removed ? null : `${r.routineId} ${r.day}`), what: (r) => `a mark for that routine on ${r.day}` },
  "doors.ticks": { key: (r) => (r.removed ? null : `${r.doorId} ${r.day}`), what: (r) => `a tick for that door on ${r.day}` },
  "pairs.words": {
    key: (r) => `${r.day} ${r.kind} ${r.side}`,
    what: (r) => `${r.side === "you" ? "your" : "the agent's"} ${r.kind === "win" ? "win" : "true thing"} for ${r.day}`,
  },
  "cycle.days": { key: (r) => String(r.day), what: (r) => `a cycle log for ${r.day}` },
  "cycle.periods": { key: (r) => (r.removed ? null : String(r.start)), what: (r) => `a period starting ${r.start}` },
  "today.wants": { key: (r) => `${r.day} ${r.side}`, what: (r) => `${r.side === "you" ? "your" : "the agent's"} want for ${r.day}` },
  "weekly.weeks": { key: (r) => String(r.week), what: (r) => `a question for the week of ${r.week}` },
};

export const newId = () => crypto.randomUUID().slice(0, 8);

// ── Greetings ──

/** Lower case, accents and punctuation gone, one space between words: how a greeting is compared. */
export function plainWords(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** A door's greeting as the ways of saying it, split at commas. */
export function greetingPhrases(greeting: string): string[] {
  return greeting.split(",").map(plainWords).filter(Boolean);
}

/** Whether a message opens with one of the greeting's phrases, as whole words ("morning" doesn't match "mornings"). */
export function greets(greeting: string, message: string): boolean {
  const said = plainWords(message);
  return greetingPhrases(greeting).some((p) => said === p || said.startsWith(`${p} `));
}
