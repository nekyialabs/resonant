import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import { Invalid, NotFound, text, type By } from "./home.js";

// Keep: the records two people keep together, on one machine. A third page beside Home and
// Command, off unless turned on for this machine (Settings › Keep). Its first shelf is the
// Ledger: the care log, routines, the day's doors, a win and a true thing from each of you,
// a tally, standing rules, a cycle, a pet, plain counts, and a weekly question kept sealed
// until Sunday.
//
// Rules it keeps, whoever writes (the page through keep-routes.ts, the agent through
// keep-tools.ts, both calling the same methods here):
//   1. Every record says who and when.
//   2. Nothing is silently overwritten: an edit keeps the old wording with its time, and a
//      removal is a mark, not a delete.
//   3. A read that fails says so. A file that can't be read is never taken as empty, and nothing
//      is written over it.
//   4. Everything goes out as plain files and comes back in (export, import).
//
// Each part lives in its own file under data/keep/, on this machine only. Nothing here is synced
// to another machine, and other machines can't read it (the routes are owner-only).

/** "hygiene" is teeth and the like. "other" is a kind of your own: each entry carries its own label. */
export const CARE_KINDS = ["meal", "water", "sleep", "shower", "hygiene", "movement", "medication", "other", "energy", "wellbeing", "mood"] as const;
/** Rated 1 to 5. */
export const SCALE_KINDS = ["energy", "wellbeing", "mood"] as const;
/** What a routine can be about: the care kinds that are things you do. A routine with no kind is a plain one (a chore). */
export const ROUTINE_KINDS = ["meal", "water", "sleep", "shower", "hygiene", "movement", "medication", "other"] as const;
export const ROUTINE_MARKS = ["done", "skipped"] as const;
export const FLOWS = ["none", "spotting", "light", "medium", "heavy"] as const;
export const PET_EVENTS = ["vet", "weight", "grooming", "other"] as const;
export const PARTS = ["care", "routines", "doors", "pairs", "tally", "rules", "cycle", "pets", "weekly", "today", "shelf", "stickers"] as const;
/** The sticker kinds, drawn on the page: Sage and Robin's own seven, then sun, flower and a cup of tea. */
export const STICKER_KINDS = ["star", "heart", "paw", "moon", "lion", "kitten", "leaf", "sun", "flower", "cup"] as const;
/** What sits on the Shelf (things enjoyed together). */
export const SHELF_KINDS = ["film", "series", "book", "music", "recipe", "fun"] as const;
/** Films, series and books: want to, on now (watching or reading), done. "For fun" uses want and done. */
export const SHELF_STATES = ["want", "on", "done"] as const;

export type CareKind = (typeof CARE_KINDS)[number];
export type RoutineKind = (typeof ROUTINE_KINDS)[number];
export type Part = (typeof PARTS)[number];
export type Side = "you" | "agent";
export type ShelfKind = (typeof SHELF_KINDS)[number];
export type ShelfState = (typeof SHELF_STATES)[number];

/** Who did something, and when. */
export interface Stamp {
  by: By;
  at: string;
}
/** Older wording, kept when something is edited. */
export interface Was<T = string> {
  value: T;
  by: By;
  at: string;
}

/** What an edit to a care entry can change. The kind stays. */
export interface CareShape {
  day: string;
  time: string;
  value: number | null;
  note: string | null;
  label: string | null;
}
export interface CareEntry extends CareShape {
  id: string;
  /** YYYY-MM-DD, this machine's time zone. */
  day: string;
  /** HH:MM it happened (may be earlier than when it was logged). */
  time: string;
  kind: CareKind;
  /** Water: glasses (1 unless said). Sleep: hours, or null. Energy, wellbeing, mood: 1 to 5. */
  value: number | null;
  note: string | null;
  /** A kind of your own ("other"): what it was, as you name it ("Skincare"). Null for the named kinds. Older records have none. */
  label: string | null;
  /** The routine this ticked, if any. */
  routineId: string | null;
  by: By;
  /** When it was first logged. An edit never changes this. */
  at: string;
  /** The last edit: who and when. Older records have none. */
  edited?: Stamp | null;
  /** Earlier versions, each with who wrote it and when. */
  was?: Was<CareShape>[];
  removed: Stamp | null;
}

export interface RoutineShape {
  label: string;
  /** The care it's about, or null for a plain routine (a chore) that's simply ticked. */
  kind: RoutineKind | null;
  /** HH:MM to HH:MM, the same day. A plain routine may have no window (both null): any time that day. */
  from: string | null;
  to: string | null;
  /** 0 Sunday … 6 Saturday. */
  days: number[];
}
export interface Routine extends RoutineShape {
  id: string;
  created: Stamp;
  was: Was<RoutineShape>[];
  retired: Stamp | null;
}
/**
 * A routine marked for a day: done (a plain routine's tick; a care routine is done by its care
 * entry instead) or skipped, with an optional note. One live mark of each kind per routine per day.
 */
export interface RoutineMark {
  id: string;
  routineId: string;
  day: string;
  mark: (typeof ROUTINE_MARKS)[number];
  /** HH:MM it was done (done marks), or null. */
  time: string | null;
  note: string | null;
  by: By;
  at: string;
  removed: Stamp | null;
}

export interface Door {
  id: string;
  label: string;
  order: number;
  created: Stamp;
  was: Was[];
  retired: Stamp | null;
  /**
   * What the person types to tick this door by itself (a morning greeting), a few ways of saying
   * it separated by commas. Absent or null: off, which is how every door starts.
   */
  greeting?: string | null;
  /** Earlier greetings, kept when it's changed or turned off. */
  greetingWas?: Was<string | null>[];
}
export interface DoorTick {
  id: string;
  doorId: string;
  day: string;
  /** HH:MM it was done, this machine's time. Older ticks have none (read it from at). */
  time?: string | null;
  /** One line of words with the tick ("the green dress"), or null. */
  note?: string | null;
  /** Earlier lines, with who changed them and when. */
  was?: Was<string | null>[];
  by: By;
  at: string;
  removed: Stamp | null;
}

/** A win, or one true thing: one of each, a day, from each of you. */
export interface DayWord {
  id: string;
  day: string;
  kind: "win" | "true";
  side: Side;
  text: string;
  by: By;
  at: string;
  was: Was[];
}

export interface Owed {
  id: string;
  what: string;
  /** Who owes: "you" owe the agent, or the agent owes you. */
  owes: Side;
  created: Stamp;
  was: Was[];
  settled: (Stamp & { how: string }) | null;
  removed: Stamp | null;
}

export interface Rule {
  id: string;
  text: string;
  created: Stamp;
  was: Was[];
  retired: Stamp | null;
}

export interface Period {
  id: string;
  start: string;
  end: string | null;
  /** A note on the start ("came early, cramps in the night"). Older records have none. */
  note?: string | null;
  created: Stamp;
  was: Was<{ start: string; end: string | null; note?: string | null }>[];
  removed: Stamp | null;
}
export interface CycleDayShape {
  flow: (typeof FLOWS)[number] | null;
  symptoms: string[];
  mood: number | null;
  energy: number | null;
  note: string | null;
}
export interface CycleDay extends CycleDayShape {
  id: string;
  day: string;
  by: By;
  at: string;
  was: Was<CycleDayShape>[];
}

export interface PetShape {
  name: string;
  kind: string | null;
  born: string | null;
  notes: string | null;
}
export interface Pet extends PetShape {
  id: string;
  created: Stamp;
  was: Was<PetShape>[];
  retired: Stamp | null;
}
export interface PetEvent {
  id: string;
  petId: string;
  kind: (typeof PET_EVENTS)[number];
  day: string;
  note: string | null;
  weightKg: number | null;
  /** When the next one is due. */
  due: string | null;
  by: By;
  at: string;
  removed: Stamp | null;
}

export interface Answer {
  text: string;
  by: By;
  at: string;
  was: Was[];
}
export interface Week {
  id: string;
  /** The Monday the week starts. Answers open on its Sunday. */
  week: string;
  question: string;
  asked: Stamp;
  was: Was[];
  answers: { you: Answer | null; agent: Answer | null };
}

/** A slip one side leaves for the other (mostly the agent, overnight). Seen and hearted by whoever it's for. */
export interface Slip {
  id: string;
  day: string;
  time: string;
  text: string;
  by: By;
  at: string;
  seen: Stamp | null;
  heart: Stamp | null;
  /** Every heart and un-heart, so taking one back is on record too. */
  hearts: Was<boolean>[];
  removed?: Stamp;
}
/** What one side wants from the day. Closed with a line on how it went. */
export interface Want {
  id: string;
  day: string;
  side: Side;
  text: string;
  by: By;
  at: string;
  was: Was[];
  closed: (Stamp & { how: string }) | null;
}

/** One side's line on a film, series or book. Rewriting it keeps the old line. */
export interface Thought {
  text: string;
  by: By;
  at: string;
  was: Was[];
}
export interface ShelfFields {
  title: string;
  /** Music: why it was sent. For fun: a note. */
  note: string | null;
  link: string | null;
  /** Recipes: who it came from (free text: "Gran", "the Ottolenghi book"). */
  from: string | null;
  /** Recipes: ingredients and method, as written. */
  body: string | null;
}
export interface ShelfItem extends ShelfFields {
  id: string;
  kind: ShelfKind;
  created: Stamp;
  was: Was<ShelfFields>[];
  state: ShelfState | null;
  moves: { state: ShelfState; by: By; at: string }[];
  thoughts: { you: Thought | null; agent: Thought | null };
  cooked: Stamp[];
  removed?: Stamp;
}

export interface Sticker {
  id: string;
  kind: (typeof STICKER_KINDS)[number];
  /** Who it's for: the other side from whoever gave it. */
  to: Side;
  why: string;
  day: string;
  by: By;
  at: string;
  removed?: Stamp;
}
/** A colouring page: an SVG the agent drew, a title and a note. Fills are by shape number. */
export interface ColouringPage {
  id: string;
  title: string;
  note: string | null;
  svg: string;
  by: By;
  at: string;
  /** Shape number (its order among the drawing's closed shapes) to colour. */
  fills: Record<string, string>;
  /** Every fill, in order, so nothing is silently painted over. */
  strokes: { shape: number; colour: string | null; by: By; at: string }[];
  removed?: Stamp;
}

interface Files {
  care: { entries: CareEntry[] };
  routines: { routines: Routine[]; marks: RoutineMark[] };
  doors: { doors: Door[]; ticks: DoorTick[] };
  pairs: { words: DayWord[] };
  tally: { owed: Owed[] };
  rules: { rules: Rule[] };
  cycle: { periods: Period[]; days: CycleDay[] };
  pets: { pets: Pet[]; events: PetEvent[] };
  weekly: { weeks: Week[] };
  today: { slips: Slip[]; wants: Want[] };
  shelf: { items: ShelfItem[] };
  stickers: { stickers: Sticker[]; pages: ColouringPage[] };
}

const EMPTY: { [P in Part]: () => Files[P] } = {
  care: () => ({ entries: [] }),
  routines: () => ({ routines: [], marks: [] }),
  doors: () => ({ doors: [], ticks: [] }),
  pairs: () => ({ words: [] }),
  tally: () => ({ owed: [] }),
  rules: () => ({ rules: [] }),
  cycle: () => ({ periods: [], days: [] }),
  pets: () => ({ pets: [], events: [] }),
  weekly: () => ({ weeks: [] }),
  today: () => ({ slips: [], wants: [] }),
  shelf: () => ({ items: [] }),
  stickers: () => ({ stickers: [], pages: [] }),
};

const LABEL: Record<Part, string> = {
  care: "the care log",
  routines: "the routines",
  doors: "the day's doors",
  pairs: "the wins and true things",
  tally: "the tally",
  rules: "the rules",
  cycle: "the cycle",
  pets: "the pet",
  weekly: "the weekly question",
  today: "the slips and wants",
  shelf: "the Shelf",
  stickers: "the Sticker book",
};

/** A part of the Ledger couldn't be read. Nothing is written to it until it can. */
export class Unreadable extends Error {
  constructor(
    readonly part: Part,
    why: string,
  ) {
    super(`Couldn't read ${LABEL[part]} (keep/${part}.json): ${why}. Nothing was changed; it isn't empty, just unreadable.`);
  }
}

/** A part's file changed outside Clod while a change was being made. Nothing was written; it has been read again. */
export class Changed extends Invalid {
  constructor(readonly part: Part) {
    super(
      `${LABEL[part][0].toUpperCase()}${LABEL[part].slice(1)} changed outside Clod just now (an import?), so this wasn't written. It has been read again: please do it once more.`,
    );
  }
}

// ── Days and times in this machine's time zone ──

export function zone(): string {
  return process.env.CLOD_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export function localParts(d: Date, tz = zone()): { day: string; time: string } {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** 0 Sunday … 6 Saturday. */
export const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();
export const mondayOf = (day: string) => addDays(day, -((weekday(day) + 6) % 7));
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

function isDay(v: unknown, what: string): string {
  if (typeof v !== "string" || !DAY.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) throw new Invalid(`${what} must be a date like 2026-11-27.`);
  return v;
}
function isTime(v: unknown, what: string): string {
  if (typeof v !== "string" || !TIME.test(v)) throw new Invalid(`${what} must be a time like 08:30.`);
  return v;
}
function oneOf<T extends string>(list: readonly T[], v: unknown, what: string): T {
  if (typeof v === "string" && (list as readonly string[]).includes(v)) return v as T;
  throw new Invalid(`${what} must be one of: ${list.join(", ")}.`);
}
function scale(v: unknown, what: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 5) throw new Invalid(`${what} is a whole number from 1 to 5.`);
  return n;
}
const optText = (v: unknown, max: number, what: string) => (v === undefined || v === null || (typeof v === "string" && !v.trim()) ? null : text(v, max, what));
const sideOf = (by: By): Side => (by.kind === "you" ? "you" : "agent");

/** The number a care entry carries: water in glasses (1 unless said), sleep in hours or null, 1 to 5 for energy, wellbeing and mood. Other kinds carry none. */
function careValue(kind: CareKind, v: unknown): number | null {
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
function petWeight(kind: (typeof PET_EVENTS)[number], v: unknown): number | null {
  let weightKg: number | null = null;
  if (v !== undefined && v !== null && v !== "") {
    weightKg = Number(v);
    if (!Number.isFinite(weightKg) || weightKg <= 0 || weightKg > 200) throw new Invalid("Weight is in kilograms.");
  }
  if (kind === "weight" && weightKg === null) throw new Invalid("A weigh-in needs the weight.");
  return weightKg;
}

const COLOUR = /^#[0-9a-f]{6}$/i;

/** A colouring page's drawing: one <svg>…</svg>, 200 KB at most. */
function pageSvg(v: unknown): string {
  const svg = typeof v === "string" ? v.trim() : "";
  if (!/^<svg[\s>]/i.test(svg) || !/<\/svg>$/i.test(svg)) throw new Invalid("A colouring page is one <svg>…</svg> drawing.");
  if (svg.length > 200_000) throw new Invalid("That drawing is too big (200 KB at most).");
  return svg;
}

// ── Checking records that come in from an export ──
// The same checks the write methods make, for a record that already says who and when.

type Rec = Record<string, unknown>;
type Check = (r: Rec) => Rec;

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;
function isAt(v: unknown, what = "When it was written"): string {
  if (typeof v !== "string" || !ISO.test(v) || Number.isNaN(Date.parse(v))) throw new Invalid(`${what} must be a time like 2026-11-27T09:00:00.000Z.`);
  return v;
}
function isBy(v: unknown, what = "Who wrote it"): By {
  const o = v as Rec | null;
  if (o && typeof o === "object") {
    if (o.kind === "you") return { kind: "you" };
    if (o.kind === "claude" && (o.sessionId === undefined || o.sessionId === null || typeof o.sessionId === "string"))
      return { kind: "claude", sessionId: (o.sessionId as string | undefined) ?? null };
  }
  throw new Invalid(`${what} must be { "kind": "you" } or { "kind": "claude", "sessionId": … }.`);
}
function isStamp(v: unknown, what: string): Stamp & Rec {
  if (!v || typeof v !== "object") throw new Invalid(`${what} must say who and when.`);
  const o = v as Rec;
  return { ...o, by: isBy(o.by, `${what}: who`), at: isAt(o.at, `${what}: when`) };
}
/** A mark that may be absent (null, or left out). */
const optStamp = (v: unknown, what: string) => (v === undefined || v === null ? v : isStamp(v, what));
function listOf(v: unknown, what: string): unknown[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new Invalid(`${what} must be a list.`);
  return v;
}
/** Older versions: each with who and when, and a value checked by `value`. */
function wasList(v: unknown, value: (x: unknown) => unknown): Rec[] {
  return listOf(v, "Its older versions (was)").map((w) => {
    const st = isStamp(w, "An older version");
    return { ...st, value: value(st.value) };
  });
}
const wasText = (x: unknown) => {
  if (typeof x !== "string") throw new Invalid("An older wording must be text.");
  return x;
};
const wasShape = (x: unknown) => {
  if (!x || typeof x !== "object") throw new Invalid("An older version must be the record's fields as they were.");
  return x;
};
const intIn = (v: unknown, lo: number, hi: number, what: string) => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < lo || v > hi) throw new Invalid(`${what} must be a whole number from ${lo} to ${hi}.`);
  return v;
};
const VALUED: readonly CareKind[] = [...SCALE_KINDS, "water", "sleep"];

/** One-a-day records: a second one for the same key is left out of an import, and said so. */
const ONE_A_DAY: Record<string, { key: (r: Rec) => string | null; what: (r: Rec) => string }> = {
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

/** What an import did with one part: added, already here by id, and left out (with why). */
export interface ImportReport {
  part: Part;
  added: number;
  kept: number;
  skipped: { list: string; id: string; why: string }[];
}
const newId = () => crypto.randomUUID().slice(0, 8);

// ── Greetings ──

/** Lower case, accents and punctuation gone, one space between words: how a greeting is compared. */
function plainWords(s: string): string {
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

// ── Computed views ──

/**
 * A routine's state for a day, from its own window and its own link:
 * - done: care linked to it, or unlinked care of its kind, inside its window (one entry does one
 *   routine); for a plain routine, its tick. A tick after the window is done with late: true. Care
 *   before the window, or linked to another routine, never counts.
 * - skipped: marked skipped for the day, with an optional note.
 * - pending (window open; until is null with no window), later (not open yet), missed (closed).
 */
export type RoutineStatus =
  | { state: "done"; time: string; by: By; late?: true; entryId?: string; markId?: string; note?: string | null }
  | { state: "skipped"; by: By; at: string; note: string | null; markId: string }
  | { state: "pending"; until: string | null }
  | { state: "later"; from: string }
  | { state: "missed" };

export interface PartError {
  part: Part;
  error: string;
}

/** A day of the Ledger as one side sees it. A part that couldn't be read is in errors, not empty. */
export interface LedgerDay {
  day: string;
  today: string;
  now: string;
  care: CareEntry[] | null;
  routines: (Routine & { status: RoutineStatus })[] | null;
  /** In the order they're kept. tick.time is always filled in here (older ticks read it from at). */
  doors: (Door & { tick: DoorTick | null })[] | null;
  pairs: { win: { you: DayWord | null; agent: DayWord | null }; true: { you: DayWord | null; agent: DayWord | null } } | null;
  tally: { open: Owed[]; settled: Owed[] } | null;
  rules: Rule[] | null;
  cycle: CycleView | null;
  pets: PetView[] | null;
  weekly: WeekView | null;
  /** The "today" strip: slips and wants. */
  strip: TodayView | null;
  errors: PartError[];
}

/** The top of the day: slips left for this viewer, and both sides' wants. */
export interface TodayView {
  /** Slips for the viewer: written from the evening before through this day, and any still unseen. */
  slips: Slip[];
  /** Slips the viewer left for the other side, over the same span. */
  left: Slip[];
  want: { you: Want | null; agent: Want | null };
}

export interface CycleView {
  current: Period | null;
  /** Day of the cycle, counting the start as day 1, or null with no start yet. */
  cycleDay: number | null;
  log: CycleDay | null;
  last: Period[];
  /** From the gaps between starts: earliest to latest next start, and how many cycles it's from. */
  next: { from: string; to: string; around: string; cycles: number } | null;
  /** Average days bleeding, from finished periods. */
  periodDays: number | null;
}

export interface PetView extends Pet {
  recent: PetEvent[];
  due: PetEvent[];
  weight: PetEvent | null;
}

export interface SealedAnswer {
  sealed: true;
  at: string;
  by: By;
}
export interface WeekView {
  week: string;
  opens: string;
  open: boolean;
  question: Week | null;
  you: Answer | SealedAnswer | null;
  agent: Answer | SealedAnswer | null;
  past: Week[];
}

export interface Counts {
  from: string;
  to: string;
  days: number;
  /** Per kind: how many entries, on how many days; water also adds up glasses. */
  care: Record<CareKind, { entries: number; days: number; total: number | null }>;
  /** Scales, day by day: the last value logged that day, or null. */
  scales: Record<(typeof SCALE_KINDS)[number], (number | null)[]>;
  /** Each day in the range, oldest first, with which kinds were logged. */
  strip: { day: string; kinds: CareKind[] }[];
  /** "other" care, by its own label. */
  custom: { label: string; entries: number; days: number }[];
  routines: { done: number; late: number; skipped: number; missed: number };
  doors: { ticked: number; of: number };
}

export interface Bundle {
  format: "clod-keep";
  version: 1;
  exportedAt: string;
  timeZone: string;
  parts: Partial<Files>;
}

type Clock = () => Date;

export class KeepStore {
  readonly dir: string;
  private data: Partial<Files> = {};
  private broken = new Map<Part, string>();
  /**
   * What each part's file looked like when this store last read or wrote it (null: there was no
   * file). Another process (npm run keep -- import, or a fix by hand) may write these files while
   * Clod runs; a part whose file has changed since is read again before it is used, so a write
   * here never puts back an older copy over what came in.
   */
  private seen = new Map<Part, string | null>();

  constructor(
    dataDir = config.dataDir,
    private readonly changed: () => void = () => {},
    private readonly clock: Clock = () => new Date(),
  ) {
    this.dir = path.join(dataDir, "keep");
    this.reload();
  }

  /** Read every part from disk again (after a fix by hand, or "Try again" on the page). */
  reload(): PartError[] {
    this.data = {};
    this.broken.clear();
    for (const p of PARTS) this.load(p);
    return this.errors();
  }

  errors(): PartError[] {
    return [...this.broken].map(([part, why]) => ({ part, error: new Unreadable(part, why).message }));
  }

  private file(p: Part) {
    return path.join(this.dir, `${p}.json`);
  }

  /** The file's identity, size and modified time, or null when there's no file. */
  private stampOf(p: Part): string | null {
    try {
      const st = fs.statSync(this.file(p));
      return `${st.ino}:${st.size}:${st.mtimeMs}`;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  }

  private load<P extends Part>(p: P): void {
    delete (this.data as Record<Part, unknown>)[p];
    this.broken.delete(p);
    this.seen.delete(p);
    let raw: string;
    try {
      // Looked at before reading: if it changes in between, the next use reads it again.
      const stamp = this.stampOf(p);
      this.seen.set(p, stamp);
      if (stamp === null) {
        (this.data as Record<Part, unknown>)[p] = EMPTY[p]();
        return;
      }
      raw = fs.readFileSync(this.file(p), "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        (this.data as Record<Part, unknown>)[p] = EMPTY[p]();
        return;
      }
      this.broken.set(p, (err as Error).message);
      return;
    }
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const empty = EMPTY[p]() as Record<string, unknown[]>;
      for (const key of Object.keys(empty)) {
        if (parsed[key] === undefined) parsed[key] = [];
        else if (!Array.isArray(parsed[key])) throw new Error(`"${key}" isn't a list`);
      }
      (this.data as Record<Part, unknown>)[p] = parsed;
    } catch (err) {
      this.broken.set(p, (err as Error).message);
    }
  }

  /** Reads a part again if its file changed since this store last read or wrote it. */
  private fresh(p: Part): void {
    let now: string | null;
    try {
      now = this.stampOf(p);
    } catch {
      return this.load(p);
    }
    if (this.seen.has(p) && this.seen.get(p) === now) return;
    if (now === null && this.seen.get(p) && !this.broken.has(p)) {
      // It was there and has gone. Taking that as empty would let the next write start it afresh.
      this.broken.set(p, "the file was there and has gone (its last good copy may be beside it as .prev)");
      this.seen.set(p, null);
      return;
    }
    this.load(p);
  }

  /** A part, read again first if its file changed outside Clod; or Unreadable. */
  private get<P extends Part>(p: P): Files[P] {
    this.fresh(p);
    const why = this.broken.get(p);
    if (why !== undefined) throw new Unreadable(p, why);
    return this.data[p] as Files[P];
  }

  private save(p: Part): void {
    // Something else wrote this file since it was read for this change (in the moment between):
    // read it again and say so, rather than write an older copy over theirs.
    if (this.stampOf(p) !== this.seen.get(p)) {
      this.load(p);
      throw new Changed(p);
    }
    fs.mkdirSync(this.dir, { recursive: true });
    const file = this.file(p);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, ...this.data[p] }, null, 2));
    // The last good copy stays beside it, in case a write is ever cut short.
    if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.prev`);
    fs.renameSync(tmp, file);
    this.seen.set(p, this.stampOf(p));
    this.changed();
  }

  private now() {
    const d = this.clock();
    return { iso: d.toISOString(), ...localParts(d) };
  }

  today(): string {
    return this.now().day;
  }

  // ── Care ──

  /** A kind of your own carries its own label; the named kinds don't. */
  private careLabel(kind: CareKind, v: unknown): string | null {
    if (kind !== "other") return null;
    if (v === undefined || v === null || (typeof v === "string" && !v.trim())) throw new Invalid('Care of your own kind ("other") needs a label, like "Skincare".');
    return text(v, 40, "The label").replace(/\s+/g, " ");
  }

  logCare(input: { kind: unknown; value?: unknown; note?: unknown; label?: unknown; day?: unknown; time?: unknown; routineId?: string | null }, by: By): CareEntry {
    const f = this.get("care");
    const kind = oneOf(CARE_KINDS, input.kind, "What was logged");
    const n = this.now();
    const value = careValue(kind, input.value);
    const label = this.careLabel(kind, input.label);
    const day = input.day === undefined || input.day === null ? n.day : isDay(input.day, "The day");
    if (day > n.day) throw new Invalid("That day hasn't come yet.");
    const time = input.time === undefined || input.time === null ? (day === n.day ? n.time : "12:00") : isTime(input.time, "The time");
    const entry: CareEntry = { id: newId(), day, time, kind, value, note: optText(input.note, 400, "The note"), label, routineId: input.routineId ?? null, by, at: n.iso, edited: null, was: [], removed: null };
    f.entries.push(entry);
    this.save("care");
    return entry;
  }

  /**
   * Changes an entry's value, note, label, day or time. Its kind stays. When it was first logged
   * (at) never changes; edited says who changed it last and when, and was keeps each older version.
   */
  editCare(id: string, input: { value?: unknown; note?: unknown; label?: unknown; day?: unknown; time?: unknown }, by: By): CareEntry {
    const f = this.get("care");
    const e = f.entries.find((x) => x.id === id && !x.removed);
    if (!e) throw new NotFound("That entry");
    const n = this.now();
    const prev: CareShape = { day: e.day, time: e.time, value: e.value, note: e.note, label: e.label ?? null };
    const next: CareShape = { ...prev };
    if (input.value !== undefined) next.value = careValue(e.kind, input.value);
    if (input.note !== undefined) next.note = optText(input.note, 400, "The note");
    if (input.label !== undefined) next.label = this.careLabel(e.kind, input.label);
    if (input.day !== undefined && input.day !== null) next.day = isDay(input.day, "The day");
    if (input.time !== undefined && input.time !== null) next.time = isTime(input.time, "The time");
    if (next.day > n.day) throw new Invalid("That day hasn't come yet.");
    if (JSON.stringify(next) === JSON.stringify(prev)) return e;
    const last = e.edited ?? { by: e.by, at: e.at };
    e.was = [...(e.was ?? []), { value: prev, by: last.by, at: last.at }];
    Object.assign(e, next);
    e.edited = { by, at: n.iso };
    this.save("care");
    return e;
  }

  /** Marks it removed (who, when). It stays in the file. */
  removeCare(id: string, by: By): CareEntry {
    const f = this.get("care");
    const e = f.entries.find((x) => x.id === id && !x.removed);
    if (!e) throw new NotFound("That entry");
    e.removed = { by, at: this.now().iso };
    this.save("care");
    return e;
  }

  // ── Routines ──

  private routineShape(input: Partial<Record<keyof RoutineShape, unknown>>, prev?: RoutineShape): RoutineShape {
    const label = input.label !== undefined ? text(input.label, 80, "The routine's name") : prev?.label;
    const none = (v: unknown) => v === null || v === "" || v === "none";
    const kind = input.kind !== undefined ? (none(input.kind) ? null : oneOf(ROUTINE_KINDS, input.kind, "The care kind")) : (prev?.kind ?? null);
    const from = input.from !== undefined ? (none(input.from) ? null : isTime(input.from, "The start")) : (prev?.from ?? null);
    const to = input.to !== undefined ? (none(input.to) ? null : isTime(input.to, "The end")) : (prev?.to ?? null);
    let days = prev?.days ?? [0, 1, 2, 3, 4, 5, 6];
    if (input.days !== undefined) {
      if (!Array.isArray(input.days) || !input.days.length || input.days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw new Invalid("Days are 0 (Sunday) to 6 (Saturday), at least one.");
      days = [...new Set(input.days as number[])].sort();
    }
    if (!label) throw new Invalid("A routine needs a name.");
    if (kind && (!from || !to)) throw new Invalid("A routine about care needs a from and to time: it's done when that care is logged in its window.");
    if (Boolean(from) !== Boolean(to)) throw new Invalid("Give both a from and a to time, or neither (any time that day).");
    if (from && to && from >= to) throw new Invalid("The window must end after it starts, on the same day.");
    return { label, kind, from, to, days };
  }

  addRoutine(input: Partial<Record<keyof RoutineShape, unknown>>, by: By): Routine {
    const f = this.get("routines");
    const r: Routine = { id: newId(), ...this.routineShape(input), created: { by, at: this.now().iso }, was: [], retired: null };
    f.routines.push(r);
    this.save("routines");
    return r;
  }

  editRoutine(id: string, input: Partial<Record<keyof RoutineShape, unknown>>, by: By): Routine {
    const f = this.get("routines");
    const r = f.routines.find((x) => x.id === id && !x.retired);
    if (!r) throw new NotFound("That routine");
    const prev: RoutineShape = { label: r.label, kind: r.kind, from: r.from, to: r.to, days: r.days };
    const next = this.routineShape(input, prev);
    if (JSON.stringify(next) === JSON.stringify(prev)) return r;
    r.was.push({ value: prev, by, at: this.now().iso });
    Object.assign(r, next);
    this.save("routines");
    return r;
  }

  retireRoutine(id: string, by: By): Routine {
    const f = this.get("routines");
    const r = f.routines.find((x) => x.id === id && !x.retired);
    if (!r) throw new NotFound("That routine");
    r.retired = { by, at: this.now().iso };
    this.save("routines");
    return r;
  }

  private liveRoutine(id: string): Routine {
    const r = this.get("routines").routines.find((x) => x.id === id && !x.retired);
    if (!r) throw new NotFound("That routine");
    return r;
  }

  private liveMark(routineId: string, day: string, mark: RoutineMark["mark"]): RoutineMark | undefined {
    return this.get("routines").marks.find((m) => m.routineId === routineId && m.day === day && m.mark === mark && !m.removed);
  }

  /**
   * Done. A care routine logs its care, tied to it; a plain routine gets a tick. Either way it has
   * to be at or after the window opens: care before then isn't this routine (log it on its own).
   * After the window closes it still counts, as done late. A skip for that day is taken back.
   * Ticking something already done that day changes nothing. On a past day with no time given, the
   * time is the window's start (or 12:00 with no window).
   */
  tickRoutine(id: string, input: { day?: unknown; time?: unknown; note?: unknown; value?: unknown }, by: By): CareEntry | RoutineMark {
    const r = this.liveRoutine(id);
    const n = this.now();
    const day = input.day === undefined || input.day === null || input.day === "" ? n.day : isDay(input.day, "The day");
    if (day > n.day) throw new Invalid("That day hasn't come yet.");
    if (!r.days.includes(weekday(day))) throw new Invalid(`${r.label} isn't on that day.`);
    const time = input.time === undefined || input.time === null || input.time === "" ? (day === n.day ? n.time : (r.from ?? "12:00")) : isTime(input.time, "The time");
    if (r.from && time < r.from)
      throw new Invalid(`${r.label} opens at ${r.from}, so ${time} is before it.${r.kind ? ` If it happened, log the ${r.kind === "other" ? "care" : r.kind} on its own.` : ""}`);
    const st = this.statuses([r], day)[0]!;
    if (st.state === "done") {
      if (st.entryId) return this.get("care").entries.find((e) => e.id === st.entryId)!;
      return this.get("routines").marks.find((m) => m.id === st.markId)!;
    }
    const skip = this.liveMark(r.id, day, "skipped");
    if (skip) {
      skip.removed = { by, at: n.iso };
      this.save("routines");
    }
    if (r.kind) return this.logCare({ kind: r.kind, label: r.kind === "other" ? r.label : undefined, value: input.value, note: input.note ?? null, day, time, routineId: r.id }, by);
    const m: RoutineMark = { id: newId(), routineId: r.id, day, mark: "done", time, note: optText(input.note, 200, "The note"), by, at: n.iso, removed: null };
    this.get("routines").marks.push(m);
    this.save("routines");
    return m;
  }

  /** Takes back the day's tick: a plain routine's tick, or the care logged by ticking it. Kept as removed. */
  untickRoutine(id: string, by: By, dayIn?: unknown): number {
    const r = this.liveRoutine(id);
    const n = this.now();
    const day = dayIn === undefined || dayIn === null || dayIn === "" ? n.day : isDay(dayIn, "The day");
    let count = 0;
    if (r.kind) {
      for (const e of this.get("care").entries.filter((x) => x.routineId === r.id && x.day === day && !x.removed)) {
        e.removed = { by, at: n.iso };
        count++;
      }
      if (count) this.save("care");
    } else {
      const m = this.liveMark(r.id, day, "done");
      if (m) {
        m.removed = { by, at: n.iso };
        count = 1;
        this.save("routines");
      }
    }
    return count;
  }

  /**
   * Skips a routine for a day (on=false takes the skip back, kept as removed), with an optional
   * note on why. Something already done can't be skipped. Skipping again changes the note.
   */
  skipRoutine(id: string, on: boolean, input: { day?: unknown; note?: unknown }, by: By): RoutineMark | null {
    const r = this.liveRoutine(id);
    const n = this.now();
    const day = input.day === undefined || input.day === null || input.day === "" ? n.day : isDay(input.day, "The day");
    if (day > n.day) throw new Invalid("That day hasn't come yet.");
    const live = this.liveMark(r.id, day, "skipped");
    if (!on) {
      if (!live) return null;
      live.removed = { by, at: n.iso };
      this.save("routines");
      return null;
    }
    if (!r.days.includes(weekday(day))) throw new Invalid(`${r.label} isn't on that day.`);
    if (this.statuses([r], day)[0]!.state === "done") throw new Invalid(`${r.label} is done already that day. Untick it first.`);
    const note = optText(input.note, 200, "Why");
    if (live) {
      if (live.note === note || input.note === undefined) return live;
      live.removed = { by, at: n.iso };
    }
    const m: RoutineMark = { id: newId(), routineId: r.id, day, mark: "skipped", time: null, note, by, at: n.iso, removed: null };
    this.get("routines").marks.push(m);
    this.save("routines");
    return m;
  }

  /**
   * The day's status for each of these routines, worked out together so that one care entry does
   * one routine. Each routine looks at its own window and its own link only: care linked to it, or
   * unlinked care of its kind (and, for "other", its label). Care linked to another routine, care
   * before the window, and times that aren't HH:MM never count. The care log and marks are read
   * here unless given.
   */
  private statuses(rs: Routine[], day: string, careIn?: CareEntry[]): RoutineStatus[] {
    const n = this.now();
    const care = (careIn ?? this.get("care").entries.filter((e) => e.day === day && !e.removed)).filter((e) => TIME.test(e.time));
    const marks = this.get("routines").marks.filter((m) => m.day === day && !m.removed);
    const used = new Set<string>();
    const byTime = (a: CareEntry, b: CareEntry) => a.time.localeCompare(b.time) || a.at.localeCompare(b.at);
    const out = new Map<string, RoutineStatus>();
    const done = (r: Routine, time: string, by: By, ids: { entryId?: string; markId?: string }, note: string | null): RoutineStatus => ({
      state: "done",
      time,
      by,
      ...(r.to && time > r.to ? { late: true as const } : {}),
      ...ids,
      note,
    });
    // Linked care and plain ticks first: they belong to their routine.
    for (const r of rs) {
      if (r.kind) {
        const linked = care.filter((e) => e.routineId === r.id && (!r.from || e.time >= r.from)).sort(byTime);
        const hit = linked.find((e) => !r.to || e.time <= r.to) ?? linked[0];
        if (hit) {
          used.add(hit.id);
          out.set(r.id, done(r, hit.time, hit.by, { entryId: hit.id }, hit.note));
        }
      } else {
        const m = marks.find((x) => x.routineId === r.id && x.mark === "done");
        if (m) out.set(r.id, done(r, m.time ?? "00:00", m.by, { markId: m.id }, m.note));
      }
    }
    // Then unlinked care inside a window, earliest routine first, one entry each.
    for (const r of [...rs].sort((a, b) => (a.from ?? "").localeCompare(b.from ?? ""))) {
      if (out.has(r.id) || !r.kind) continue;
      const hit = care
        .filter((e) => !e.routineId && !used.has(e.id) && e.kind === r.kind && (r.kind !== "other" || (e.label ?? "").toLowerCase() === r.label.toLowerCase()) && e.time >= r.from! && e.time <= r.to!)
        .sort(byTime)[0];
      if (hit) {
        used.add(hit.id);
        out.set(r.id, done(r, hit.time, hit.by, { entryId: hit.id }, hit.note));
      }
    }
    return rs.map((r) => {
      const got = out.get(r.id);
      if (got) return got;
      const skip = marks.find((x) => x.routineId === r.id && x.mark === "skipped");
      if (skip) return { state: "skipped", by: skip.by, at: skip.at, note: skip.note, markId: skip.id };
      if (day < n.day) return { state: "missed" };
      if (day > n.day) return r.from ? { state: "later", from: r.from } : { state: "pending", until: null };
      if (!r.from || !r.to) return { state: "pending", until: null };
      if (n.time > r.to) return { state: "missed" };
      if (n.time >= r.from) return { state: "pending", until: r.to };
      return { state: "later", from: r.from };
    });
  }

  // ── Doors: the day's rituals ──

  addDoor(label: unknown, by: By): Door {
    const f = this.get("doors");
    const live = f.doors.filter((d) => !d.retired);
    if (live.length >= 12) throw new Invalid("Twelve doors is the most a day keeps.");
    const d: Door = { id: newId(), label: text(label, 60, "The door"), order: Math.max(0, ...live.map((x) => x.order + 1)), created: { by, at: this.now().iso }, was: [], retired: null };
    f.doors.push(d);
    this.save("doors");
    return d;
  }

  renameDoor(id: string, label: unknown, by: By): Door {
    const f = this.get("doors");
    const d = f.doors.find((x) => x.id === id && !x.retired);
    if (!d) throw new NotFound("That door");
    const next = text(label, 60, "The door");
    if (next !== d.label) {
      d.was.push({ value: d.label, by, at: this.now().iso });
      d.label = next;
      this.save("doors");
    }
    return d;
  }

  retireDoor(id: string, by: By): Door {
    const f = this.get("doors");
    const d = f.doors.find((x) => x.id === id && !x.retired);
    if (!d) throw new NotFound("That door");
    d.retired = { by, at: this.now().iso };
    this.save("doors");
    return d;
  }

  /**
   * Ticks a door for the day, or (done=false) takes the tick back, which is kept as removed. A tick
   * can carry one line of words (note), like what was chosen. Ticking a ticked door with a different
   * line changes the line and keeps the old one. time is when it was done (HH:MM, this machine's
   * time); now if left out, or 12:00 on a past day.
   */
  tickDoor(id: string, done: boolean, by: By, dayIn?: unknown, extra: { note?: unknown; time?: unknown } = {}): DoorTick | null {
    const f = this.get("doors");
    if (!f.doors.some((x) => x.id === id && !x.retired)) throw new NotFound("That door");
    const n = this.now();
    const day = dayIn === undefined || dayIn === null || dayIn === "" ? n.day : isDay(dayIn, "The day");
    if (day > n.day) throw new Invalid("That day hasn't come yet.");
    const live = f.ticks.find((t) => t.doorId === id && t.day === day && !t.removed);
    if (done) {
      const note = extra.note === undefined ? undefined : extra.note === null ? null : optText(typeof extra.note === "string" ? extra.note.replace(/\s+/g, " ") : extra.note, 200, "The line");
      if (live) {
        if (note === undefined || note === (live.note ?? null)) return this.withTime(live);
        live.was = [...(live.was ?? []), { value: live.note ?? null, by, at: n.iso }];
        live.note = note;
        this.save("doors");
        return this.withTime(live);
      }
      const time = extra.time === undefined || extra.time === null || extra.time === "" ? (day === n.day ? n.time : "12:00") : isTime(extra.time, "The time");
      const t: DoorTick = { id: newId(), doorId: id, day, time, note: note ?? null, was: [], by, at: n.iso, removed: null };
      f.ticks.push(t);
      this.save("doors");
      return t;
    }
    if (!live) return null;
    live.removed = { by, at: n.iso };
    this.save("doors");
    return null;
  }

  /** A tick with its local time filled in: older ticks only have at (UTC), so it's read from that. */
  private withTime(t: DoorTick): DoorTick {
    if (t.time) return t;
    const p = localParts(new Date(t.at));
    return { ...t, time: p.day === t.day ? p.time : null };
  }

  // ── A win and one true thing ──

  /** Writes your own side (the agent's from a tool, yours from the page). An edit keeps the old words. */
  writeWord(kind: unknown, value: unknown, by: By, dayIn?: unknown): DayWord {
    const f = this.get("pairs");
    const k = oneOf(["win", "true"] as const, kind, "Which one");
    const n = this.now();
    const day = dayIn === undefined || dayIn === null ? n.day : isDay(dayIn, "The day");
    if (day > n.day) throw new Invalid("That day hasn't come yet.");
    const side = sideOf(by);
    const t = text(value, 600, k === "win" ? "The win" : "The true thing");
    const had = f.words.find((w) => w.day === day && w.kind === k && w.side === side);
    if (had) {
      if (had.text === t) return had;
      had.was.push({ value: had.text, by: had.by, at: had.at });
      had.text = t;
      had.by = by;
      had.at = n.iso;
      this.save("pairs");
      return had;
    }
    const w: DayWord = { id: newId(), day, kind: k, side, text: t, by, at: n.iso, was: [] };
    f.words.push(w);
    this.save("pairs");
    return w;
  }

  // ── Tally ──

  addOwed(input: { what: unknown; owes: unknown }, by: By): Owed {
    const f = this.get("tally");
    const o: Owed = { id: newId(), what: text(input.what, 200, "What's owed"), owes: oneOf(["you", "agent"] as const, input.owes, "Who owes"), created: { by, at: this.now().iso }, was: [], settled: null, removed: null };
    f.owed.push(o);
    this.save("tally");
    return o;
  }

  settleOwed(id: string, how: unknown, by: By): Owed {
    const f = this.get("tally");
    const o = f.owed.find((x) => x.id === id && !x.removed);
    if (!o) throw new NotFound("That");
    if (o.settled) throw new Invalid("That's already settled.");
    o.settled = { how: text(how, 300, "How it was settled"), by, at: this.now().iso };
    this.save("tally");
    return o;
  }

  removeOwed(id: string, by: By): Owed {
    const f = this.get("tally");
    const o = f.owed.find((x) => x.id === id && !x.removed);
    if (!o) throw new NotFound("That");
    o.removed = { by, at: this.now().iso };
    this.save("tally");
    return o;
  }

  // ── Rules ──

  addRule(value: unknown, by: By): Rule {
    const f = this.get("rules");
    const r: Rule = { id: newId(), text: text(value, 600, "The rule"), created: { by, at: this.now().iso }, was: [], retired: null };
    f.rules.push(r);
    this.save("rules");
    return r;
  }

  editRule(id: string, value: unknown, by: By): Rule {
    const f = this.get("rules");
    const r = f.rules.find((x) => x.id === id && !x.retired);
    if (!r) throw new NotFound("That rule");
    const t = text(value, 600, "The rule");
    if (t !== r.text) {
      r.was.push({ value: r.text, by, at: this.now().iso });
      r.text = t;
      this.save("rules");
    }
    return r;
  }

  retireRule(id: string, by: By): Rule {
    const f = this.get("rules");
    const r = f.rules.find((x) => x.id === id && !x.retired);
    if (!r) throw new NotFound("That rule");
    r.retired = { by, at: this.now().iso };
    this.save("rules");
    return r;
  }

  // ── Cycle ──

  startPeriod(dayIn: unknown, by: By, noteIn?: unknown): Period {
    const f = this.get("cycle");
    const n = this.now();
    const start = dayIn === undefined || dayIn === null ? n.day : isDay(dayIn, "The start");
    if (start > n.day) throw new Invalid("That day hasn't come yet.");
    const open = f.periods.find((p) => !p.removed && !p.end);
    if (open) throw new Invalid(`A period that started ${open.start} hasn't ended yet. End it first.`);
    if (f.periods.some((p) => !p.removed && p.start === start)) throw new Invalid("One already starts that day.");
    const p: Period = { id: newId(), start, end: null, note: optText(noteIn, 400, "The note"), created: { by, at: n.iso }, was: [], removed: null };
    f.periods.push(p);
    this.save("cycle");
    return p;
  }

  endPeriod(dayIn: unknown, by: By, id?: string): Period {
    const f = this.get("cycle");
    const n = this.now();
    const p = id ? f.periods.find((x) => x.id === id && !x.removed) : f.periods.find((x) => !x.removed && !x.end);
    if (!p) throw new NotFound(id ? "That period" : "A period that hasn't ended");
    const end = dayIn === undefined || dayIn === null ? n.day : isDay(dayIn, "The end");
    if (end < p.start) throw new Invalid("It can't end before it starts.");
    p.was.push({ value: { start: p.start, end: p.end, note: p.note ?? null }, by, at: n.iso });
    p.end = end;
    this.save("cycle");
    return p;
  }

  /** The note on a period's start: the latest period unless an id is given. The old note is kept. */
  notePeriod(noteIn: unknown, by: By, id?: string): Period {
    const f = this.get("cycle");
    const live = f.periods.filter((x) => !x.removed).sort((a, b) => a.start.localeCompare(b.start));
    const p = id ? live.find((x) => x.id === id) : live.at(-1);
    if (!p) throw new NotFound(id ? "That period" : "A period");
    const note = optText(noteIn, 400, "The note");
    if (note === (p.note ?? null)) return p;
    p.was.push({ value: { start: p.start, end: p.end, note: p.note ?? null }, by, at: this.now().iso });
    p.note = note;
    this.save("cycle");
    return p;
  }

  logCycleDay(input: Partial<Record<keyof CycleDayShape | "day", unknown>>, by: By): CycleDay {
    const f = this.get("cycle");
    const n = this.now();
    const day = input.day === undefined || input.day === null ? n.day : isDay(input.day, "The day");
    if (day > n.day) throw new Invalid("That day hasn't come yet.");
    const had = f.days.find((d) => d.day === day);
    const prev: CycleDayShape = had ? { flow: had.flow, symptoms: had.symptoms, mood: had.mood, energy: had.energy, note: had.note } : { flow: null, symptoms: [], mood: null, energy: null, note: null };
    const next: CycleDayShape = { ...prev };
    if (input.flow !== undefined) next.flow = input.flow === null ? null : oneOf(FLOWS, input.flow, "Flow");
    if (input.symptoms !== undefined) {
      if (!Array.isArray(input.symptoms)) throw new Invalid("Symptoms are a list.");
      next.symptoms = [...new Set(input.symptoms.map((s) => text(s, 40, "A symptom").toLowerCase()))].slice(0, 12);
    }
    if (input.mood !== undefined) next.mood = input.mood === null ? null : scale(input.mood, "Mood");
    if (input.energy !== undefined) next.energy = input.energy === null ? null : scale(input.energy, "Energy");
    if (input.note !== undefined) next.note = optText(input.note, 400, "The note");
    if (had) {
      if (JSON.stringify(next) === JSON.stringify(prev)) return had;
      had.was.push({ value: prev, by: had.by, at: had.at });
      Object.assign(had, next, { by, at: n.iso });
      this.save("cycle");
      return had;
    }
    const d: CycleDay = { id: newId(), day, ...next, by, at: n.iso, was: [] };
    f.days.push(d);
    this.save("cycle");
    return d;
  }

  private cycleView(day: string): CycleView {
    const f = this.get("cycle");
    const periods = f.periods.filter((p) => !p.removed && p.start <= day).sort((a, b) => a.start.localeCompare(b.start));
    const current = periods.at(-1) ?? null;
    const starts = periods.map((p) => p.start);
    const gaps = starts
      .slice(1)
      .map((s, i) => daysBetween(starts[i], s))
      .slice(-6);
    let next: CycleView["next"] = null;
    if (current && gaps.length) {
      const avg = Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length);
      next = { from: addDays(current.start, Math.min(...gaps)), to: addDays(current.start, Math.max(...gaps)), around: addDays(current.start, avg), cycles: gaps.length };
    }
    const lengths = periods.filter((p) => p.end).map((p) => daysBetween(p.start, p.end!) + 1).slice(-6);
    return {
      current,
      cycleDay: current ? daysBetween(current.start, day) + 1 : null,
      log: f.days.find((d) => d.day === day) ?? null,
      last: periods.slice(-6).reverse(),
      next,
      periodDays: lengths.length ? Math.round(lengths.reduce((a, b) => a + b, 0) / lengths.length) : null,
    };
  }

  // ── Pets ──

  private petShape(input: Partial<Record<keyof PetShape, unknown>>, prev?: PetShape): PetShape {
    return {
      name: input.name !== undefined ? text(input.name, 40, "The name") : (prev?.name ?? text(undefined, 40, "The name")),
      kind: input.kind !== undefined ? optText(input.kind, 40, "What kind") : (prev?.kind ?? null),
      born: input.born !== undefined ? (input.born === null || input.born === "" ? null : isDay(input.born, "Born")) : (prev?.born ?? null),
      notes: input.notes !== undefined ? optText(input.notes, 600, "The notes") : (prev?.notes ?? null),
    };
  }

  setPet(id: string | null, input: Partial<Record<keyof PetShape, unknown>>, by: By): Pet {
    const f = this.get("pets");
    const n = this.now();
    if (!id) {
      const p: Pet = { id: newId(), ...this.petShape(input), created: { by, at: n.iso }, was: [], retired: null };
      f.pets.push(p);
      this.save("pets");
      return p;
    }
    const p = f.pets.find((x) => x.id === id && !x.retired);
    if (!p) throw new NotFound("That pet");
    const prev: PetShape = { name: p.name, kind: p.kind, born: p.born, notes: p.notes };
    const next = this.petShape(input, prev);
    if (JSON.stringify(next) !== JSON.stringify(prev)) {
      p.was.push({ value: prev, by, at: n.iso });
      Object.assign(p, next);
      this.save("pets");
    }
    return p;
  }

  addPetEvent(petId: string, input: { kind: unknown; day?: unknown; note?: unknown; weightKg?: unknown; due?: unknown }, by: By): PetEvent {
    const f = this.get("pets");
    if (!f.pets.some((p) => p.id === petId && !p.retired)) throw new NotFound("That pet");
    const n = this.now();
    const kind = oneOf(PET_EVENTS, input.kind, "What happened");
    const weightKg = petWeight(kind, input.weightKg);
    const e: PetEvent = {
      id: newId(),
      petId,
      kind,
      day: input.day === undefined || input.day === null || input.day === "" ? n.day : isDay(input.day, "The day"),
      note: optText(input.note, 400, "The note"),
      weightKg,
      due: input.due === undefined || input.due === null || input.due === "" ? null : isDay(input.due, "When it's next due"),
      by,
      at: n.iso,
      removed: null,
    };
    f.events.push(e);
    this.save("pets");
    return e;
  }

  removePetEvent(id: string, by: By): PetEvent {
    const f = this.get("pets");
    const e = f.events.find((x) => x.id === id && !x.removed);
    if (!e) throw new NotFound("That");
    e.removed = { by, at: this.now().iso };
    this.save("pets");
    return e;
  }

  private petViews(day: string): PetView[] {
    const f = this.get("pets");
    return f.pets
      .filter((p) => !p.retired)
      .map((p) => {
        const evs = f.events.filter((e) => e.petId === p.id && !e.removed).sort((a, b) => b.day.localeCompare(a.day) || b.at.localeCompare(a.at));
        // What's due: the latest of each kind that carries a next date.
        const latest = new Map<string, PetEvent>();
        for (const e of evs) if (!latest.has(e.kind)) latest.set(e.kind, e);
        const due = [...latest.values()].filter((e) => e.due).sort((a, b) => a.due!.localeCompare(b.due!));
        return { ...p, recent: evs.filter((e) => e.day <= day).slice(0, 5), due, weight: evs.find((e) => e.weightKg !== null) ?? null };
      });
  }

  // ── The weekly question ──

  /** The Sunday a week's answers open (00:00, this machine's time zone). */
  static opens(week: string): string {
    return addDays(week, 6);
  }

  ask(question: unknown, by: By, weekIn?: unknown): Week {
    const f = this.get("weekly");
    const n = this.now();
    const week = weekIn === undefined || weekIn === null ? mondayOf(n.day) : mondayOf(isDay(weekIn, "The week"));
    const q = text(question, 300, "The question");
    const had = f.weeks.find((w) => w.week === week);
    if (had) {
      if (had.question === q) return had;
      if (had.answers.you || had.answers.agent) throw new Invalid("Someone has answered this week's question already, so it stays as it is.");
      had.was.push({ value: had.question, by: had.asked.by, at: had.asked.at });
      had.question = q;
      had.asked = { by, at: n.iso };
      this.save("weekly");
      return had;
    }
    const w: Week = { id: newId(), week, question: q, asked: { by, at: n.iso }, was: [], answers: { you: null, agent: null } };
    f.weeks.push(w);
    this.save("weekly");
    return w;
  }

  /** Your own answer to this week's question. Sealed from the other side until Sunday. */
  answer(value: unknown, by: By): Week {
    const f = this.get("weekly");
    const n = this.now();
    const w = f.weeks.find((x) => x.week === mondayOf(n.day));
    if (!w) throw new Invalid("There's no question this week yet.");
    if (n.day >= KeepStore.opens(w.week)) throw new Invalid("It's Sunday: this week's answers are open, so they stay as written.");
    const side = sideOf(by);
    const t = text(value, 2000, "The answer");
    const had = w.answers[side];
    if (had) {
      if (had.text === t) return w;
      had.was.push({ value: had.text, by: had.by, at: had.at });
      Object.assign(had, { text: t, by, at: n.iso });
    } else w.answers[side] = { text: t, by, at: n.iso, was: [] };
    this.save("weekly");
    return w;
  }

  private weekView(day: string, viewer: Side): WeekView {
    const f = this.get("weekly");
    const today = this.now().day;
    const week = mondayOf(day);
    const opens = KeepStore.opens(week);
    const open = today >= opens;
    const w = f.weeks.find((x) => x.week === week) ?? null;
    const seal = (a: Answer | null, side: Side): Answer | SealedAnswer | null => (!a ? null : open || side === viewer ? a : { sealed: true, at: a.at, by: a.by });
    return {
      week,
      opens,
      open,
      question: w ? { ...w, answers: { you: null, agent: null } } : null,
      you: seal(w?.answers.you ?? null, "you"),
      agent: seal(w?.answers.agent ?? null, "agent"),
      // Past weeks are open by now.
      past: f.weeks.filter((x) => x.week < week && KeepStore.opens(x.week) <= today).sort((a, b) => b.week.localeCompare(a.week)),
    };
  }

  // ── Slips and wants ──

  leaveSlip(value: unknown, by: By): Slip {
    const f = this.get("today");
    const n = this.now();
    const s: Slip = { id: newId(), day: n.day, time: n.time, text: text(value, 1000, "The slip"), by, at: n.iso, seen: null, heart: null, hearts: [] };
    f.slips.push(s);
    this.save("today");
    return s;
  }

  private slipFor(id: unknown, by: By): Slip {
    const s = this.get("today").slips.find((x) => x.id === id && !x.removed);
    if (!s) throw new NotFound("There's no slip with that id.");
    if (sideOf(s.by) === sideOf(by)) throw new Invalid("That slip is one you left; only the other side can see or heart it.");
    return s;
  }

  seeSlip(id: unknown, by: By): Slip {
    const s = this.slipFor(id, by);
    if (s.seen) return s;
    s.seen = { by, at: this.now().iso };
    this.save("today");
    return s;
  }

  heartSlip(id: unknown, on: boolean, by: By): Slip {
    const s = this.slipFor(id, by);
    if (Boolean(s.heart) === on) return s;
    const n = this.now();
    s.hearts.push({ value: on, by, at: n.iso });
    s.heart = on ? { by, at: n.iso } : null;
    if (!s.seen) s.seen = { by, at: n.iso };
    this.save("today");
    return s;
  }

  removeSlip(id: unknown, by: By): Slip {
    const s = this.get("today").slips.find((x) => x.id === id && !x.removed);
    if (!s) throw new NotFound("There's no slip with that id.");
    if (sideOf(s.by) !== sideOf(by)) throw new Invalid("Only whoever left a slip can take it back.");
    s.removed = { by, at: this.now().iso };
    this.save("today");
    return s;
  }

  /** Your own want for the day. Changing it keeps the old wording; a closed want stays as it is. */
  setWant(value: unknown, by: By, dayIn?: unknown): Want {
    const f = this.get("today");
    const n = this.now();
    const day = dayIn === undefined || dayIn === null || dayIn === "" ? n.day : isDay(dayIn, "The day");
    const side = sideOf(by);
    const t = text(value, 400, "The want");
    const had = f.wants.find((w) => w.day === day && w.side === side);
    if (had) {
      if (had.closed) throw new Invalid("That want is closed already, so it stays as written.");
      if (had.text === t) return had;
      had.was.push({ value: had.text, by: had.by, at: had.at });
      Object.assign(had, { text: t, by, at: n.iso });
    } else f.wants.push({ id: newId(), day, side, text: t, by, at: n.iso, was: [], closed: null });
    this.save("today");
    return f.wants.find((w) => w.day === day && w.side === side)!;
  }

  /** Closes a want with a line on how it went. Either side can close either want; it says who. */
  closeWant(whose: unknown, how: unknown, by: By, dayIn?: unknown): Want {
    const f = this.get("today");
    const n = this.now();
    const day = dayIn === undefined || dayIn === null || dayIn === "" ? n.day : isDay(dayIn, "The day");
    const side = oneOf(["you", "agent"] as const, whose, "Whose want");
    const w = f.wants.find((x) => x.day === day && x.side === side);
    if (!w) throw new NotFound("There's no want for that day yet.");
    if (w.closed) throw new Invalid("That want is closed already.");
    w.closed = { by, at: n.iso, how: text(how, 400, "How it went") };
    this.save("today");
    return w;
  }

  private todayView(day: string, viewer: Side): TodayView {
    const f = this.get("today");
    const today = this.now().day;
    const eve = addDays(day, -1);
    const inSpan = (s: Slip) => s.day === day || (s.day === eve && s.time >= "18:00");
    const live = f.slips.filter((s) => !s.removed).sort((a, b) => a.at.localeCompare(b.at));
    const mine = (s: Slip) => sideOf(s.by) === viewer;
    return {
      slips: live.filter((s) => !mine(s) && (inSpan(s) || (day === today && !s.seen && s.day <= day))),
      left: live.filter((s) => mine(s) && inSpan(s)),
      want: { you: f.wants.find((w) => w.day === day && w.side === "you") ?? null, agent: f.wants.find((w) => w.day === day && w.side === "agent") ?? null },
    };
  }

  // ── The Shelf: things enjoyed together ──

  private shelfFields(input: Record<string, unknown>, kind: ShelfKind, base?: ShelfFields): ShelfFields {
    const pick = <K extends keyof ShelfFields>(k: K, fn: () => ShelfFields[K]): ShelfFields[K] => (input[k] === undefined && base ? base[k] : fn());
    return {
      title: pick("title", () => text(input.title, 200, kind === "music" ? "The song" : "The title")),
      note: pick("note", () => optText(input.note, 600, kind === "music" ? "Why" : "The note")),
      link: pick("link", () => {
        const l = optText(input.link, 500, "The link");
        if (l && !/^https?:\/\//i.test(l)) throw new Invalid("A link starts with http:// or https://.");
        return l;
      }),
      from: pick("from", () => optText(input.from, 120, "Where it came from")),
      body: pick("body", () => optText(input.body, 20_000, "The recipe")),
    };
  }

  addShelf(input: Record<string, unknown>, by: By): ShelfItem {
    const f = this.get("shelf");
    const kind = oneOf(SHELF_KINDS, input.kind, "What it is");
    const n = this.now();
    const fields = this.shelfFields(input, kind);
    const stateful = kind !== "music" && kind !== "recipe";
    const state = stateful ? (input.state === undefined || input.state === null ? "want" : oneOf(SHELF_STATES, input.state, "Where it is")) : null;
    if (kind === "fun" && state === "on") throw new Invalid("Something for fun is either still to do or done.");
    const item: ShelfItem = {
      id: newId(),
      kind,
      ...fields,
      created: { by, at: n.iso },
      was: [],
      state,
      moves: state ? [{ state, by, at: n.iso }] : [],
      thoughts: { you: null, agent: null },
      cooked: [],
    };
    f.items.push(item);
    this.save("shelf");
    return item;
  }

  private shelfItem(id: unknown): ShelfItem {
    const it = this.get("shelf").items.find((x) => x.id === id && !x.removed);
    if (!it) throw new NotFound("There's nothing on the Shelf with that id.");
    return it;
  }

  /** Change the title, note, link, source or recipe. The old version is kept. */
  editShelf(id: unknown, input: Record<string, unknown>, by: By): ShelfItem {
    const it = this.shelfItem(id);
    const next = this.shelfFields(input, it.kind, it);
    const old: ShelfFields = { title: it.title, note: it.note, link: it.link, from: it.from, body: it.body };
    if (JSON.stringify(old) === JSON.stringify(next)) return it;
    // As with routines: the old version, with who changed it and when.
    it.was.push({ value: old, by, at: this.now().iso });
    Object.assign(it, next);
    this.save("shelf");
    return it;
  }

  moveShelf(id: unknown, state: unknown, by: By): ShelfItem {
    const it = this.shelfItem(id);
    if (it.state === null) throw new Invalid(`A ${it.kind} doesn't move between want, on and done.`);
    const to = oneOf(SHELF_STATES, state, "Where it is");
    if (it.kind === "fun" && to === "on") throw new Invalid("Something for fun is either still to do or done.");
    if (it.state === to) return it;
    it.state = to;
    it.moves.push({ state: to, by, at: this.now().iso });
    this.save("shelf");
    return it;
  }

  /** Your own line on a film, series or book, shown beside theirs. */
  thinkShelf(id: unknown, value: unknown, by: By): ShelfItem {
    const it = this.shelfItem(id);
    if (!["film", "series", "book"].includes(it.kind)) throw new Invalid("Lines on what you thought are for films, series and books.");
    const side = sideOf(by);
    const t = text(value, 600, "What you thought");
    const n = this.now();
    const had = it.thoughts[side];
    if (had) {
      if (had.text === t) return it;
      had.was.push({ value: had.text, by: had.by, at: had.at });
      Object.assign(had, { text: t, by, at: n.iso });
    } else it.thoughts[side] = { text: t, by, at: n.iso, was: [] };
    this.save("shelf");
    return it;
  }

  cookedShelf(id: unknown, by: By, dayIn?: unknown): ShelfItem {
    const it = this.shelfItem(id);
    if (it.kind !== "recipe") throw new Invalid("Only a recipe gets cooked.");
    const n = this.now();
    const at = dayIn === undefined || dayIn === null || dayIn === "" ? n.iso : `${isDay(dayIn, "The day")}T12:00:00.000Z`;
    it.cooked.push({ by, at });
    it.cooked.sort((a, b) => a.at.localeCompare(b.at));
    this.save("shelf");
    return it;
  }

  removeShelf(id: unknown, by: By): ShelfItem {
    const it = this.shelfItem(id);
    it.removed = { by, at: this.now().iso };
    this.save("shelf");
    return it;
  }

  /** Everything on the Shelf, newest first. Throws Unreadable if the file can't be read. */
  shelf(): ShelfItem[] {
    return this.get("shelf")
      .items.filter((x) => !x.removed)
      .sort((a, b) => b.created.at.localeCompare(a.created.at));
  }

  // ── The Sticker book ──

  giveSticker(input: { kind?: unknown; why?: unknown }, by: By): Sticker {
    const f = this.get("stickers");
    const n = this.now();
    const st: Sticker = {
      id: newId(),
      kind: oneOf(STICKER_KINDS, input.kind, "The sticker"),
      to: sideOf(by) === "you" ? "agent" : "you",
      why: text(input.why, 300, "Why"),
      day: n.day,
      by,
      at: n.iso,
    };
    f.stickers.push(st);
    this.save("stickers");
    return st;
  }

  takeBackSticker(id: unknown, by: By): Sticker {
    const st = this.get("stickers").stickers.find((x) => x.id === id && !x.removed);
    if (!st) throw new NotFound("There's no sticker with that id.");
    if (sideOf(st.by) !== sideOf(by)) throw new Invalid("Only whoever gave a sticker can take it back.");
    st.removed = { by, at: this.now().iso };
    this.save("stickers");
    return st;
  }

  drawPage(input: { title?: unknown; note?: unknown; svg?: unknown }, by: By): ColouringPage {
    const f = this.get("stickers");
    const svg = pageSvg(input.svg);
    const n = this.now();
    const page: ColouringPage = { id: newId(), title: text(input.title, 120, "The title"), note: optText(input.note, 600, "The note"), svg, by, at: n.iso, fills: {}, strokes: [] };
    f.pages.push(page);
    this.save("stickers");
    return page;
  }

  /** Colour one shape of a page (or clear it with colour null). Each fill is kept in order. */
  colour(id: unknown, shape: unknown, colour: unknown, by: By): ColouringPage {
    const page = this.get("stickers").pages.find((x) => x.id === id && !x.removed);
    if (!page) throw new NotFound("There's no colouring page with that id.");
    const k = Number(shape);
    if (!Number.isInteger(k) || k < 0 || k > 5000) throw new Invalid("The shape is a number, counted from 0.");
    if (colour !== null && (typeof colour !== "string" || !COLOUR.test(colour))) throw new Invalid("A colour is like #a8c5e0, or null to clear it.");
    const c = colour === null ? null : (colour as string).toLowerCase();
    if ((page.fills[k] ?? null) === c) return page;
    if (c) page.fills[k] = c;
    else delete page.fills[k];
    page.strokes.push({ shape: k, colour: c, by, at: this.now().iso });
    this.save("stickers");
    return page;
  }

  removePage(id: unknown, by: By): ColouringPage {
    const page = this.get("stickers").pages.find((x) => x.id === id && !x.removed);
    if (!page) throw new NotFound("There's no colouring page with that id.");
    page.removed = { by, at: this.now().iso };
    this.save("stickers");
    return page;
  }

  /** The whole Sticker book, newest first. */
  stickerBook(): { stickers: Sticker[]; pages: ColouringPage[] } {
    const f = this.get("stickers");
    return {
      stickers: f.stickers.filter((x) => !x.removed).sort((a, b) => b.at.localeCompare(a.at)),
      pages: f.pages.filter((x) => !x.removed).sort((a, b) => b.at.localeCompare(a.at)),
    };
  }

  // ── Greetings that tick a door ──

  /** Sets the words that tick a door when the person's message starts with them. Empty turns it off. */
  setDoorGreeting(id: string, phrase: unknown, by: By): Door {
    const f = this.get("doors");
    const d = f.doors.find((x) => x.id === id && !x.retired);
    if (!d) throw new NotFound("That door");
    const next = optText(phrase, 120, "The greeting");
    if (next !== null && !greetingPhrases(next).length) throw new Invalid("The greeting needs a word or two.");
    const prev = d.greeting ?? null;
    if (next === prev) return d;
    (d.greetingWas ??= []).push({ value: prev, by, at: this.now().iso });
    d.greeting = next;
    this.save("doors");
    return d;
  }

  /**
   * The person's message, checked against each door's greeting: a door whose greeting it starts
   * with is ticked for today, by them, unless it already is. Returns the doors it ticked.
   */
  greet(message: string, by: By): Door[] {
    const f = this.get("doors");
    const day = this.today();
    const hits = f.doors.filter((d) => !d.retired && d.greeting && greets(d.greeting, message) && !f.ticks.some((t) => t.doorId === d.id && t.day === day && !t.removed));
    for (const d of hits) this.tickDoor(d.id, true, by);
    return hits;
  }

  // ── Reading ──

  /** A day as one side sees it. Each part either comes back whole or is named in errors. */
  day(dayIn: unknown, viewer: Side): LedgerDay {
    const n = this.now();
    const day = dayIn === undefined || dayIn === null || dayIn === "" ? n.day : isDay(dayIn, "The day");
    const errors: PartError[] = [];
    const part = <T>(p: Part, fn: () => T): T | null => {
      try {
        return fn();
      } catch (err) {
        if (err instanceof Unreadable) {
          errors.push({ part: p, error: err.message });
          return null;
        }
        throw err;
      }
    };
    const care = part("care", () => this.get("care").entries.filter((e) => e.day === day && !e.removed).sort((a, b) => a.time.localeCompare(b.time) || a.at.localeCompare(b.at)));
    const routines = part("routines", () => {
      const list = this.get("routines").routines.filter((r) => !r.retired && r.days.includes(weekday(day)) && r.created.at.slice(0, 10) <= day);
      // Status needs the care log; without it, say so rather than call everything missed.
      if (care === null) throw new Unreadable("care", "needed to work out which routines are done");
      // Routines with a window by when it opens; plain ones with no window after them.
      const sorted = list.sort((a, b) => (a.from ?? "99").localeCompare(b.from ?? "99") || a.created.at.localeCompare(b.created.at));
      const st = this.statuses(sorted, day, care);
      return sorted.map((r, i) => ({ ...r, status: st[i]! }));
    });
    const doors = part("doors", () => {
      const f = this.get("doors");
      return f.doors
        .filter((d) => !d.retired)
        .sort((a, b) => a.order - b.order)
        .map((d) => {
          const t = f.ticks.find((x) => x.doorId === d.id && x.day === day && !x.removed);
          return { ...d, tick: t ? this.withTime(t) : null };
        });
    });
    const pairs = part("pairs", () => {
      const w = this.get("pairs").words.filter((x) => x.day === day);
      const pick = (kind: "win" | "true", side: Side) => w.find((x) => x.kind === kind && x.side === side) ?? null;
      return { win: { you: pick("win", "you"), agent: pick("win", "agent") }, true: { you: pick("true", "you"), agent: pick("true", "agent") } };
    });
    const tally = part("tally", () => {
      const live = this.get("tally").owed.filter((o) => !o.removed);
      return {
        open: live.filter((o) => !o.settled).sort((a, b) => a.created.at.localeCompare(b.created.at)),
        settled: live.filter((o) => o.settled).sort((a, b) => b.settled!.at.localeCompare(a.settled!.at)).slice(0, 10),
      };
    });
    const rules = part("rules", () => this.get("rules").rules.filter((r) => !r.retired));
    const cycle = part("cycle", () => this.cycleView(day));
    const pets = part("pets", () => this.petViews(day));
    const weekly = part("weekly", () => this.weekView(day, viewer));
    const strip = part("today", () => this.todayView(day, viewer));
    return { day, today: n.day, now: n.time, care, routines, doors, pairs, tally, rules, cycle, pets, weekly, strip, errors };
  }

  /** Plain counts for the days up to and including `to`. No scores. */
  counts(days: number, toIn?: unknown): Counts {
    const n = this.now();
    const to = toIn === undefined || toIn === null || toIn === "" ? n.day : isDay(toIn, "The day");
    const from = addDays(to, -(days - 1));
    const list = Array.from({ length: days }, (_, i) => addDays(from, i));
    const care = this.get("care").entries.filter((e) => !e.removed && e.day >= from && e.day <= to);
    const out = {} as Counts["care"];
    for (const k of CARE_KINDS) {
      const es = care.filter((e) => e.kind === k);
      out[k] = { entries: es.length, days: new Set(es.map((e) => e.day)).size, total: k === "water" ? es.reduce((a, e) => a + (e.value ?? 1), 0) : null };
    }
    const scales = {} as Counts["scales"];
    for (const k of SCALE_KINDS)
      scales[k] = list.map((d) => {
        const es = care.filter((e) => e.kind === k && e.day === d).sort((a, b) => a.time.localeCompare(b.time));
        return es.at(-1)?.value ?? null;
      });
    const custom = new Map<string, { label: string; entries: number; days: Set<string> }>();
    for (const e of care.filter((x) => x.kind === "other")) {
      const label = e.label ?? "other";
      const c = custom.get(label.toLowerCase()) ?? { label, entries: 0, days: new Set<string>() };
      c.entries++;
      c.days.add(e.day);
      custom.set(label.toLowerCase(), c);
    }
    const rc = { done: 0, late: 0, skipped: 0, missed: 0 };
    const routines = this.get("routines").routines;
    for (const d of list) {
      const dayCare = care.filter((e) => e.day === d);
      const on = routines.filter((r) => r.days.includes(weekday(d)) && r.created.at.slice(0, 10) <= d && !(r.retired && r.retired.at.slice(0, 10) < d));
      for (const s of this.statuses(on, d, dayCare)) {
        if (s.state === "done") rc[s.late ? "late" : "done"]++;
        else if (s.state === "skipped" || s.state === "missed") rc[s.state]++;
      }
    }
    const doors = this.get("doors");
    const ticked = doors.ticks.filter((t) => !t.removed && t.day >= from && t.day <= to).length;
    const live = doors.doors.filter((d) => !d.retired).length;
    return {
      from,
      to,
      days,
      care: out,
      scales,
      strip: list.map((d) => ({ day: d, kinds: [...new Set(care.filter((e) => e.day === d).map((e) => e.kind))] })),
      custom: [...custom.values()].sort((a, b) => b.entries - a.entries).map((c) => ({ label: c.label, entries: c.entries, days: c.days.size })),
      routines: rc,
      doors: { ticked, of: live * days },
    };
  }

  // ── Out and back in ──

  bundle(): Bundle {
    const parts: Partial<Files> = {};
    for (const p of PARTS) (parts as Record<Part, unknown>)[p] = structuredClone(this.get(p));
    return { format: "clod-keep", version: 1, exportedAt: this.now().iso, timeZone: zone(), parts };
  }

  /** Writes one plain JSON file per part, and a short README, into dir. */
  exportTo(dir: string): string[] {
    const b = this.bundle();
    fs.mkdirSync(dir, { recursive: true });
    const written: string[] = [];
    for (const p of PARTS) {
      const file = path.join(dir, `${p}.json`);
      fs.writeFileSync(file, JSON.stringify({ version: 1, ...b.parts[p] }, null, 2));
      written.push(file);
    }
    const readme = path.join(dir, "README.txt");
    fs.writeFileSync(
      readme,
      `Keep, exported ${b.exportedAt} (times are UTC; days are ${b.timeZone}).\nOne file per part of the Ledger: ${PARTS.join(", ")}.\nEach record says who (by: you, or the agent with its session) and when (at).\nRead back in with: npm run keep -- import <this folder>\n`,
    );
    written.push(readme);
    return written;
  }

  /** Reads a folder written by exportTo. */
  static readFolder(dir: string): Bundle {
    const parts: Partial<Files> = {};
    for (const p of PARTS) {
      const file = path.join(dir, `${p}.json`);
      if (fs.existsSync(file)) (parts as Record<Part, unknown>)[p] = JSON.parse(fs.readFileSync(file, "utf8"));
    }
    return { format: "clod-keep", version: 1, exportedAt: new Date().toISOString(), timeZone: zone(), parts };
  }

  /**
   * Adds every record whose id isn't here yet. A record already here stays as it is: an import
   * never overwrites. Each record that comes in passes the same checks as the write methods
   * (kinds, days, times, lengths, who and when, what it refers to); if any fails, nothing comes
   * in and the problems are listed. A second record for a one-a-day key (a win or true thing per
   * day and side, a cycle day, a live tick per door per day, a want per day and side, a week's
   * question, a period's start) is left out and named in skipped. With check, nothing is written:
   * it says what an import would do.
   */
  importBundle(bundle: unknown, opts: { check?: boolean } = {}): ImportReport[] {
    const b = bundle as Partial<Bundle> | null;
    if (!b || typeof b !== "object" || b.format !== "clod-keep" || !b.parts || typeof b.parts !== "object") throw new Invalid("That isn't a Keep export.");
    const today = this.now().day;
    // What's coming in, list by list; each part here is read fresh (and must be readable).
    const incoming: { part: Part; key: string; list: unknown[] }[] = [];
    for (const p of PARTS) {
      const inc = (b.parts as Record<string, unknown>)[p];
      if (inc === undefined) continue;
      if (!inc || typeof inc !== "object") throw new Invalid(`${p} isn't readable.`);
      this.get(p);
      for (const key of Object.keys(EMPTY[p]())) {
        const list = (inc as Rec)[key];
        if (list === undefined) continue;
        if (!Array.isArray(list)) throw new Invalid(`${p}.${key} must be a list of records.`);
        incoming.push({ part: p, key, list });
      }
    }
    const here = (p: Part, key: string) => (this.get(p) as unknown as Record<string, Rec[]>)[key];
    const idOf = (x: unknown) => (x && typeof x === "object" && typeof (x as Rec).id === "string" ? ((x as Rec).id as string) : null);
    const known = (p: Part, key: string, id: string) =>
      here(p, key).some((x) => x.id === id) || incoming.some((i) => i.part === p && i.key === key && i.list.some((x) => idOf(x) === id));
    const checks = this.importChecks(today, known) as unknown as Record<Part, Record<string, Check>>;

    const problems: string[] = [];
    const plan: { part: Part; key: string; add: Rec[]; kept: number; skipped: ImportReport["skipped"] }[] = [];
    for (const { part, key, list } of incoming) {
      const now = here(part, key);
      const have = new Set(now.map((x) => x.id));
      const inThis = new Set<string>();
      const one = ONE_A_DAY[`${part}.${key}`];
      const taken = new Map<string, "here" | "import">();
      if (one) for (const x of now) if (one.key(x) !== null) taken.set(one.key(x)!, "here");
      let open = part === "cycle" && key === "periods" ? (now.find((x) => !x.removed && !x.end) ?? null) : null;
      const step = { part, key, add: [] as Rec[], kept: 0, skipped: [] as ImportReport["skipped"] };
      plan.push(step);
      list.forEach((raw, i) => {
        const id = idOf(raw);
        if (!id || !id.trim() || id.length > 100) return problems.push(`${part}.${key}[${i}]: a record needs an id (text, up to 100 characters).`);
        if (have.has(id)) return step.kept++;
        if (inThis.has(id)) return step.skipped.push({ list: key, id, why: "the same id is in this import twice; the first came in" });
        inThis.add(id);
        let rec: Rec;
        try {
          rec = checks[part][key](raw as Rec);
        } catch (err) {
          if (err instanceof Invalid) return problems.push(`${part}.${key}[${i}] (id ${id}): ${err.message}`);
          throw err;
        }
        const k = one?.key(rec) ?? null;
        if (k !== null && taken.has(k)) {
          const why =
            taken.get(k) === "here" ? `Keep has ${one!.what(rec)} already, and that one stays` : `this import has ${one!.what(rec)} twice; the first came in`;
          return step.skipped.push({ list: key, id, why });
        }
        if (open && !rec.removed && !rec.end)
          return step.skipped.push({ list: key, id, why: `a period that started ${open.start} hasn't ended yet, so another can't be open too` });
        if (k !== null) taken.set(k, "import");
        if (part === "cycle" && key === "periods" && !rec.removed && !rec.end) open = rec;
        step.add.push(rec);
      });
    }
    const doorsIn = plan.find((s) => s.part === "doors" && s.key === "doors");
    if (doorsIn) {
      const live = here("doors", "doors").filter((d) => !d.retired).length + doorsIn.add.filter((d) => !d.retired).length;
      if (live > 12)
        problems.push(`doors.doors: that would make ${live} doors in use, and twelve is the most a day keeps. Retire some first, or bring them in retired.`);
    }
    if (problems.length) {
      const n = problems.length;
      throw new Invalid(
        `${opts.check ? "Checked only: an import would bring nothing in" : "Nothing was imported"}: ${n} record${n === 1 ? " doesn't" : "s don't"} pass Keep's checks.\n${problems.slice(0, 12).join("\n")}${n > 12 ? `\n…and ${n - 12} more.` : ""}`,
      );
    }

    if (!opts.check) {
      const touched = [...new Set(plan.filter((s) => s.add.length).map((s) => s.part))];
      // Every file still as it was read a moment ago, before any is written: so a change made
      // meanwhile by something else never ends in half an import.
      const moved = touched.filter((p) => this.stampOf(p) !== this.seen.get(p));
      if (moved.length) {
        for (const p of moved) this.load(p);
        throw new Changed(moved[0]);
      }
      for (const s of plan) if (s.add.length) here(s.part, s.key).push(...structuredClone(s.add));
      for (const p of touched) this.save(p);
    }
    return PARTS.filter((p) => plan.some((s) => s.part === p)).map((p) => {
      const steps = plan.filter((s) => s.part === p);
      return {
        part: p,
        added: steps.reduce((a, s) => a + s.add.length, 0),
        kept: steps.reduce((a, s) => a + s.kept, 0),
        skipped: steps.flatMap((s) => s.skipped),
      };
    });
  }

  /** The checks for each list, as the write methods make them. Every list of every part has one. */
  private importChecks(today: string, known: (p: Part, key: string, id: string) => boolean): { [P in Part]: Record<keyof Files[P], Check> } {
    const past = (v: unknown, what: string) => {
      const d = isDay(v, what);
      if (d > today) throw new Invalid(`${what} (${d}) hasn't come yet.`);
      return d;
    };
    const ref = (p: Part, key: string, v: unknown, what: string) => {
      if (typeof v !== "string" || !known(p, key, v)) throw new Invalid(`${what} (${String(v)}) isn't in Keep or in this import.`);
      return v;
    };
    /** Written by its own side: the side it's on is whoever wrote it. */
    const ownSide = (r: Rec, side: unknown, what: string) => {
      const by = isBy(r.by);
      const s = oneOf(["you", "agent"] as const, side, "The side");
      if (s !== sideOf(by))
        throw new Invalid(
          `${what} is written by its own side; this one is on the ${s === "you" ? "your" : "agent's"} side but says ${s === "you" ? "the agent" : "you"} wrote it.`,
        );
      return { by, side: s };
    };
    const word = (a: unknown, side: Side, max: number, what: string) => {
      if (a === undefined || a === null) return null;
      if (typeof a !== "object") throw new Invalid(`${what} must be a record.`);
      const o = a as Rec;
      return { ...o, text: text(o.text, max, what), by: ownSide(o, side, what).by, at: isAt(o.at), was: wasList(o.was, wasText) };
    };
    const twoSides = (v: unknown, what: string) => {
      if (v === undefined || v === null) return { you: null, agent: null };
      if (typeof v !== "object") throw new Invalid(`${what} must be { "you": …, "agent": … }.`);
      return v as Rec;
    };
    const by = (r: Rec) => isBy(r.by);
    const at = (r: Rec) => isAt(r.at);
    return {
      care: {
        entries: (r) => {
          const kind = oneOf(CARE_KINDS, r.kind, "What was logged");
          if (!VALUED.includes(kind) && r.value !== undefined && r.value !== null) throw new Invalid(`A ${kind} entry doesn't carry a number.`);
          return {
            ...r,
            kind,
            day: past(r.day, "The day"),
            time: isTime(r.time, "The time"),
            value: careValue(kind, r.value),
            note: optText(r.note, 400, "The note"),
            label: this.careLabel(kind, r.label),
            edited: optStamp(r.edited, "Its last edit") ?? null,
            was: wasList(r.was, wasShape),
            routineId: r.routineId === undefined || r.routineId === null ? null : ref("routines", "routines", r.routineId, "The routine it ticked"),
            by: by(r),
            at: at(r),
            removed: optStamp(r.removed, "Its removal") ?? null,
          };
        },
      },
      routines: {
        routines: (r) => ({
          ...r,
          ...this.routineShape(r),
          created: isStamp(r.created, "When it was made"),
          was: wasList(r.was, wasShape),
          retired: optStamp(r.retired, "Its retirement") ?? null,
        }),
        marks: (r) => {
          const mark = oneOf(ROUTINE_MARKS, r.mark, "The mark");
          return {
            ...r,
            routineId: ref("routines", "routines", r.routineId, "The routine it marks"),
            day: past(r.day, "The day"),
            mark,
            time: r.time === undefined || r.time === null ? null : isTime(r.time, "The time"),
            note: optText(r.note, 200, mark === "skipped" ? "Why" : "The note"),
            by: by(r),
            at: at(r),
            removed: optStamp(r.removed, "Its removal") ?? null,
          };
        },
      },
      doors: {
        doors: (r) => ({
          ...r,
          label: text(r.label, 60, "The door"),
          order: intIn(r.order, 0, 10_000, "Its place in the day"),
          created: isStamp(r.created, "When it was made"),
          was: wasList(r.was, wasText),
          retired: optStamp(r.retired, "Its retirement") ?? null,
        }),
        ticks: (r) => ({
          ...r,
          doorId: ref("doors", "doors", r.doorId, "The door it ticks"),
          day: isDay(r.day, "The day"),
          time: r.time === undefined || r.time === null ? null : isTime(r.time, "The time"),
          note: optText(r.note, 200, "The line"),
          was: wasList(r.was, (x) => {
            if (x !== null && typeof x !== "string") throw new Invalid("An older line must be text or null.");
            return x;
          }),
          by: by(r),
          at: at(r),
          removed: optStamp(r.removed, "Its removal") ?? null,
        }),
      },
      pairs: {
        words: (r) => {
          const kind = oneOf(["win", "true"] as const, r.kind, "Which one");
          const what = kind === "win" ? "The win" : "The true thing";
          return {
            ...r,
            kind,
            day: past(r.day, "The day"),
            ...ownSide(r, r.side, what),
            text: text(r.text, 600, what),
            at: at(r),
            was: wasList(r.was, wasText),
          };
        },
      },
      tally: {
        owed: (r) => ({
          ...r,
          what: text(r.what, 200, "What's owed"),
          owes: oneOf(["you", "agent"] as const, r.owes, "Who owes"),
          created: isStamp(r.created, "When it was written"),
          was: wasList(r.was, wasText),
          settled:
            r.settled === undefined || r.settled === null
              ? null
              : { ...isStamp(r.settled, "Its settling"), how: text((r.settled as Rec).how, 300, "How it was settled") },
          removed: optStamp(r.removed, "Its removal") ?? null,
        }),
      },
      rules: {
        rules: (r) => ({
          ...r,
          text: text(r.text, 600, "The rule"),
          created: isStamp(r.created, "When it was made"),
          was: wasList(r.was, wasText),
          retired: optStamp(r.retired, "Its retirement") ?? null,
        }),
      },
      cycle: {
        periods: (r) => {
          const start = past(r.start, "The start");
          const end = r.end === undefined || r.end === null ? null : isDay(r.end, "The end");
          if (end && end < start) throw new Invalid("It can't end before it starts.");
          return {
            ...r,
            start,
            end,
            note: optText(r.note, 400, "The note"),
            created: isStamp(r.created, "When it was written"),
            was: wasList(r.was, wasShape),
            removed: optStamp(r.removed, "Its removal") ?? null,
          };
        },
        days: (r) => ({
          ...r,
          day: past(r.day, "The day"),
          flow: r.flow === undefined || r.flow === null ? null : oneOf(FLOWS, r.flow, "Flow"),
          symptoms: [...new Set(listOf(r.symptoms, "Symptoms").map((x) => text(x, 40, "A symptom").toLowerCase()))].slice(0, 12),
          mood: r.mood === undefined || r.mood === null ? null : scale(r.mood, "Mood"),
          energy: r.energy === undefined || r.energy === null ? null : scale(r.energy, "Energy"),
          note: optText(r.note, 400, "The note"),
          by: by(r),
          at: at(r),
          was: wasList(r.was, wasShape),
        }),
      },
      pets: {
        pets: (r) => ({
          ...r,
          ...this.petShape(r),
          created: isStamp(r.created, "When it was added"),
          was: wasList(r.was, wasShape),
          retired: optStamp(r.retired, "Its retirement") ?? null,
        }),
        events: (r) => {
          const kind = oneOf(PET_EVENTS, r.kind, "What happened");
          return {
            ...r,
            petId: ref("pets", "pets", r.petId, "The pet"),
            kind,
            day: isDay(r.day, "The day"),
            note: optText(r.note, 400, "The note"),
            weightKg: petWeight(kind, r.weightKg),
            due: r.due === undefined || r.due === null || r.due === "" ? null : isDay(r.due, "When it's next due"),
            by: by(r),
            at: at(r),
            removed: optStamp(r.removed, "Its removal") ?? null,
          };
        },
      },
      weekly: {
        weeks: (r) => {
          const week = isDay(r.week, "The week");
          if (mondayOf(week) !== week) throw new Invalid(`A week is named by its Monday, and ${week} isn't one.`);
          const answers = twoSides(r.answers, "The answers");
          return {
            ...r,
            week,
            question: text(r.question, 300, "The question"),
            asked: isStamp(r.asked, "When it was asked"),
            was: wasList(r.was, wasText),
            answers: { you: word(answers.you, "you", 2000, "The answer"), agent: word(answers.agent, "agent", 2000, "The answer") },
          };
        },
      },
      today: {
        slips: (r) => ({
          ...r,
          day: isDay(r.day, "The day"),
          time: isTime(r.time, "The time"),
          text: text(r.text, 1000, "The slip"),
          by: by(r),
          at: at(r),
          seen: optStamp(r.seen, "When it was seen") ?? null,
          heart: optStamp(r.heart, "Its heart") ?? null,
          hearts: wasList(r.hearts, (x) => {
            if (typeof x !== "boolean") throw new Invalid("A heart is true or false.");
            return x;
          }),
          ...(r.removed === undefined ? {} : { removed: optStamp(r.removed, "Its removal") }),
        }),
        wants: (r) => ({
          ...r,
          day: isDay(r.day, "The day"),
          ...ownSide(r, r.side, "A want"),
          text: text(r.text, 400, "The want"),
          at: at(r),
          was: wasList(r.was, wasText),
          closed:
            r.closed === undefined || r.closed === null ? null : { ...isStamp(r.closed, "Its closing"), how: text((r.closed as Rec).how, 400, "How it went") },
        }),
      },
      shelf: {
        items: (r) => {
          const kind = oneOf(SHELF_KINDS, r.kind, "What it is");
          let state: ShelfState | null = null;
          if (kind !== "music" && kind !== "recipe") {
            state = oneOf(SHELF_STATES, r.state, "Where it is");
            if (kind === "fun" && state === "on") throw new Invalid("Something for fun is either still to do or done.");
          } else if (r.state !== undefined && r.state !== null) throw new Invalid(`A ${kind} doesn't move between want, on and done.`);
          const thoughts = twoSides(r.thoughts, "What you each thought");
          if ((thoughts.you || thoughts.agent) && !["film", "series", "book"].includes(kind))
            throw new Invalid("Lines on what you thought are for films, series and books.");
          const cooked = listOf(r.cooked, "When it was cooked").map((c) => isStamp(c, "A time it was cooked"));
          if (cooked.length && kind !== "recipe") throw new Invalid("Only a recipe gets cooked.");
          return {
            ...r,
            kind,
            ...this.shelfFields(r, kind),
            state,
            moves: listOf(r.moves, "Its moves").map((m) => ({ ...isStamp(m, "A move"), state: oneOf(SHELF_STATES, (m as Rec).state, "Where it moved") })),
            thoughts: { you: word(thoughts.you, "you", 600, "What you thought"), agent: word(thoughts.agent, "agent", 600, "What you thought") },
            cooked,
            created: isStamp(r.created, "When it was added"),
            was: wasList(r.was, wasShape),
            ...(r.removed === undefined ? {} : { removed: optStamp(r.removed, "Its removal") }),
          };
        },
      },
      stickers: {
        stickers: (r) => {
          const who = by(r);
          const to = oneOf(["you", "agent"] as const, r.to, "Who it's for");
          if (to === sideOf(who)) throw new Invalid("A sticker goes to the other side from whoever gave it.");
          return {
            ...r,
            kind: oneOf(STICKER_KINDS, r.kind, "The sticker"),
            to,
            why: text(r.why, 300, "Why"),
            day: isDay(r.day, "The day"),
            by: who,
            at: at(r),
            ...(r.removed === undefined ? {} : { removed: optStamp(r.removed, "Its removal") }),
          };
        },
        pages: (r) => {
          const fills = r.fills === undefined || r.fills === null ? {} : r.fills;
          if (typeof fills !== "object" || Array.isArray(fills)) throw new Invalid("Its fills must be { shape number: colour }.");
          for (const [k, c] of Object.entries(fills as Rec)) {
            if (!/^\d+$/.test(k) || Number(k) > 5000) throw new Invalid("A filled shape is a number, counted from 0.");
            if (typeof c !== "string" || !COLOUR.test(c)) throw new Invalid("A colour is like #a8c5e0.");
          }
          return {
            ...r,
            title: text(r.title, 120, "The title"),
            note: optText(r.note, 600, "The note"),
            svg: pageSvg(r.svg),
            fills,
            strokes: listOf(r.strokes, "Its fills in order").map((x) => {
              const st = isStamp(x, "A fill");
              const colour = st.colour === null ? null : st.colour;
              if (colour !== null && (typeof colour !== "string" || !COLOUR.test(colour))) throw new Invalid("A colour is like #a8c5e0, or null to clear it.");
              return { ...st, shape: intIn(st.shape, 0, 5000, "The shape"), colour };
            }),
            by: by(r),
            at: at(r),
            ...(r.removed === undefined ? {} : { removed: optStamp(r.removed, "Its removal") }),
          };
        },
      },
    };
  }
}
