// What a watcher waits for. Pure functions, so the tests can drive them with any clock.
//
// The idea comes from Resonant 3's trigger evaluator (presence, presence transitions,
// time windows), cut down to what makes sense for a coding tool: whether you are
// around, and when.

export type Weekday = "sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat";
export const WEEKDAYS: Weekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

export type Condition =
  /** No page has seen you for at least this many minutes. */
  | { type: "away"; minutes: number }
  /** You just came back after at least this many minutes away. Checked the moment you return. */
  | { type: "back"; minutes: number }
  /** Local time is between after and before ("HH:MM"). A window may cross midnight. No before: any time after. */
  | { type: "time"; after: string; before?: string }
  /** Only on these days. */
  | { type: "days"; days: Weekday[] };

export interface ConditionContext {
  /** Local time of day in minutes since midnight. */
  minuteOfDay: number;
  weekday: Weekday;
  /** Minutes since a page last saw you. */
  awayMinutes: number;
  /** Set only while handling a return: how long you were away before it. */
  returnedAfterMinutes: number | null;
}

/** Every condition must hold. A watcher with none never fires on its own. */
export function conditionsMet(conditions: Condition[], ctx: ConditionContext): boolean {
  if (conditions.length === 0) return false;
  return conditions.every((c) => met(c, ctx));
}

/** A watcher that waits for you to come back is checked when you return, not on the clock. */
export const waitsForReturn = (conditions: Condition[]) => conditions.some((c) => c.type === "back");

function met(c: Condition, ctx: ConditionContext): boolean {
  switch (c.type) {
    case "away":
      return ctx.awayMinutes >= c.minutes;
    case "back":
      return ctx.returnedAfterMinutes !== null && ctx.returnedAfterMinutes >= c.minutes;
    case "time":
      return inWindow(ctx.minuteOfDay, c.after, c.before);
    case "days":
      return c.days.includes(ctx.weekday);
    default:
      return false;
  }
}

export function parseClock(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h <= 23 && min <= 59 ? h * 60 + min : null;
}

function inWindow(now: number, after: string, before?: string): boolean {
  const start = parseClock(after);
  if (start === null) return false;
  if (!before) return now >= start;
  const end = parseClock(before);
  if (end === null) return false;
  return start <= end ? now >= start && now < end : now >= start || now < end;
}

/** Check and tidy conditions that came from the page. Throws a message meant for people. */
export function cleanConditions(input: unknown): Condition[] {
  if (!Array.isArray(input) || input.length === 0) throw new Error("A watcher needs at least one condition.");
  if (input.length > 8) throw new Error("That's too many conditions for one watcher.");
  return input.map((raw): Condition => {
    const c = (raw ?? {}) as Record<string, unknown>;
    switch (c.type) {
      case "away":
      case "back": {
        const minutes = Math.round(Number(c.minutes));
        if (!Number.isFinite(minutes) || minutes < 1 || minutes > 60 * 24 * 14) {
          throw new Error("Away time must be between 1 minute and 14 days.");
        }
        return { type: c.type, minutes };
      }
      case "time": {
        if (parseClock(c.after) === null) throw new Error("Give the start of the time window as HH:MM.");
        if (c.before !== undefined && c.before !== "" && parseClock(c.before) === null) {
          throw new Error("Give the end of the time window as HH:MM.");
        }
        return c.before ? { type: "time", after: String(c.after), before: String(c.before) } : { type: "time", after: String(c.after) };
      }
      case "days": {
        const days = Array.isArray(c.days) ? c.days.filter((d): d is Weekday => WEEKDAYS.includes(d as Weekday)) : [];
        if (days.length === 0) throw new Error("Pick at least one day.");
        return { type: "days", days: WEEKDAYS.filter((d) => days.includes(d)) };
      }
      default:
        throw new Error("Unknown condition.");
    }
  });
}

/** Local minute-of-day and weekday for a moment, in a time zone (or the server's own). */
export function localClock(at: Date, timeZone?: string): { minuteOfDay: number; weekday: Weekday } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const weekday = get("weekday").toLowerCase().slice(0, 3) as Weekday;
  return { minuteOfDay: Number(get("hour")) * 60 + Number(get("minute")), weekday };
}
