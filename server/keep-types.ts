import { Invalid, type By } from "./home.js";

// Keep's records: the kinds, the shape of each record, the parts they're kept in, and the views
// the page and the agent read. No behaviour here beyond the two errors; see keep.ts.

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
/** The sticker kinds, drawn on the page: seven picked by Keep's first two users, then sun, flower and a cup of tea. */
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

/** What each part's file holds: its lists. */
export interface Files {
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

export const EMPTY: { [P in Part]: () => Files[P] } = {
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

/** A part's file changed outside Resonant while a change was being made. Nothing was written; it has been read again. */
export class Changed extends Invalid {
  constructor(readonly part: Part) {
    super(
      `${LABEL[part][0].toUpperCase()}${LABEL[part].slice(1)} changed outside Resonant just now (an import?), so this wasn't written. It has been read again: please do it once more.`,
    );
  }
}


/** What an import did with one part: added, already here by id, and left out (with why). */
export interface ImportReport {
  part: Part;
  added: number;
  kept: number;
  skipped: { list: string; id: string; why: string }[];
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
  /** "clod-keep" in exports made before v4; still read. */
  format: "resonant-keep" | "clod-keep";
  version: 1;
  exportedAt: string;
  timeZone: string;
  parts: Partial<Files>;
}
