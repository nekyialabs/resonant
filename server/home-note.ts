import { homeNoteSetting } from "./clod-settings.js";
import type { HomeState } from "./home.js";
import { homeBackend } from "./home-tools.js";
import { addDays, localParts, zone } from "./keep-check.js";

// The Home line: a soft, hidden reminder on the person's message, at most once each morning,
// afternoon and evening, and only when Home has gone stale: the agent's mantel unchanged for a
// while, a note from the person it hasn't seen, a countdown whose day has passed, or the person's
// card changed since it last looked. Asked for by the agent on the VPS (issue #33): Keep's line
// came every message and got used; Home had nothing, and its mantel sat ten days out of date.
//
// It never asks for a change for its own sake: a look, or "still true" on the mantel, is enough
// to quiet it. The person never sees it (server/hidden-notes.ts and web/src/transcript.ts take it out).

/** How long the mantel can go unchanged (and unchecked) before the line mentions it. */
export const MANTEL_STALE_HOURS = 6;
/** Where each part of the day starts, in local hours. Before morning still counts as the evening before. */
const MORNING = 5;
const AFTERNOON = 12;
const EVENING = 17;

export type DayPart = "morning" | "afternoon" | "evening";

/** The part of the day `at` falls in, and its key ("2026-12-12 morning"): the line comes once per key. */
export function dayPart(at: Date, tz = zone()): { part: DayPart; key: string } {
  const { day, time } = localParts(at, tz);
  const hour = Number(time.slice(0, 2));
  if (hour < MORNING) return { part: "evening", key: `${addDays(day, -1)} evening` };
  const part: DayPart = hour < AFTERNOON ? "morning" : hour < EVENING ? "afternoon" : "evening";
  return { part, key: `${day} ${part}` };
}

/** Whether messages here can carry the Home line. */
export function homeNoteOn(): boolean {
  return homeNoteSetting() && homeBackend() !== null;
}

const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c] ?? c);
const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) || 0 : 0);

/** "3 hours", "2 days": how long ago, said plainly. */
function age(from: number, now: number): string {
  const h = Math.max(0, Math.floor((now - from) / 3_600_000));
  if (h < 1) return "under an hour";
  if (h < 48) return `${h} hour${h === 1 ? "" : "s"}`;
  const d = Math.floor(h / 24);
  return `${d} days`;
}

/** The first few words of something, quoted, so the agent can tell at a glance if it's still true. */
function firstWords(s: string, words = 8): string {
  const all = s.replace(/\s+/g, " ").trim().split(" ");
  const cut = all.slice(0, words).join(" ");
  return `"${esc(cut)}${all.length > words ? "…" : ""}"`;
}

/** "a, b and c" */
function list(items: string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

const dayName = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/**
 * What's gone stale on Home, one plain sentence each, or [] when nothing has. "you" is the agent
 * and "them" the person, as in the home tools.
 */
export function staleThings(h: HomeState, now = new Date(), tz = zone()): string[] {
  const t = now.getTime();
  const looked = ms(h.checks.lookedAt);
  const out: string[] = [];

  // The mantel: its last change, a "still true", or a look all count as checked.
  const changed = ms(h.mantel.updatedAt);
  const checked = Math.max(changed, ms(h.checks.stillTrueAt), looked);
  if (t - checked > MANTEL_STALE_HOURS * 3_600_000) {
    const m = h.mantel;
    const says = m.note ?? m.mood ?? m.thoughts;
    if (!changed) out.push("Your mantel hasn't been set yet.");
    else out.push(`Your mantel hasn't changed in ${age(changed, t)}${says ? ` (${firstWords(says)})` : ""}.`);
  }

  // Their notes on the wall since your last look.
  const unseen = h.notes.filter((n) => n.from === "you" && ms(n.createdAt) > looked);
  if (unseen.length) {
    const newest = unseen.reduce((a, b) => (ms(b.createdAt) >= ms(a.createdAt) ? b : a));
    const words = newest.text || newest.transcript;
    const what = words ? firstWords(words) : newest.audio ? "a voice note" : "a picture";
    out.push(
      unseen.length === 1
        ? `There's a note from them you haven't seen, from ${age(ms(newest.createdAt), t)} ago (${what}).`
        : `There are ${unseen.length} notes from them you haven't seen; the newest is from ${age(ms(newest.createdAt), t)} ago (${what}).`,
    );
  }

  // Countdowns whose day has passed and that you haven't looked at since.
  const today = localParts(now, tz).day;
  const lookedDay = looked ? localParts(new Date(looked), tz).day : "";
  const passed = h.countdowns.filter((c) => c.date < today && lookedDay <= c.date);
  if (passed.length) {
    const named = passed.map((c) => `"${esc(c.label)}" (${dayName(c.date)})`);
    out.push(`${passed.length === 1 ? "The countdown" : "The countdowns"} ${list(named)} ${passed.length === 1 ? "has" : "have"} passed and ${passed.length === 1 ? "is" : "are"} still up.`);
  }

  // Their card, changed by them since you last looked.
  const card = h.card;
  if (card.by?.kind === "you" && ms(card.updatedAt) > looked) {
    out.push(`They changed their card ${age(ms(card.updatedAt), t)} ago${card.machine ? ` (on ${esc(card.machine)})` : ""}.`);
  }
  return out;
}

/** The line itself, or "" when nothing on Home has gone stale. */
export function homeLine(h: HomeState, now = new Date(), tz = zone()): string {
  const things = staleThings(h, now, tz);
  if (!things.length) return "";
  const { part } = dayPart(now, tz);
  const hm = localParts(now, tz).time;
  const close = "Have a look (home look) and change what has moved. If your mantel still fits, say so with mantel still_true: nothing needs inventing.";
  return `<resonant-home part="${part}" now="${hm}">Home · ${things.join(" ")} ${close}</resonant-home>`;
}

/**
 * The line for the person's message now, or "". Once per part of the day at most: when it comes,
 * that part is used up; when Home is fresh, it stays unused, so a later message can still bring
 * it if Home goes stale before the part ends.
 */
export function homeNoteNow(now = new Date()): string {
  const store = homeBackend();
  if (!store || !homeNoteSetting()) return "";
  try {
    const h = store.get();
    const { key } = dayPart(now);
    if (h.checks.lineFor === key) return "";
    const line = homeLine(h, now);
    if (line) store.markLine(key);
    return line;
  } catch {
    return "";
  }
}
