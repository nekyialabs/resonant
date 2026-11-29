// Paced one-time tips: a short note about something Resonant can do, at most one a day, the first
// an hour after this browser first opened Resonant, each shown until it's closed (or its action
// used), never again after. "No more tips" turns them off for this browser. What was shown and
// closed is kept in this browser only (localStorage), so a phone and a desk each have their own.
//
// The pacing is an explicit state machine: one `TipState`, one `step(state, event)` that returns
// the next state and what to do (show, save). No flags that could disagree with each other.

export interface TipDef {
  id: string;
  /** Only on a device with a keyboard (the tip names a shortcut). */
  keyboard?: boolean;
}

/** The tips, in the order they're offered. Their words are in components/Tips.tsx. */
export const TIPS: TipDef[] = [{ id: "btw" }, { id: "palette", keyboard: true }, { id: "select-reply" }, { id: "edit-from-here" }, { id: "shortcuts", keyboard: true }];

export const FIRST_AFTER_MS = 60 * 60_000;

/** What's kept between visits. */
export interface TipHistory {
  /** When this browser first opened Resonant (ms). */
  firstSeen: number;
  /** Tips closed or used, never shown again. */
  done: string[];
  /** The tip on screen, until it's closed: shown again on the next visit. */
  current: string | null;
  /** The day (YYYY-MM-DD, this device's time) the last tip was first shown. */
  lastDay: string | null;
  off: boolean;
}

export type TipState =
  | { kind: "loading" }
  | { kind: "off"; history: TipHistory }
  | { kind: "resting"; history: TipHistory }
  | { kind: "showing"; tip: string; history: TipHistory };

export type TipEvent =
  /** History read from storage (or null: never been here). */
  | { type: "loaded"; history: TipHistory | null; now: number }
  /** Time to look again: on open, when the page comes back into view, now and then. */
  | { type: "check"; now: number; keyboard: boolean }
  | { type: "close" }
  /** The tip's own button was used: as good as closed. */
  | { type: "used" }
  | { type: "stop" };

export type TipEffect = { type: "save"; history: TipHistory };

export function dayOf(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** The next tip this device should get, or null. */
export function nextTip(h: TipHistory, keyboard: boolean): string | null {
  return TIPS.find((t) => !h.done.includes(t.id) && (keyboard || !t.keyboard))?.id ?? null;
}

export function step(state: TipState, event: TipEvent): { state: TipState; effects: TipEffect[] } {
  const stay = { state, effects: [] as TipEffect[] };
  switch (event.type) {
    case "loaded": {
      if (state.kind !== "loading") return stay;
      const history = event.history ?? { firstSeen: event.now, done: [], current: null, lastDay: null, off: false };
      return { state: history.off ? { kind: "off", history } : { kind: "resting", history }, effects: event.history ? [] : [{ type: "save", history }] };
    }
    case "check": {
      if (state.kind !== "resting") return stay;
      const h = state.history;
      // A tip still waiting to be closed comes back as it was.
      if (h.current && !h.done.includes(h.current)) return { state: { kind: "showing", tip: h.current, history: h }, effects: [] };
      if (event.now - h.firstSeen < FIRST_AFTER_MS) return stay;
      const today = dayOf(event.now);
      if (h.lastDay === today) return stay;
      const tip = nextTip(h, event.keyboard);
      if (!tip) return stay;
      const history = { ...h, current: tip, lastDay: today };
      return { state: { kind: "showing", tip, history }, effects: [{ type: "save", history }] };
    }
    case "close":
    case "used": {
      if (state.kind !== "showing") return stay;
      const history = { ...state.history, current: null, done: [...state.history.done, state.tip] };
      return { state: { kind: "resting", history }, effects: [{ type: "save", history }] };
    }
    case "stop": {
      if (state.kind === "loading" || state.kind === "off") return stay;
      const history = { ...state.history, current: null, off: true };
      return { state: { kind: "off", history }, effects: [{ type: "save", history }] };
    }
  }
}

const KEY = "clod.tips";

export function readHistory(): TipHistory | null {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as TipHistory | null;
    if (!raw || typeof raw.firstSeen !== "number" || !Array.isArray(raw.done)) return null;
    return { firstSeen: raw.firstSeen, done: raw.done.filter((x) => typeof x === "string"), current: raw.current ?? null, lastDay: raw.lastDay ?? null, off: Boolean(raw.off) };
  } catch {
    return null;
  }
}

export function writeHistory(h: TipHistory) {
  try {
    localStorage.setItem(KEY, JSON.stringify(h));
  } catch {
    // storage refused: tips just start over next time
  }
}
