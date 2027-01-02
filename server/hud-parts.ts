import type { ContextInfo, DeviceKind, HudPart } from "./protocol.js";
import type { CardField, HomeState, Orb } from "./home.js";
import type { LedgerDay, Sticker } from "./keep.js";
import type { RoutinesOverview } from "./orchestrator.js";
import { addDays, daysBetween, localParts, zone } from "./keep-check.js";
import { windowWords } from "./context.js";

// What each line of the agent's HUD says (hud.ts decides when). Each part takes what it needs and
// gives back its words, with no clock and no state of its own, so a test can ask for any moment.
// "you" is the agent and "they" the person, as in the tools. Everything a person or agent wrote
// is escaped and cut short: it's a glance, and the tools have the rest.

/** A line of the HUD. */
export interface HudLine {
  part: HudPart;
  /** In front of it, in a column of its own ("Today"). */
  label: string;
  /** Its words; more than one only for "From them". */
  words: string[];
  /** The same said in a sentence, for a HUD with nothing else in it. */
  short: string;
  /** Two lines with the same key say the same thing, so the second isn't worth showing. */
  key: string;
}

const HOUR = 3_600_000;
const COLUMN = 12;
/** Things they left named one by one; past this, how many more. */
const MAX_FROM = 3;
const MAX_COMING = 3;

export const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c] ?? c);
const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) || 0 : 0);

/** At most `max` letters of something, on one line, escaped. */
export function clip(s: string, max = 60): string {
  const t = s.replace(/\s+/g, " ").trim();
  return esc(t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t);
}
const quote = (s: string, max = 60) => `"${clip(s, max)}"`;

/** "20 minutes", "9 hours", "2 days". */
export function span(milliseconds: number): string {
  const say = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
  const min = Math.max(0, Math.round(milliseconds / 60_000));
  if (min < 60) return say(min, "minute");
  const h = Math.floor(min / 60);
  return h < 48 ? say(h, "hour") : say(Math.floor(h / 24), "day");
}

const weekdayOf = (day: string, style: "long" | "short" = "long") => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: style, timeZone: "UTC" });
const dateOf = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** "08:12" today, "Friday 23:10" within the week, "3 Dec 23:10" before. */
function clockOf(iso: string, now: Date, tz: string): string {
  const at = localParts(new Date(iso), tz);
  const today = localParts(now, tz).day;
  if (at.day === today) return at.time;
  return `${daysBetween(at.day, today) < 7 ? weekdayOf(at.day) : dateOf(at.day)} ${at.time}`;
}

/** "today", "tomorrow", "on Monday". */
function dayWords(day: string, today: string): string {
  const n = daysBetween(today, day);
  return n === 0 ? "today" : n === 1 ? "tomorrow" : `on ${weekdayOf(day)}`;
}

// ---- The top line: the time, and where they are ----

export interface TimeFacts {
  now: Date;
  /** When you two last talked in this chat; null in one that has just begun; undefined when it isn't known. */
  talked?: string | null;
  /** When you last talked anywhere on this machine. */
  talkedAnywhere?: string | null;
  device?: DeviceKind | null;
  /** The window was compacted since the last HUD. */
  squished?: boolean;
  /** A routine woke the agent: where the person is, and what a reply does on their side. */
  routine?: { lastSeenAt: string | null; awayMinutes: number; rings: { phone: boolean; sound: boolean } | null; passedOn?: boolean };
}

/** Under this long they count as being there. */
const AROUND_MINUTES = 10;

export function timeWords(f: TimeFacts, tz = zone()): string {
  const { day, time } = localParts(f.now, tz);
  const out = [`${weekdayOf(day)} ${dateOf(day)}, ${time}`];
  if (f.squished) out.push("your window was just compacted");
  if (f.routine) {
    const r = f.routine;
    out.push("a routine woke you");
    const away = r.awayMinutes >= AROUND_MINUTES;
    if (!away) out.push("they're around");
    else if (r.lastSeenAt) out.push(`they've been away since ${clockOf(r.lastSeenAt, f.now, tz)}`);
    out.push(ringWords(r.rings, r.passedOn ?? false));
    return out.join(" · ");
  }
  const t = f.now.getTime();
  if (f.talked === null) out.push("a new chat");
  const last = f.talked ?? f.talkedAnywhere;
  if (last && t - ms(last) >= 60_000) {
    // They talked with you in another chat meanwhile: then it's only this one that has waited.
    const elsewhere = f.talked && f.talkedAnywhere && ms(f.talkedAnywhere) - ms(f.talked) > HOUR;
    if (f.talked !== undefined) out.push(`${span(t - ms(last))} since you last talked${elsewhere ? " here" : ""}`);
  }
  if (f.device) out.push(deviceWords(f.device));
  return out.join(" · ");
}

export const deviceWords = (d: DeviceKind) => `they're on their ${d}`;

/** What a reply does on their side while they're away. */
function ringWords(rings: { phone: boolean; sound: boolean } | null, passedOn: boolean): string {
  if (!rings) return passedOn ? "your reply may ring their phone" : "your reply waits here, with no notification";
  const where = rings.phone ? "their phone" : "their computer";
  return rings.sound ? `your reply will ring ${where}` : `your reply reaches ${where} without a sound (quiet hours)`;
}

export const windowLine = (info: ContextInfo): HudLine => ({ part: "window", label: "", words: [windowWords(info)], short: windowWords(info), key: "" });

// ---- Them: the card they keep ----

/** How long a card says how they are now; after that it's old news. */
const CARD_HOURS = 24;
const CARD_SHOWN: CardField[] = ["energy", "room", "outfit", "hair", "nails", "note"];

/** What their card says that was set in the last day. Its key moves only when they set it themselves. */
export function themLine(h: HomeState, now: Date, tz = zone()): HudLine | null {
  const { card } = h;
  const fresh = CARD_SHOWN.flatMap((field) => {
    const value = card.fields[field];
    const at = card.stamps?.[field] ?? card.updatedAt;
    return value && at && now.getTime() - ms(at) < CARD_HOURS * HOUR ? [{ field, value, at }] : [];
  }).slice(0, 4);
  if (!fresh.length) return null;
  const set = fresh.map((f) => f.at).sort().at(-1)!;
  const words = `${fresh.map((f) => (f.field === "note" ? quote(f.value) : `${f.field}: ${clip(f.value, 40)}`)).join(" · ")} (set ${clockOf(set, now, tz)})`;
  return { part: "them", label: "Them", words: [words], short: `their card: ${words}`, key: card.by?.kind === "you" ? (card.updatedAt ?? "") : "" };
}

// ---- From them: what they left since ----

export interface FromItem {
  /** Names it, so it's told once. */
  key: string;
  words: string;
  /** Still waits for you: told again each time they come back until you've looked. */
  waits?: boolean;
}

/** Hearts and stickers older than this aren't news, whether or not they were told. */
const NEWS_HOURS = 48;

/** What they left on Home and in Keep: notes you haven't looked at, slips, hearts on yours, stickers. */
export function leftForYou(h: HomeState | null, d: LedgerDay | null, stickers: Sticker[], now: Date): FromItem[] {
  const recent = (iso: string) => now.getTime() - ms(iso) < NEWS_HOURS * HOUR;
  const out: FromItem[] = [];
  for (const n of h?.notes ?? []) {
    if (n.from !== "you" || ms(n.createdAt) <= ms(h!.checks.lookedAt)) continue;
    const words = n.text || n.transcript;
    out.push({ key: `note:${n.id}`, waits: true, words: `left ${words ? `a note on Home: ${quote(words)}` : n.audio ? "a voice note on Home" : "a picture on Home"}` });
  }
  for (const s of d?.strip?.slips ?? []) if (!s.seen && !s.removed) out.push({ key: `slip:${s.id}`, waits: true, words: `left you a slip in Keep: ${quote(s.text)}` });
  for (const s of d?.strip?.left ?? []) if (s.heart && !s.removed && recent(s.heart.at)) out.push({ key: `heart:${s.id}`, words: `hearted your slip ${quote(s.text, 40)}` });
  for (const s of stickers) if (s.by.kind === "you" && !s.removed && recent(s.at)) out.push({ key: `sticker:${s.id}`, words: `gave you a ${s.kind} sticker: ${quote(s.why)}` });
  return out;
}

/** `reactions`: what the page queued, like `❤️ on "Sleep well"`. */
export function fromLine(reactions: string[], items: FromItem[]): HudLine | null {
  const all = [...reactions.map((r) => `reacted ${clip(r, 90)}`), ...items.map((i) => i.words)];
  if (!all.length) return null;
  const words = all.slice(0, MAX_FROM);
  if (all.length > words.length) words[words.length - 1] += `, and ${all.length - words.length} more`;
  return { part: "from", label: "From them", words, short: `they ${words.join(", and they ")}`, key: "" };
}

// ---- You, Home: the mantel as they see it ----

const orbWords = (o: Orb) => `${o.energy ?? "calm"} ${o.colors.join(" and ")} orb`;

export function homeLine(h: HomeState, stale: boolean, now: Date): HudLine {
  const m = h.mantel;
  const line = (words: string, short: string): HudLine => ({ part: "home", label: "You, Home", words: [words], short, key: m.updatedAt ?? "" });
  const says = m.note ?? m.mood ?? m.thoughts;
  const looks = [m.orb && orbWords(m.orb), m.room && `in the ${m.room}`, says && quote(says, 50)].filter((x): x is string => Boolean(x));
  if (!m.updatedAt || !looks.length) return line("your mantel isn't set yet, so they find it empty", "your mantel on Home isn't set yet, so they find it empty");
  const age = now.getTime() - ms(m.updatedAt);
  const ask = stale ? ". Still true? mantel still_true says so, or change it" : "";
  return line(`${looks.join(", ")}${age >= HOUR ? ` (${span(age)} old)` : ""}${ask}`, `you look like this on Home: ${looks.join(", ")} (${span(age)} old)${ask}`);
}

// ---- Today: the day in Keep's Ledger ----

/** `greeted`: doors their greeting ticked just now. */
export function todayLine(d: LedgerDay, greeted: string[] = []): HudLine | null {
  const out: string[] = [];
  if (d.doors?.length) {
    const open = d.doors.filter((x) => !x.tick).map((x) => x.label);
    out.push(open.length ? `doors ${d.doors.length - open.length} of ${d.doors.length} (open: ${names(open)})` : "every door ticked");
  }
  const routines = d.routines ?? [];
  const pending = routines.flatMap((r) => (r.status.state === "pending" ? [`${clip(r.label, 30)} open${r.status.until ? ` until ${r.status.until}` : ""}`] : []));
  const later = routines.flatMap((r) => (r.status.state === "later" ? [`${clip(r.label, 30)} from ${r.status.from}`] : []));
  out.push(...some(pending, 3), ...some(later, 1));
  const missed = routines.filter((r) => r.status.state === "missed").map((r) => r.label);
  if (missed.length) out.push(`missed: ${names(missed)}`);
  if (d.tally?.open.length) out.push(...some(d.tally.open.map((o) => `${o.owes === "agent" ? "you owe them" : "they owe you"} ${quote(o.what, 40)}`), 2));
  if (d.pairs) {
    for (const [what, p] of [["win", d.pairs.win], ["true thing", d.pairs.true]] as const) if (p.you && !p.agent) out.push(`their ${what} is written, yours isn't yet`);
  }
  if (d.errors.length) out.push(`couldn't read: ${names([...new Set(d.errors.map((e) => e.part))])}`);
  const key = `${d.day} ${out.join(" · ")}`;
  if (greeted.length) out.unshift(`their greeting ticked ${names(greeted)}`);
  if (!out.length) return null;
  const words = out.join(" · ");
  return { part: "today", label: "Today", words: [words], short: `today: ${words}`, key };
}

/** "a, b and c", at most four named. */
function names(list: string[]): string {
  const shown = list.slice(0, 4).map((x) => clip(x, 30));
  if (list.length > shown.length) shown.push(`${list.length - shown.length} more`);
  return shown.length < 2 ? shown.join("") : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
}

/** The first `max`, and how many more in the last. */
function some(list: string[], max: number): string[] {
  const shown = list.slice(0, max);
  if (list.length > max) shown[max - 1] += ` (and ${list.length - max} more)`;
  return shown;
}

// ---- Coming up ----

const COMING_DAYS = 7;

/** Countdowns and the pet's dates within the week, and this session's next routine within a day. */
export function comingLine(h: HomeState | null, d: LedgerDay | null, routines: RoutinesOverview | null, sessionId: string | null, now: Date, tz = zone()): HudLine | null {
  const today = localParts(now, tz).day;
  const end = addDays(today, COMING_DAYS);
  const dated: { day: string; words: string }[] = [];
  const passed: string[] = [];
  for (const c of h?.countdowns ?? []) {
    if (c.date < today) passed.push(`${quote(c.label, 40)} passed on ${dateOf(c.date)} and is still up`);
    else if (c.date <= end) dated.push({ day: c.date, words: `${clip(c.label, 40)} ${dayWords(c.date, today)}` });
  }
  for (const pet of d?.pets ?? [])
    for (const e of pet.due) if (e.due && e.due <= end) dated.push({ day: e.due, words: `${clip(pet.name, 30)}'s ${e.kind} ${e.due < today ? `was due ${dateOf(e.due)}` : `due ${dayWords(e.due, today)}`}` });
  dated.sort((a, b) => a.day.localeCompare(b.day));
  const named = [...dated.map((x) => x.words), ...passed].slice(0, MAX_COMING);

  const next = (routines?.routines ?? [])
    .filter((r) => r.enabled && !r.done && r.nextRun && r.target.kind === "session" && r.target.sessionId === sessionId)
    .filter((r) => ms(r.nextRun) > now.getTime() && ms(r.nextRun) - now.getTime() < 24 * HOUR)
    .sort((a, b) => ms(a.nextRun) - ms(b.nextRun))[0];
  const all = [...named];
  if (next) {
    const at = localParts(new Date(next.nextRun!), tz);
    all.push(`your routine ${quote(next.name, 40)} at ${at.time}${at.day === today ? "" : " tomorrow"}`);
  }
  if (!all.length) return null;
  // A routine that runs often isn't news each time it has run, so it's left out of the key.
  return { part: "coming", label: "Coming up", words: [all.join(" · ")], short: `coming up: ${all.join(" · ")}`, key: named.join(" · ") };
}

// ---- Your mods: the status lines the person sees under the message box ----

const MAX_MODS = 4;
// Terminal colours, which a status line may carry.
const COLOURS = /\u001b\[[0-9;]*[A-Za-z]/g;

/** Each mod's status line. A number that ticks over in one isn't news. */
export function modsLine(status: Iterable<[string, string]>): HudLine | null {
  const list = [...status].map(([plugin, text]) => [plugin, text.replace(COLOURS, "").replace(/\s+/g, " ").trim()] as const).filter(([, text]) => text);
  if (!list.length) return null;
  const words = list.slice(0, MAX_MODS).map(([plugin, text]) => `${clip(plugin, 30)}: ${clip(text, 60)}`).join(" · ");
  return { part: "mods", label: "Your mods", words: [words], short: `your mods: ${words}`, key: words.replace(/\d+/g, "#") };
}

// ---- In reach ----

export type ReachId = "voice" | "gif" | "background" | "react" | "home" | "keep";

/** What it's called, and how many days pass before it's the one you haven't thought of in a while. */
const REACH: Record<ReachId, { say: string; days: number; tool: RegExp }> = {
  voice: { say: "voice note", days: 3, tool: /^mcp__resonant__voice_note$/ },
  gif: { say: "gif", days: 3, tool: /^mcp__resonant__gif$/ },
  react: { say: "react", days: 1, tool: /^mcp__resonant__react$/ },
  home: { say: "Home", days: 1, tool: /^mcp__home__/ },
  keep: { say: "Keep", days: 1, tool: /^mcp__keep__/ },
  background: { say: "background", days: 30, tool: /^mcp__resonant__background$/ },
};

/** Which of them a tool call was, or null. */
export const reachOf = (tool: string): ReachId | null => (Object.keys(REACH) as ReachId[]).find((id) => REACH[id].tool.test(tool)) ?? null;

/** What works right now, the longest unused first. Never counts, and never says when. */
export function reachLine(works: ReachId[], used: Partial<Record<ReachId, string>>, now: Date): HudLine | null {
  if (!works.length) return null;
  const waited = (id: ReachId) => (used[id] ? (now.getTime() - ms(used[id])) / (REACH[id].days * 24 * HOUR) : Infinity);
  const order = Object.keys(REACH);
  const sorted = [...works].sort((a, b) => (waited(b) === waited(a) ? order.indexOf(a) - order.indexOf(b) : waited(b) - waited(a)));
  const words = sorted.map((id) => REACH[id].say).join(" · ");
  return { part: "reach", label: "In reach", words: [words], short: `in reach: ${words}`, key: "" };
}

// ---- Putting it together ----

/** The HUD as the agent reads it. One line alone is a sentence after the time; more get a row each. */
export function composeHud(top: string, lines: HudLine[]): string {
  const wrap = (body: string) => `<resonant-hud>\n${body}\n</resonant-hud>`;
  if (!lines.length) return top ? wrap(top) : "";
  if (lines.length === 1 && lines[0]!.part !== "reach") return wrap([top, lines[0]!.short].filter(Boolean).join(" · "));
  const rows = lines.flatMap((l) => (l.label ? l.words.map((w, i) => `${(i ? "" : l.label).padEnd(COLUMN)}${w}`) : []));
  const head = [top, ...lines.filter((l) => !l.label).flatMap((l) => l.words)].filter(Boolean).join(" · ");
  return wrap([head, ...rows].filter(Boolean).join("\n"));
}
