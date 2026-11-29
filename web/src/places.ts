// Where you were in each session: the message at the top of the view and how far down the view
// it sat, so a session opens there again instead of at the bottom. Saved once scrolling stops,
// never while reading at the bottom (that's where a session opens anyway), and only used when
// nothing new arrived since: a new reply opens the session at the bottom as before. Kept in this
// browser only, for the 30 sessions read most lately.

export interface Place {
  /** The message at the top of the view. */
  uuid: string;
  /** How far below the top of the view it started, in px (negative: partly scrolled past). */
  top: number;
  /** The session's newest message when this was saved. */
  last: string;
  at: number;
}

const KEY = "clod.places";
const KEEP = 30;

function readAll(): Record<string, Place> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, Place>;
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function writeAll(all: Record<string, Place>) {
  try {
    const newest = Object.entries(all)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, KEEP);
    if (newest.length) localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(newest)));
    else localStorage.removeItem(KEY);
  } catch {
    // storage refused: sessions open at the bottom, as before
  }
}

export function savePlace(sessionId: string, place: Place | null) {
  const all = readAll();
  if (place) all[sessionId] = place;
  else if (all[sessionId]) delete all[sessionId];
  else return;
  writeAll(all);
}

/** The place to open at, when one was saved and nothing came in after it. */
export function placeFor(sessionId: string, newest: string | null): Place | null {
  const p = readAll()[sessionId];
  if (!p || typeof p.uuid !== "string" || typeof p.top !== "number" || !newest || p.last !== newest) return null;
  return p;
}

/** The newest message with an id, from a list of shown items. */
export function newestUuid(items: readonly object[]): string | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const u = (items[i] as { uuid?: unknown }).uuid;
    if (typeof u === "string" && u) return u;
  }
  return null;
}
