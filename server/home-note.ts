import { homeNoteSetting } from "./clod-settings.js";
import type { HomeState } from "./home.js";
import { homeBackend } from "./home-tools.js";
import { addDays, localParts, zone } from "./keep-check.js";

// When the agent's mantel on Home has gone stale: unchanged and unchecked for a while. The HUD
// (hud.ts) then asks softly if it's still true, at most once each morning, afternoon and evening.
// Nothing else on Home calls the agent back (issue #33). A look, or "still true" on the mantel, is
// enough to quiet it.

/** How long the mantel can go unchanged (and unchecked) before the HUD asks. */
export const MANTEL_STALE_HOURS = 6;
/** Where each part of the day starts, in local hours. Before morning still counts as the evening before. */
const MORNING = 5;
const AFTERNOON = 12;
const EVENING = 17;

export type DayPart = "morning" | "afternoon" | "evening";

/** The part of the day `at` falls in, and its key ("2026-12-12 morning"): the HUD asks once per key. */
export function dayPart(at: Date, tz = zone()): { part: DayPart; key: string } {
  const { day, time } = localParts(at, tz);
  const hour = Number(time.slice(0, 2));
  if (hour < MORNING) return { part: "evening", key: `${addDays(day, -1)} evening` };
  const part: DayPart = hour < AFTERNOON ? "morning" : hour < EVENING ? "afternoon" : "evening";
  return { part, key: `${day} ${part}` };
}

/** Whether the HUD here has the "You, Home" line. */
export function homeNoteOn(): boolean {
  return homeNoteSetting() && homeBackend() !== null;
}

const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) || 0 : 0);

/** Whether the mantel has gone stale: its last change, a "still true" and a look all count as checked. */
export function mantelStale(h: HomeState, now = new Date()): boolean {
  const checked = Math.max(ms(h.mantel.updatedAt), ms(h.checks.stillTrueAt), ms(h.checks.lookedAt));
  return now.getTime() - checked > MANTEL_STALE_HOURS * 3_600_000;
}
