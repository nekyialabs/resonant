import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Cron } from "croner";
import { config } from "./config.js";
import { cleanConditions, conditionsMet, localClock, waitsForReturn, type Condition } from "./conditions.js";
import { isSessionId } from "./sessions.js";
import type { PermissionMode } from "./protocol.js";

// The scheduled orchestrator: Resonant's routines, timers and watchers, rebuilt for Claude Code.
//
//   Routine  a prompt on a cron schedule ("weekdays at 9:00")
//   Timer    a prompt once, at a set moment
//   Watcher  a prompt when something is true ("I've been away 2 hours"), then rests for a cooldown
//
// Each one sends its prompt either to a new session in a folder or to an existing session.
// Ideas kept from Resonant 3: mark a run before it starts so two ticks can't double-fire, and
// when the session is busy, wait and retry every minute instead of dropping the prompt.
// Each one can carry its own permission mode, so a routine that needs tools doesn't sit waiting
// for an approval nobody is there to give. Without one, a run takes the session's mode as before.
// Everything lives in data/routines.json.

export type Target = { kind: "new"; cwd: string } | { kind: "session"; sessionId: string };

export type Schedule =
  | { kind: "cron"; cron: string }
  | { kind: "once"; at: string }
  | { kind: "when"; conditions: Condition[]; cooldownMinutes: number };

export interface Routine {
  id: string;
  name: string;
  prompt: string;
  target: Target;
  schedule: Schedule;
  enabled: boolean;
  /**
   * The permission mode its runs use. Absent: a new session takes Resonant's default mode and a
   * session it continues keeps its own. Continuing a session, the mode lasts for that run only.
   */
  mode?: PermissionMode | null;
  createdAt: string;
  updatedAt: string;
  lastRunAt: string | null;
  /** The session the last run went to. */
  lastSessionId: string | null;
  /** Due, but the session couldn't take a prompt yet. Retried every minute. */
  waitingSince: string | null;
  waitingReason: string | null;
  /** A timer that has gone off. */
  done: boolean;
  /** Made by Claude from a session (its routine tools), or by you on the page when absent. */
  madeBy?: { kind: "claude"; sessionId: string | null } | null;
  /**
   * Claude made it, or last changed what it sends, where, or its mode, and you haven't saved it
   * on the page since. Its runs never take Full access from the session or Resonant's defaults, so a
   * session that only asks before acting can't use a routine to act without asking.
   */
  claudeChanged?: boolean;
}

/** Who is making a change: you on the Routines page, or Claude with its routine tools. */
export type ChangedBy = "person" | "claude";

export type RunReason = "schedule" | "manual" | "retry";
export type RunOutcome = "started" | "waiting" | "skipped" | "failed";

export interface Run {
  id: string;
  routineId: string;
  name: string;
  at: string;
  reason: RunReason;
  outcome: RunOutcome;
  sessionId: string | null;
  detail: string | null;
}

export interface RoutineView extends Routine {
  nextRun: string | null;
}

export interface RoutinesOverview {
  routines: RoutineView[];
  runs: Run[];
  presence: { lastSeenAt: string; awayMinutes: number };
  timeZone: string;
}

/** How the orchestrator reaches Claude Code. The Hub implements it; tests use a fake. */
export interface Driver {
  /** Start a new session in a folder. Resolves with its id once Claude Code gives one. */
  startNew(cwd: string, text: string, mode?: PermissionMode, opts?: RunLimits): Promise<string>;
  /**
   * Send to an existing session, in this mode for this run when given. Resolves with a reason
   * to wait if it can't take a prompt now.
   */
  /**
   * Null when the prompt went in. `wait` when the session can't take it now (the run waits and retries);
   * with `never`, it will never take one (a home session), so the run fails at once instead of waiting.
   */
  sendTo(sessionId: string, text: string, mode?: PermissionMode, opts?: RunLimits): Promise<{ wait: string; never?: boolean } | null>;
  /** Something in the list changed: tell open pages. */
  changed(): void;
}

/** Limits on a run, beyond its mode. */
export interface RunLimits {
  /** With no mode of its own, don't take Full access from the session or the defaults: ask instead. */
  noFullAccess?: boolean;
}

export interface OrchestratorOptions {
  file?: string;
  now?: () => Date;
  timeZone?: string;
  /** How often to check timers, watchers and waiting runs. */
  tickMs?: number;
}

const MAX_RUNS = 200;
const MAX_ROUTINES = 100;
const WAIT_LIMIT_MS = 6 * 60 * 60_000;
const MISSED_LIMIT_MS = 12 * 60 * 60_000;
const MIN_GAP_MS = 5 * 60_000;
/** Page activity closer together than this doesn't count as having been away. */
const RETURN_GAP_MINUTES = 5;

interface Stored {
  version: 1;
  routines: Routine[];
  runs: Run[];
  lastSeenAt: string | null;
}

export class Orchestrator {
  private routines: Routine[] = [];
  private runs: Run[] = [];
  private lastSeenAt: Date;
  private readonly jobs = new Map<string, Cron>();
  private readonly firing = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  private started = false;
  private readonly file: string;
  private readonly now: () => Date;
  readonly timeZone: string;

  constructor(
    private readonly driver: Driver,
    private readonly opts: OrchestratorOptions = {},
  ) {
    this.file = opts.file ?? path.join(config.dataDir, "routines.json");
    this.now = opts.now ?? (() => new Date());
    this.timeZone = validZone(opts.timeZone ?? process.env.RESONANT_TIMEZONE) ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const stored = this.load();
    this.routines = stored.routines;
    this.runs = stored.runs;
    // After a restart, count "away" from the last time a page saw you, or from now.
    this.lastSeenAt = stored.lastSeenAt ? new Date(stored.lastSeenAt) : this.now();
  }

  start(): void {
    this.started = true;
    for (const r of this.routines) this.schedule(r);
    this.timer = setInterval(() => void this.tick(), this.opts.tickMs ?? 30_000);
    this.timer.unref();
  }

  stop(): void {
    this.started = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const job of this.jobs.values()) job.stop();
    this.jobs.clear();
    this.save();
  }

  overview(): RoutinesOverview {
    return {
      routines: this.routines.map((r) => ({ ...r, nextRun: this.nextRun(r) })),
      runs: this.runs,
      presence: { lastSeenAt: this.lastSeenAt.toISOString(), awayMinutes: this.awayMinutes() },
      timeZone: this.timeZone,
    };
  }

  get(id: string): Routine | undefined {
    return this.routines.find((r) => r.id === id);
  }

  create(body: unknown, madeBy: Routine["madeBy"] = null): Routine {
    if (this.routines.length >= MAX_ROUTINES) throw new Invalid(`There are already ${MAX_ROUTINES} routines. Delete some first.`);
    const fields = this.clean(body, null);
    const at = this.now().toISOString();
    const routine: Routine = {
      id: crypto.randomUUID(),
      ...fields,
      createdAt: at,
      updatedAt: at,
      lastRunAt: null,
      lastSessionId: null,
      waitingSince: null,
      waitingReason: null,
      done: false,
      madeBy,
      ...(madeBy?.kind === "claude" ? { claudeChanged: true } : {}),
    };
    this.routines.push(routine);
    this.schedule(routine);
    this.changed();
    return routine;
  }

  update(id: string, body: unknown, by: ChangedBy = "person"): Routine {
    const routine = this.get(id);
    if (!routine) throw new NotFound();
    const patch = (body ?? {}) as Record<string, unknown>;
    const fields = this.clean({ ...routine, ...patch }, routine);
    const timingChanged =
      JSON.stringify(fields.schedule) !== JSON.stringify(routine.schedule) || JSON.stringify(fields.target) !== JSON.stringify(routine.target);
    const whatChanged =
      fields.prompt !== routine.prompt || JSON.stringify(fields.target) !== JSON.stringify(routine.target) || (fields.mode ?? null) !== (routine.mode ?? null);
    Object.assign(routine, fields, { updatedAt: this.now().toISOString() });
    // Claude changing what it sends, where or how marks it; you saving the whole form on the page clears that.
    if (by === "claude" && whatChanged) routine.claudeChanged = true;
    else if (by === "person" && "prompt" in patch) delete routine.claudeChanged;
    if (timingChanged) {
      routine.waitingSince = null;
      routine.waitingReason = null;
      if (routine.schedule.kind === "once") routine.done = false;
    }
    if (!routine.enabled) {
      routine.waitingSince = null;
      routine.waitingReason = null;
    }
    this.schedule(routine);
    this.changed();
    return routine;
  }

  remove(id: string): void {
    const i = this.routines.findIndex((r) => r.id === id);
    if (i < 0) throw new NotFound();
    this.jobs.get(id)?.stop();
    this.jobs.delete(id);
    this.routines.splice(i, 1);
    this.changed();
  }

  /**
   * A session carries on under a new id (after /clear): it is the same conversation, so the
   * routines, timers and watchers aimed at it follow it, each keeping its mode (Full access the
   * person gave stays given). Returns how many moved.
   */
  followSession(from: string, to: string): number {
    if (!from || !to || from === to) return 0;
    let moved = 0;
    for (const r of this.routines) {
      if (r.target.kind === "session" && r.target.sessionId === from) {
        r.target = { kind: "session", sessionId: to };
        moved++;
      }
      // Claude made it there: still "made by you in this session" to Claude after the switch.
      if (r.madeBy?.kind === "claude" && r.madeBy.sessionId === from) r.madeBy = { ...r.madeBy, sessionId: to };
    }
    if (moved) {
      console.log(`[routines] ${moved} moved from session ${from} to ${to}, which it carries on as`);
      this.changed();
    }
    return moved;
  }

  /** Run one now, whatever its schedule says. */
  async runNow(id: string): Promise<Run | undefined> {
    const routine = this.get(id);
    if (!routine) throw new NotFound();
    return this.fire(routine, "manual");
  }

  /** A page saw you (a key, a click, the tab coming back into view). */
  notePresence(): void {
    const now = this.now();
    const gap = (now.getTime() - this.lastSeenAt.getTime()) / 60_000;
    this.lastSeenAt = now;
    if (gap >= RETURN_GAP_MINUTES) {
      this.save();
      void this.checkWatchers(Math.floor(gap));
    }
  }

  /** Check timers, watchers and waiting runs. Runs on an interval; tests call it directly. */
  async tick(): Promise<void> {
    const now = this.now().getTime();
    const due: Promise<unknown>[] = [];
    for (const r of [...this.routines]) {
      if (!r.enabled || this.firing.has(r.id)) continue;
      if (r.waitingSince) {
        if (now - Date.parse(r.waitingSince) > WAIT_LIMIT_MS) {
          this.log(r, "retry", "skipped", null, `Still couldn't start after 6 hours (${r.waitingReason ?? "busy"}), so this run was skipped.`);
          r.waitingSince = null;
          r.waitingReason = null;
          if (r.schedule.kind === "once") r.done = true;
          this.changed();
        } else {
          due.push(this.fire(r, "retry"));
        }
        continue;
      }
      if (r.schedule.kind === "once" && !r.done) {
        const at = Date.parse(r.schedule.at);
        if (at > now) continue;
        if (now - at > MISSED_LIMIT_MS) {
          r.done = true;
          this.log(r, "schedule", "skipped", null, "Resonant was off when this was due.");
          this.changed();
        } else {
          due.push(this.fire(r, "schedule"));
        }
      }
    }
    due.push(this.checkWatchers(null));
    await Promise.all(due);
  }

  private async checkWatchers(returnedAfterMinutes: number | null): Promise<void> {
    const now = this.now();
    const ctx = {
      ...localClock(now, this.timeZone),
      awayMinutes: this.awayMinutes(),
      returnedAfterMinutes,
    };
    const due: Promise<unknown>[] = [];
    for (const r of this.routines) {
      if (r.schedule.kind !== "when" || !r.enabled || r.waitingSince || this.firing.has(r.id)) continue;
      // Watchers that wait for your return are checked only when you return, and the others only on the clock.
      if (waitsForReturn(r.schedule.conditions) !== (returnedAfterMinutes !== null)) continue;
      if (r.lastRunAt && now.getTime() - Date.parse(r.lastRunAt) < r.schedule.cooldownMinutes * 60_000) continue;
      if (conditionsMet(r.schedule.conditions, ctx)) due.push(this.fire(r, "schedule"));
    }
    await Promise.all(due);
  }

  private async fire(r: Routine, reason: RunReason): Promise<Run | undefined> {
    if (this.firing.has(r.id)) return undefined;
    this.firing.add(r.id);
    const text = this.promptFor(r, reason);
    try {
      if (r.target.kind === "new") {
        // Mark it run before starting, so a slow start can't let the next tick fire it again.
        this.markRun(r, reason);
        const sessionId = await this.driver.startNew(r.target.cwd, text, r.mode ?? undefined, this.limits(r));
        r.lastSessionId = sessionId;
        return this.log(r, reason, "started", sessionId, null);
      }
      const wait = await this.driver.sendTo(r.target.sessionId, text, r.mode ?? undefined, this.limits(r));
      if (wait?.never) {
        // Waiting won't help (a home session Resonant never opens): fail now, not after hours of retries.
        this.markRun(r, reason);
        return this.log(r, reason, "failed", r.target.sessionId, wait.wait);
      }
      if (wait) {
        // A run by hand doesn't queue: you're here, so say why and let you try again.
        if (reason === "manual") return this.log(r, reason, "skipped", r.target.sessionId, wait.wait);
        const first = !r.waitingSince;
        if (first) r.waitingSince = this.now().toISOString();
        r.waitingReason = wait.wait;
        // Log the wait once, not on every retry.
        if (first) return this.log(r, reason, "waiting", r.target.sessionId, wait.wait);
        return undefined;
      }
      this.markRun(r, reason);
      r.lastSessionId = r.target.sessionId;
      return this.log(r, reason, "started", r.target.sessionId, null);
    } catch (err) {
      this.markRun(r, reason);
      return this.log(r, reason, "failed", null, err instanceof Error ? err.message : String(err));
    } finally {
      this.firing.delete(r.id);
      this.changed();
    }
  }

  private limits(r: Routine): RunLimits | undefined {
    return r.claudeChanged ? { noFullAccess: true } : undefined;
  }

  private markRun(r: Routine, reason: RunReason): void {
    // Running a timer by hand is a try-out; it still goes off at its time.
    if (r.schedule.kind === "once" && (reason !== "manual" || r.waitingSince)) r.done = true;
    r.lastRunAt = this.now().toISOString();
    r.waitingSince = null;
    r.waitingReason = null;
  }

  private promptFor(r: Routine, reason: RunReason): string {
    let why: string;
    if (reason === "manual") why = "run by hand";
    else if (r.schedule.kind === "cron") why = "scheduled run";
    else if (r.schedule.kind === "once") why = "timer";
    else {
      const away = this.awayMinutes();
      why = waitsForReturn(r.schedule.conditions) ? "watcher: you're back" : `watcher: away ${duration(away)}`;
    }
    return `[Resonant · "${r.name}" · ${why}]\n\n${r.prompt}`;
  }

  private log(r: Routine, reason: RunReason, outcome: RunOutcome, sessionId: string | null, detail: string | null): Run {
    const run: Run = { id: crypto.randomUUID(), routineId: r.id, name: r.name, at: this.now().toISOString(), reason, outcome, sessionId, detail };
    this.runs.unshift(run);
    this.runs.length = Math.min(this.runs.length, MAX_RUNS);
    const where = sessionId ? ` in ${sessionId}` : "";
    console.log(`[routines] ${outcome}: "${r.name}" (${reason})${where}${detail ? ` — ${detail}` : ""}`);
    return run;
  }

  private schedule(r: Routine): void {
    this.jobs.get(r.id)?.stop();
    this.jobs.delete(r.id);
    if (r.schedule.kind !== "cron" || !r.enabled || !this.started) return;
    const job = new Cron(r.schedule.cron, { timezone: this.timeZone, protect: true }, () => {
      const current = this.get(r.id);
      if (current?.enabled && !current.waitingSince) void this.fire(current, "schedule");
    });
    this.jobs.set(r.id, job);
  }

  private nextRun(r: Routine): string | null {
    if (!r.enabled) return null;
    if (r.waitingSince) return null;
    if (r.schedule.kind === "cron") {
      const job = this.jobs.get(r.id);
      if (job) return job.nextRun()?.toISOString() ?? null;
      // Not started (tests): work it out without scheduling anything.
      const probe = new Cron(r.schedule.cron, { timezone: this.timeZone, paused: true });
      const next = probe.nextRun(this.now());
      probe.stop();
      return next?.toISOString() ?? null;
    }
    if (r.schedule.kind === "once") return r.done ? null : r.schedule.at;
    if (r.lastRunAt) {
      const rested = Date.parse(r.lastRunAt) + r.schedule.cooldownMinutes * 60_000;
      if (rested > this.now().getTime()) return new Date(rested).toISOString();
    }
    return null;
  }

  private awayMinutes(): number {
    return Math.max(0, Math.floor((this.now().getTime() - this.lastSeenAt.getTime()) / 60_000));
  }

  /** Check what the page sent. Throws a message meant for people. */
  private clean(body: unknown, existing: Routine | null) {
    const b = (body ?? {}) as Record<string, unknown>;
    const prompt = typeof b.prompt === "string" ? b.prompt.trim() : "";
    if (!prompt) throw new Invalid("Write the prompt to send.");
    if (prompt.length > 20_000) throw new Invalid("That prompt is too long.");
    let name = typeof b.name === "string" ? b.name.trim() : "";
    if (!name) name = prompt.split("\n")[0].slice(0, 60);
    if (name.length > 80) throw new Invalid("Keep the name under 80 characters.");
    return {
      name,
      prompt,
      target: cleanTarget(b.target),
      schedule: this.cleanSchedule(b.schedule, existing),
      enabled: b.enabled !== false,
      mode: cleanMode(b.mode),
    };
  }

  private cleanSchedule(input: unknown, existing: Routine | null): Schedule {
    const s = (input ?? {}) as Record<string, unknown>;
    switch (s.kind) {
      case "cron": {
        const cron = typeof s.cron === "string" ? s.cron.trim().replace(/\s+/g, " ") : "";
        checkCron(cron, this.timeZone);
        return { kind: "cron", cron };
      }
      case "once": {
        const at = typeof s.at === "string" ? parseTime(s.at, this.timeZone) : NaN;
        if (!Number.isFinite(at)) throw new Invalid("Pick a date and time for the timer.");
        const iso = new Date(at).toISOString();
        const unchanged = existing?.schedule.kind === "once" && existing.schedule.at === iso;
        if (!unchanged && at < this.now().getTime() - 60_000) throw new Invalid("That time has already passed.");
        return { kind: "once", at: iso };
      }
      case "when": {
        let conditions: Condition[];
        try {
          conditions = cleanConditions(s.conditions);
        } catch (err) {
          throw new Invalid((err as Error).message);
        }
        if (conditions.filter((c) => c.type === "away" || c.type === "back").length > 1) {
          throw new Invalid("Use one away or back condition per watcher.");
        }
        const cooldown = s.cooldownMinutes === undefined ? 120 : Math.round(Number(s.cooldownMinutes));
        if (!Number.isFinite(cooldown) || cooldown < 5 || cooldown > 60 * 24 * 30) {
          throw new Invalid("The rest between runs must be between 5 minutes and 30 days.");
        }
        return { kind: "when", conditions, cooldownMinutes: cooldown };
      }
      default:
        throw new Invalid("Choose when it runs.");
    }
  }

  private changed(): void {
    this.save();
    this.driver.changed();
  }

  private load(): Stored {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, "utf8")) as Partial<Stored>;
      return {
        version: 1,
        routines: Array.isArray(raw.routines) ? raw.routines : [],
        runs: Array.isArray(raw.runs) ? raw.runs : [],
        lastSeenAt: typeof raw.lastSeenAt === "string" ? raw.lastSeenAt : null,
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        // Keep a copy of a file that couldn't be read rather than overwrite it.
        console.error(`[routines] Couldn't read ${this.file}; starting empty and keeping the old file as .broken`, err);
        try {
          fs.renameSync(this.file, `${this.file}.broken`);
        } catch {
          // nothing to keep
        }
      }
      return { version: 1, routines: [], runs: [], lastSeenAt: null };
    }
  }

  private save(): void {
    const data: Stored = { version: 1, routines: this.routines, runs: this.runs, lastSeenAt: this.lastSeenAt.toISOString() };
    const tmp = `${this.file}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error("[routines] Couldn't save", err);
    }
  }
}

export class Invalid extends Error {}
export class NotFound extends Error {
  constructor() {
    super("No such routine");
  }
}

const MODES: PermissionMode[] = ["default", "acceptEdits", "plan", "bypassPermissions"];

/** A permission mode, or null for "as the session would have it". */
function cleanMode(input: unknown): PermissionMode | null {
  if (input === undefined || input === null || input === "") return null;
  if (!(MODES as unknown[]).includes(input)) throw new Invalid("Pick a permission mode.");
  return input as PermissionMode;
}

function cleanTarget(input: unknown): Target {
  const t = (input ?? {}) as Record<string, unknown>;
  if (t.kind === "session") {
    if (!isSessionId(t.sessionId)) throw new Invalid("Pick the session to continue.");
    return { kind: "session", sessionId: t.sessionId };
  }
  if (t.kind === "new") {
    const cwd = typeof t.cwd === "string" ? t.cwd.trim() : "";
    if (!cwd) throw new Invalid("Pick the folder for the new session.");
    let isDir = false;
    try {
      isDir = fs.statSync(cwd).isDirectory();
    } catch {
      // missing
    }
    if (!isDir) throw new Invalid(`Folder not found: ${cwd}`);
    return { kind: "new", cwd };
  }
  throw new Invalid("Choose where the prompt goes.");
}

/** Throws unless the expression is a five-field cron that runs at most every five minutes. */
export function checkCron(expr: string, timeZone?: string): Date[] {
  if (expr.split(" ").length !== 5) throw new Invalid("Use a five-part cron expression, like 0 9 * * 1-5.");
  let next: Date[];
  try {
    const probe = new Cron(expr, { timezone: timeZone, paused: true });
    next = probe.nextRuns(4);
    probe.stop();
  } catch {
    throw new Invalid(`That cron expression doesn't parse: ${expr}`);
  }
  if (next.length === 0) throw new Invalid("That schedule never runs.");
  for (let i = 1; i < next.length; i++) {
    if (next[i].getTime() - next[i - 1].getTime() < MIN_GAP_MS) throw new Invalid("A routine can run at most every 5 minutes.");
  }
  return next;
}

/**
 * A moment from text. With an offset or Z it's exact; a bare "2026-11-27 09:00" (or with T)
 * is read as local time in the given zone, the way a person or Claude would mean it.
 */
export function parseTime(text: string, timeZone: string): number {
  const t = text.trim();
  const local = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(t);
  if (!local) return Date.parse(t);
  const [y, mo, d, h, mi, se] = local.slice(1).map((v) => Number(v ?? 0));
  const wall = Date.UTC(y, mo - 1, d, h, mi, se);
  // Find the instant whose wall-clock time in the zone is `wall`: correct by the zone's offset, twice for DST edges.
  let guess = wall;
  for (let i = 0; i < 2; i++) guess = wall - zoneOffset(guess, timeZone);
  return guess;
}

/** The zone's offset from UTC at an instant, in ms. */
function zoneOffset(at: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(at));
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second")) - Math.floor(at / 1000) * 1000;
}

function validZone(zone: string | undefined): string | undefined {
  if (!zone) return undefined;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return zone;
  } catch {
    console.warn(`[routines] Unknown time zone "${zone}", using the computer's own`);
    return undefined;
  }
}

function duration(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  return h < 48 ? `${h}h` : `${Math.floor(h / 24)} days`;
}
