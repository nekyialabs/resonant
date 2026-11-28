// Keep: the page's side of server/keep-routes.ts. Types mirror server/keep.ts. Each machine keeps
// its own Keep: keepFor(machine) reads and writes that machine's, here at /api/keep or through
// the relay at /api/m/<id>/keep. The Keep page provides its machine's with KeepContext.
import { createContext, useContext, useSyncExternalStore } from "react";
import { LOCAL, apiBase, newId } from "./api";
import { readCopy, saveCopy } from "./copies";
import { queueKeep } from "./outbox";

export type By = { kind: "claude"; sessionId: string | null } | { kind: "you" };
export type Side = "you" | "agent";
export interface Stamp {
  by: By;
  at: string;
}
export interface Was<T = string> {
  value: T;
  by: By;
  at: string;
}

export const CARE_KINDS = ["meal", "water", "sleep", "shower", "hygiene", "movement", "medication", "other", "energy", "wellbeing", "mood"] as const;
/** The care ribbon: the named kinds that are things you do. "other" (a kind of your own, with a label) sits under it. */
export const COUNT_KINDS = ["meal", "water", "sleep", "shower", "hygiene", "movement", "medication"] as const;
export const ROUTINE_KINDS = [...COUNT_KINDS, "other"] as const;
export const SCALE_KINDS = ["energy", "wellbeing", "mood"] as const;
export const FLOWS = ["none", "spotting", "light", "medium", "heavy"] as const;
export const PET_EVENTS = ["vet", "weight", "grooming", "other"] as const;
export type CareKind = (typeof CARE_KINDS)[number];
export type RoutineKind = (typeof ROUTINE_KINDS)[number];

export interface CareEntry {
  id: string;
  day: string;
  time: string;
  kind: CareKind;
  value: number | null;
  note: string | null;
  /** "other": its own label. */
  label?: string | null;
  routineId: string | null;
  by: By;
  /** When it was first logged. */
  at: string;
  edited?: Stamp | null;
  was?: Was<unknown>[];
}

export type RoutineStatus =
  | { state: "done"; time: string; by: By; late?: true; entryId?: string; markId?: string; note?: string | null }
  | { state: "skipped"; by: By; at: string; note: string | null; markId: string }
  | { state: "pending"; until: string | null }
  | { state: "later"; from: string }
  | { state: "missed" };
export interface Routine {
  id: string;
  label: string;
  /** null: a plain routine (a chore), simply ticked. */
  kind: RoutineKind | null;
  /** null for a plain routine with no window (any time that day). */
  from: string | null;
  to: string | null;
  days: number[];
  created: Stamp;
  was: Was<unknown>[];
  status: RoutineStatus;
}
export interface Door {
  id: string;
  label: string;
  created: Stamp;
  was: Was[];
  tick: { id: string; by: By; at: string; time?: string | null; note?: string | null; was?: Was<string | null>[] } | null;
  /** Words that tick it when the person's message opens with them, a few separated by commas. Off unless set. */
  greeting?: string | null;
}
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
  owes: Side;
  created: Stamp;
  was: Was[];
  settled: (Stamp & { how: string }) | null;
}
export interface Rule {
  id: string;
  text: string;
  created: Stamp;
  was: Was[];
}
export interface Period {
  id: string;
  start: string;
  end: string | null;
  note?: string | null;
}
export interface CycleDay {
  id: string;
  day: string;
  flow: (typeof FLOWS)[number] | null;
  symptoms: string[];
  mood: number | null;
  energy: number | null;
  note: string | null;
  by: By;
  at: string;
}
export interface CycleView {
  current: Period | null;
  cycleDay: number | null;
  log: CycleDay | null;
  last: Period[];
  next: { from: string; to: string; around: string; cycles: number } | null;
  periodDays: number | null;
}
export interface PetEvent {
  id: string;
  kind: (typeof PET_EVENTS)[number];
  day: string;
  note: string | null;
  weightKg: number | null;
  due: string | null;
  by: By;
  at: string;
}
export interface PetView {
  id: string;
  name: string;
  kind: string | null;
  born: string | null;
  notes: string | null;
  recent: PetEvent[];
  due: PetEvent[];
  weight: PetEvent | null;
}
export interface Answer {
  text: string;
  by: By;
  at: string;
  was: Was[];
}
export interface Sealed {
  sealed: true;
  at: string;
  by: By;
}
export interface Week {
  id: string;
  week: string;
  question: string;
  asked: Stamp;
  answers: { you: Answer | null; agent: Answer | null };
}
export interface WeekView {
  week: string;
  opens: string;
  open: boolean;
  question: Week | null;
  you: Answer | Sealed | null;
  agent: Answer | Sealed | null;
  past: Week[];
}
export interface Counts {
  from: string;
  to: string;
  days: number;
  care: Record<CareKind, { entries: number; days: number; total: number | null }>;
  scales: Record<(typeof SCALE_KINDS)[number], (number | null)[]>;
  strip: { day: string; kinds: CareKind[] }[];
  custom: { label: string; entries: number; days: number }[];
  routines: { done: number; late: number; skipped: number; missed: number };
  doors: { ticked: number; of: number };
}
export interface Slip {
  id: string;
  day: string;
  time: string;
  text: string;
  by: By;
  at: string;
  seen: Stamp | null;
  heart: Stamp | null;
  hearts: Was<boolean>[];
}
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
export interface TodayView {
  slips: Slip[];
  left: Slip[];
  want: { you: Want | null; agent: Want | null };
}
export const SHELF_KINDS = ["film", "series", "book", "music", "recipe", "fun"] as const;
export type ShelfKind = (typeof SHELF_KINDS)[number];
export type ShelfState = "want" | "on" | "done";
export interface Thought {
  text: string;
  by: By;
  at: string;
  was: Was[];
}
export interface ShelfFields {
  title: string;
  note: string | null;
  link: string | null;
  from: string | null;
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
}
export const STICKER_KINDS = ["star", "heart", "paw", "moon", "lion", "kitten", "leaf", "sun", "flower", "cup"] as const;
export type StickerKind = (typeof STICKER_KINDS)[number];
export interface Sticker {
  id: string;
  kind: StickerKind;
  /** Who it's for. */
  to: Side;
  why: string;
  day: string;
  by: By;
  at: string;
}
export interface ColouringPage {
  id: string;
  title: string;
  note: string | null;
  svg: string;
  by: By;
  at: string;
  /** Shape number (counted from 0 among the drawing's shapes, in order) to colour. */
  fills: Record<string, string>;
  strokes: { shape: number; colour: string | null; by: By; at: string }[];
}
export type Part = "care" | "routines" | "doors" | "pairs" | "tally" | "rules" | "cycle" | "pets" | "weekly" | "today" | "shelf" | "stickers";
export interface LedgerDay {
  day: string;
  today: string;
  now: string;
  care: CareEntry[] | null;
  routines: Routine[] | null;
  doors: Door[] | null;
  pairs: { win: { you: DayWord | null; agent: DayWord | null }; true: { you: DayWord | null; agent: DayWord | null } } | null;
  tally: { open: Owed[]; settled: Owed[] } | null;
  rules: Rule[] | null;
  cycle: CycleView | null;
  pets: PetView[] | null;
  weekly: WeekView | null;
  strip: TodayView | null;
  errors: { part: Part; error: string }[];
}
export interface LedgerResponse {
  ledger: LedgerDay;
  agent: string;
  week: Counts | { error: string };
  month: Counts | { error: string };
}
export interface KeepSettings {
  on: boolean;
  shelves: string[];
  /** The agent reads a line on the day in the Ledger with each message. */
  note: boolean;
}

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error((body as { error?: string }).error || `Request failed (${res.status})`), { status: res.status });
  return body as T;
}
const enc = encodeURIComponent;

/**
 * A tap that couldn't reach its machine, saved on this device (outbox.ts). It goes, once, when
 * the machine is back: the message says so, so the page can show it calmly instead of as an error.
 */
export class KeepQueued extends Error {
  constructor(machineName?: string) {
    super(`Saved on this device. It goes to ${machineName ? `${machineName}'s ` : ""}Keep when Clod is back.`);
    this.name = "KeepQueued";
  }
}

// Machines whose Keep takes each tap once (GET /settings says once: true). Only their taps are
// tried again by themselves: an older Clod might log the same glass twice.
const ONCE_KEY = (machine: string) => `clod.keep.once.${machine}`;
function takesOnce(machine: string): boolean {
  try {
    return localStorage.getItem(ONCE_KEY(machine)) === "1";
  } catch {
    return false;
  }
}
function noteTakesOnce(machine: string, yes: boolean) {
  try {
    if (yes) localStorage.setItem(ONCE_KEY(machine), "1");
    else localStorage.removeItem(ONCE_KEY(machine));
  } catch {
    // private window: retries wait for this visit's first settings answer
  }
}

/** No answer from the machine: the network, or the relay saying the machine didn't answer. */
const unreachable = (err: unknown) => err instanceof TypeError || [502, 504].includes((err as { status?: number })?.status ?? 0);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// While a machine can't be reached, the page shows the last copy it read (copies.ts) and says
// when that was; copyAt is that time, or null when what's shown is live.
const copyAt = new Map<string, number>();
const copyListeners = new Set<() => void>();
const noteCopy = (machine: string, at: number | null) => {
  if ((copyAt.get(machine) ?? null) === at) return;
  if (at === null) copyAt.delete(machine);
  else copyAt.set(machine, at);
  copyListeners.forEach((l) => l());
};
/** When the Keep shown for this machine was read, if it's a saved copy (the machine can't be reached). */
export function useKeepCopyAt(machine: string): number | null {
  return useSyncExternalStore(
    (l) => {
      copyListeners.add(l);
      return () => void copyListeners.delete(l);
    },
    () => copyAt.get(machine) ?? null,
  );
}

/** One machine's Keep. */
export function keepFor(machine: string, machineName?: string) {
  const base = `${apiBase(machine)}/keep`;
  const request = (method: string, url: string, body?: unknown) =>
    fetch(url, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  const send = async <T = unknown>(method: string, path: string, body?: unknown): Promise<T> => {
    if (method === "GET") {
      // Today's page (no ?day), the settings and the other shelves are copied for reading offline.
      const copied = !path.includes("?") && path !== "/export";
      try {
        const out = await json<T>(await request(method, `${base}${path}`));
        if (path === "/settings") noteTakesOnce(machine, Boolean((out as { once?: boolean }).once));
        if (copied) {
          void saveCopy(`keep:${machine}:${path}`, out);
          noteCopy(machine, null);
        }
        return out;
      } catch (err) {
        if (!copied || !unreachable(err)) throw err;
        const copy = await readCopy<T>(`keep:${machine}:${path}`);
        if (!copy) throw err;
        noteCopy(machine, copy.at);
        return copy.value;
      }
    }
    // A write: its own id, so sending it again can't do it twice.
    const id = newId();
    const url = `${base}${path}${path.includes("?") ? "&" : "?"}once=${id}`;
    const retries = takesOnce(machine);
    for (let attempt = 0; ; attempt++) {
      try {
        return await json<T>(await request(method, url, body));
      } catch (err) {
        if (!retries || !unreachable(err)) throw err;
        if (attempt < 2) {
          await wait(attempt ? 3000 : 1000);
          continue;
        }
        await queueKeep({ id, machine, method, url, body, at: Date.now() });
        throw new KeepQueued(machineName);
      }
    }
  };
  // An import is big and can't be taken twice the same way: it goes once, as typed.
  const sendOnce = <T = unknown>(method: string, path: string, body?: unknown) => request(method, `${base}${path}`, body).then((r) => json<T>(r));
  return {
    settings: () => send<KeepSettings>("GET", "/settings"),
    setSettings: (patch: Partial<KeepSettings>) => send<KeepSettings>("PATCH", "/settings", patch),
    ledger: (day?: string) => send<LedgerResponse>("GET", `/ledger${day ? `?day=${enc(day)}` : ""}`),
    reload: () => send("POST", "/reload"),
    logCare: (b: { kind: CareKind; label?: string; value?: number | null; note?: string; day?: string; time?: string }) => send("POST", "/care", b),
    editCare: (id: string, b: { value?: number | null; note?: string | null; label?: string; time?: string }) => send("PATCH", `/care/${enc(id)}`, b),
    removeCare: (id: string) => send("DELETE", `/care/${enc(id)}`),
    addRoutine: (b: { label: string; kind: RoutineKind | null; from: string | null; to: string | null; days?: number[] }) => send("POST", "/routines", b),
    retireRoutine: (id: string) => send("DELETE", `/routines/${enc(id)}`),
    tickRoutine: (id: string, day?: string, note?: string) => send("POST", `/routines/${enc(id)}/tick`, { day, note }),
    untickRoutine: (id: string, day?: string) => send("POST", `/routines/${enc(id)}/untick`, { day }),
    skipRoutine: (id: string, on: boolean, day?: string, note?: string) => send("PUT", `/routines/${enc(id)}/skip`, { on, day, note }),
    addDoor: (label: string) => send("POST", "/doors", { label }),
    retireDoor: (id: string) => send("DELETE", `/doors/${enc(id)}`),
    tickDoor: (id: string, done: boolean, day?: string, note?: string | null) => send("PUT", `/doors/${enc(id)}/tick`, { done, day, note }),
    setDoorGreeting: (id: string, greeting: string) => send("PUT", `/doors/${enc(id)}/greeting`, { greeting }),
    writeWord: (kind: "win" | "true", text: string, day?: string) => send("PUT", "/words", { kind, text, day }),
    addOwed: (what: string, owes: Side) => send("POST", "/tally", { what, owes }),
    settleOwed: (id: string, how: string) => send("POST", `/tally/${enc(id)}/settle`, { how }),
    addRule: (text: string) => send("POST", "/rules", { text }),
    editRule: (id: string, text: string) => send("PATCH", `/rules/${enc(id)}`, { text }),
    retireRule: (id: string) => send("DELETE", `/rules/${enc(id)}`),
    startPeriod: (day?: string, note?: string) => send("POST", "/cycle/start", { day, note }),
    notePeriod: (note: string | null) => send("PUT", "/cycle/note", { note }),
    endPeriod: (day?: string) => send("POST", "/cycle/end", { day }),
    logCycleDay: (b: Partial<Omit<CycleDay, "id" | "by" | "at">>) => send("PUT", "/cycle/day", b),
    addPet: (b: { name: string; kind?: string }) => send("POST", "/pets", b),
    addPetEvent: (id: string, b: { kind: PetEvent["kind"]; day?: string; note?: string; weightKg?: number | null; due?: string }) => send("POST", `/pets/${enc(id)}/events`, b),
    ask: (question: string) => send("PUT", "/weekly/question", { question }),
    answer: (text: string) => send("PUT", "/weekly/answer", { text }),
    seeSlip: (id: string) => send("POST", `/slips/${enc(id)}/seen`),
    heartSlip: (id: string, on: boolean) => send("PUT", `/slips/${enc(id)}/heart`, { on }),
    closeWant: (whose: Side, how: string, day?: string) => send("POST", "/want/close", { whose, how, day }),
    shelf: () => send<{ items: ShelfItem[]; agent: string }>("GET", "/shelf"),
    addShelf: (b: Partial<ShelfFields> & { kind: ShelfKind; state?: ShelfState }) => send("POST", "/shelf", b),
    editShelf: (id: string, b: Partial<ShelfFields>) => send("PATCH", `/shelf/${enc(id)}`, b),
    moveShelf: (id: string, state: ShelfState) => send("PUT", `/shelf/${enc(id)}/state`, { state }),
    thinkShelf: (id: string, text: string) => send("PUT", `/shelf/${enc(id)}/thought`, { text }),
    cookedShelf: (id: string) => send("POST", `/shelf/${enc(id)}/cooked`, {}),
    removeShelf: (id: string) => send("DELETE", `/shelf/${enc(id)}`),
    stickers: () => send<{ stickers: Sticker[]; pages: ColouringPage[]; agent: string }>("GET", "/stickers"),
    giveSticker: (kind: StickerKind, why: string) => send("POST", "/stickers", { kind, why }),
    takeBackSticker: (id: string) => send("DELETE", `/stickers/${enc(id)}`),
    fillPage: (id: string, shape: number, colour: string | null) => send("PUT", `/pages/${enc(id)}/fill`, { shape, colour }),
    exportUrl: `${base}/export`,
    importBundle: (bundle: unknown) => sendOnce<{ imported: { part: Part; added: number; kept: number; skipped: { list: string; id: string; why: string }[] }[] }>("POST", "/import", bundle),
  };
}
export type KeepApi = ReturnType<typeof keepFor>;

/** This page's own machine's Keep. */
export const keepApi = keepFor(LOCAL);
/** The Keep the page is showing: set by KeepView for the machine picked at the top. */
export const KeepContext = createContext<KeepApi>(keepApi);
export const useKeep = () => useContext(KeepContext);

export const isSealed = (a: Answer | Sealed | null): a is Sealed => Boolean(a && "sealed" in a);
export const hasCounts = (c: Counts | { error: string }): c is Counts => "care" in c;
