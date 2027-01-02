import { createSdkMcpServer, tool } from "./sdk.js";
import { serverInstructions } from "./agent-guide.js";
import { z } from "zod";
import type { Condition, Weekday } from "./conditions.js";
import { Invalid, NotFound, type Orchestrator, type Routine, type RoutineView, type Schedule, type Target } from "./orchestrator.js";

// Routine tools Resonant gives every session it runs, so Claude has full control of routines,
// timers and watchers: list, add, change (times, prompts, where they go, on or off), delete.
// They act on the same list as the Routines page, which updates live. Runs started by them
// ask before using tools, like any session, unless the routine has its own permission mode.
// Claude can give one Ask, Accept edits or Plan first. Full access only the person can give,
// on the Routines page, and Claude can't change what a Full access routine sends or where.

export const ROUTINE_SERVER = "routines";
export const ROUTINE_TOOLS = ["list", "add", "change", "delete"].map((t) => `mcp__${ROUTINE_SERVER}__${t}`);

let backend: Orchestrator | null = null;
/** index.ts hands over the orchestrator once it exists. */
export function setRoutineBackend(orchestrator: Orchestrator): void {
  backend = orchestrator;
}

/** The routines on this machine, and when the person was last seen. Null when they aren't running here. */
export const routinesNow = () => backend?.overview() ?? null;

export interface ToolContext {
  /** This session's id, once Claude Code has given it. */
  sessionId: () => string | null;
  cwd: string;
}

const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

const ABOUT = `Routines are prompts Resonant sends to a Claude Code session later, without anyone typing them. The person sees and edits the same list on Resonant's Routines page.
- routine: on a schedule (5-part cron, at most every 5 minutes).
- timer: once, at a time (at, or in_minutes).
- watcher: when the person has been away (away_minutes) or has just come back (back_after_minutes), optionally only between times and on some days; then it rests for cooldown_minutes.
Each one goes to this session by default, or to a new session in a folder (new_session: true), or to another session (session_id). The prompt arrives as a user message headed [Resonant · "name" · why]. If the session is busy then, it waits and retries every minute for up to 6 hours.
Runs ask before using tools, so one that needs tools waits for the person to approve them, unless it has its own mode: acceptEdits (edits files without asking, still asks before commands) or plan (writes a plan, nothing changes). The mode lasts for that run only. Full access can only be set by the person on the Routines page.`;

const scheduleFields = {
  cron: z.string().max(100).optional().describe('For a routine: 5-part cron in the person\'s time zone, like "0 9 * * 1-5" (weekdays 09:00).'),
  at: z
    .string()
    .max(40)
    .optional()
    .describe('For a timer: when. "2026-11-27 09:00" means local time in the person\'s zone; an ISO time with Z or an offset is exact.'),
  in_minutes: z.number().positive().max(60 * 24 * 365).optional().describe("For a timer: this many minutes from now (instead of at)."),
  away_minutes: z.number().int().min(1).optional().describe("For a watcher: fires once the person has been away this long."),
  back_after_minutes: z.number().int().min(1).optional().describe("For a watcher: fires when the person comes back after at least this long away."),
  between: z
    .object({ after: z.string().describe("HH:MM"), before: z.string().optional().describe("HH:MM; may be earlier than after to cross midnight") })
    .nullable()
    .optional()
    .describe("For a watcher: only in this time window. null removes it."),
  days: z.array(z.enum(DAYS)).nullable().optional().describe("For a watcher: only on these days. null removes it."),
  cooldown_minutes: z.number().int().min(5).optional().describe("For a watcher: rest this long after running (default 120)."),
};

const targetFields = {
  new_session: z.boolean().optional().describe("true: start a new session each time (in folder, or this session's folder)."),
  folder: z.string().max(1000).optional().describe("Folder for a new session."),
  session_id: z.string().optional().describe("Continue this other session instead of this one."),
};

const modeField = z
  .enum(["default", "acceptEdits", "plan"])
  .nullable()
  .optional()
  .describe("Permission mode for its runs: default (ask before acting), acceptEdits, or plan. null: as the session would have it, except Full access: a routine you set up or change asks before acting instead.");

const KIND = z.enum(["routine", "timer", "watcher"]);
const KIND_TO_SCHEDULE = { routine: "cron", timer: "once", watcher: "when" } as const;
const SCHEDULE_TO_KIND = { cron: "routine", once: "timer", when: "watcher" } as const;

type ScheduleArgs = { kind?: z.infer<typeof KIND> } & { [K in keyof typeof scheduleFields]?: z.infer<(typeof scheduleFields)[K]> };
type TargetArgs = { [K in keyof typeof targetFields]?: z.infer<(typeof targetFields)[K]> };

export function routineServer(ctx: ToolContext) {
  return createSdkMcpServer({
    name: ROUTINE_SERVER,
    version: "1.0.0",
    instructions: serverInstructions("routines"),
    tools: [
      tool(
        "list",
        `List every routine, timer and watcher in Resonant, with ids, schedules, where each goes and when it runs next. Also gives the current time and time zone, and this session's id.\n\n${ABOUT}`,
        {},
        async () => answer(() => listText(need(), ctx)),
      ),
      tool(
        "add",
        `Add a routine, timer or watcher.\n\n${ABOUT}`,
        {
          kind: KIND,
          prompt: z.string().min(1).max(20_000).describe("What to send. Write it so it makes sense arriving later on its own."),
          name: z.string().max(80).optional().describe("Short name the person sees. Defaults to the prompt's first line."),
          ...scheduleFields,
          ...targetFields,
          mode: modeField,
          enabled: z.boolean().optional().describe("false adds it paused."),
        },
        async (args) =>
          answer(() => {
            const o = need();
            const body = {
              name: args.name,
              prompt: args.prompt,
              enabled: args.enabled,
              mode: args.mode ?? null,
              schedule: buildSchedule(args, null, o),
              target: buildTarget(args, null, ctx),
            };
            const r = o.create(body, { kind: "claude", sessionId: ctx.sessionId() });
            return `Added ${describe(view(o, r.id), o)}`;
          }),
      ),
      tool(
        "change",
        `Change any routine, timer or watcher by id: its name, prompt, schedule, where it goes, or enabled (false pauses it, true turns it back on). Give only what changes; schedule fields left out keep their values. Giving kind switches it, so give that kind's fields too.\n\n${ABOUT}`,
        {
          id: z.string().describe("From list."),
          kind: KIND.optional(),
          prompt: z.string().min(1).max(20_000).optional(),
          name: z.string().max(80).optional(),
          ...scheduleFields,
          ...targetFields,
          this_session: z.boolean().optional().describe("true: send it to this session from now on."),
          mode: modeField,
          enabled: z.boolean().optional(),
        },
        async (args) =>
          answer(() => {
            const o = need();
            const existing = o.get(args.id);
            if (!existing) throw new NotFound();
            const patch: Record<string, unknown> = {};
            if (args.name !== undefined) patch.name = args.name;
            if (args.prompt !== undefined) patch.prompt = args.prompt;
            if (args.enabled !== undefined) patch.enabled = args.enabled;
            if (args.kind !== undefined || Object.keys(scheduleFields).some((k) => (args as Record<string, unknown>)[k] !== undefined)) {
              patch.schedule = buildSchedule(args, existing, o);
            }
            if (args.this_session || args.new_session !== undefined || args.folder !== undefined || args.session_id !== undefined) {
              patch.target = buildTarget(args.this_session ? {} : args, args.this_session ? null : existing, ctx);
            }
            if (args.mode !== undefined) patch.mode = args.mode;
            guardFullAccess(existing, patch);
            o.update(args.id, patch, "claude");
            return `Changed ${describe(view(o, args.id), o)}`;
          }),
      ),
      tool(
        "delete",
        "Delete a routine, timer or watcher by id. To stop one for a while instead, use change with enabled: false.",
        { id: z.string().describe("From list.") },
        async (args) =>
          answer(() => {
            const o = need();
            const r = o.get(args.id);
            if (!r) throw new NotFound();
            o.remove(args.id);
            return `Deleted "${r.name}".`;
          }),
      ),
    ],
  });
}

/**
 * Full access is the person's to give. On a routine that has it, Claude may pause it, rename
 * it, move its time or lower its mode, but not change what it sends, where, or turn it back on.
 */
function guardFullAccess(existing: Routine, patch: Record<string, unknown>): void {
  if (existing.mode !== "bypassPermissions" || "mode" in patch) return;
  const changes = (key: keyof Routine) => key in patch && JSON.stringify(patch[key]) !== JSON.stringify(existing[key]);
  if (changes("prompt") || changes("target") || (patch.enabled === true && !existing.enabled)) {
    throw new Invalid(
      "This one runs with Full access, which only the person can give. Ask them to change it on the Routines page, or lower its mode first (mode: default, acceptEdits or plan).",
    );
  }
}

function need(): Orchestrator {
  if (!backend) throw new Error("Routines aren't running in this Resonant.");
  return backend;
}

async function answer(fn: () => string) {
  try {
    return { content: [{ type: "text" as const, text: fn() }] };
  } catch (err) {
    const text = err instanceof NotFound ? "No routine has that id. Call list to see them." : err instanceof Error ? err.message : String(err);
    return { content: [{ type: "text" as const, text }], isError: true };
  }
}

/** Turn the tool's flat fields into the orchestrator's schedule, keeping what isn't given. */
export function buildSchedule(args: ScheduleArgs, existing: Routine | null, _o: Pick<Orchestrator, "timeZone">): Schedule {
  const kind = args.kind ? KIND_TO_SCHEDULE[args.kind] : existing?.schedule.kind;
  if (!kind) throw new Invalid("Say which kind: routine, timer or watcher.");
  const old = existing?.schedule.kind === kind ? existing.schedule : null;
  if (kind === "cron") {
    const cron = args.cron ?? (old?.kind === "cron" ? old.cron : undefined);
    if (!cron) throw new Invalid('A routine needs cron, like "0 9 * * 1-5".');
    return { kind, cron };
  }
  if (kind === "once") {
    if (args.in_minutes !== undefined) return { kind, at: new Date(Date.now() + args.in_minutes * 60_000).toISOString() };
    const at = args.at ?? (old?.kind === "once" ? old.at : undefined);
    if (!at) throw new Invalid("A timer needs at or in_minutes.");
    return { kind, at };
  }
  const prev = old?.kind === "when" ? old.conditions : [];
  const presence: Condition | undefined =
    args.away_minutes !== undefined
      ? { type: "away", minutes: args.away_minutes }
      : args.back_after_minutes !== undefined
        ? { type: "back", minutes: args.back_after_minutes }
        : prev.find((c) => c.type === "away" || c.type === "back");
  const window: Condition | undefined =
    args.between === null ? undefined : args.between ? { type: "time", ...args.between } : prev.find((c) => c.type === "time");
  const days: Condition | undefined =
    args.days === null ? undefined : args.days ? { type: "days", days: args.days as Weekday[] } : prev.find((c) => c.type === "days");
  if (!presence) throw new Invalid("A watcher needs away_minutes or back_after_minutes.");
  const conditions = [presence, window, days].filter((c): c is Condition => Boolean(c));
  return { kind, conditions, cooldownMinutes: args.cooldown_minutes ?? (old?.kind === "when" ? old.cooldownMinutes : 120) };
}

/** Where it goes: another session, a new session, or (by default) this session. */
export function buildTarget(args: TargetArgs, existing: Routine | null, ctx: ToolContext): Target {
  if (args.session_id) return { kind: "session", sessionId: args.session_id };
  if (args.new_session || (args.folder && args.new_session !== false)) {
    const folder = args.folder ?? (existing?.target.kind === "new" ? existing.target.cwd : ctx.cwd);
    return { kind: "new", cwd: folder };
  }
  if (existing && args.new_session === undefined) return existing.target;
  const id = ctx.sessionId();
  if (!id) return { kind: "new", cwd: ctx.cwd };
  return { kind: "session", sessionId: id };
}

function view(o: Orchestrator, id: string): RoutineView {
  return o.overview().routines.find((r) => r.id === id)!;
}

function describe(r: RoutineView, o: Orchestrator): string {
  const s = r.schedule;
  const when =
    s.kind === "cron"
      ? `cron "${s.cron}"`
      : s.kind === "once"
        ? `at ${local(s.at, o.timeZone)}`
        : `${s.conditions
            .map((c) =>
              c.type === "away"
                ? `away ${c.minutes} min`
                : c.type === "back"
                  ? `back after ${c.minutes} min`
                  : c.type === "time"
                    ? `between ${c.after} and ${c.before ?? "midnight"}`
                    : `on ${c.days.join(",")}`,
            )
            .join(", ")}, rests ${s.cooldownMinutes} min`;
  const where = r.target.kind === "new" ? `new session in ${r.target.cwd}` : `session ${r.target.sessionId}`;
  const state = !r.enabled ? "paused" : r.done ? "done" : r.waitingSince ? `waiting (${r.waitingReason})` : r.nextRun ? `next ${local(r.nextRun, o.timeZone)}` : "on";
  const mode = r.mode ? `; mode ${r.mode === "bypassPermissions" ? "Full access (set by the person)" : r.mode}` : "";
  return `${SCHEDULE_TO_KIND[s.kind]} "${r.name}" (id ${r.id}): ${when} → ${where}${mode}; ${state}.`;
}

function listText(o: Orchestrator, ctx: ToolContext): string {
  const { routines, timeZone } = o.overview();
  const lines = [
    `Now: ${local(new Date().toISOString(), timeZone)} (${timeZone}). This session: ${ctx.sessionId() ?? "not saved yet"}, folder ${ctx.cwd}.`,
    routines.length ? `${routines.length} in Resonant:` : "No routines, timers or watchers yet.",
  ];
  for (const r of routines) {
    const who = r.madeBy?.kind === "claude" ? (r.madeBy.sessionId === ctx.sessionId() ? "made by you in this session" : "made by Claude") : "made by the person";
    lines.push(`- ${describe(r, o)} ${who}.`, `  prompt: ${r.prompt.length > 300 ? `${r.prompt.slice(0, 300)}…` : r.prompt}`);
  }
  return lines.join("\n");
}

function local(iso: string, timeZone: string): string {
  return new Date(iso).toLocaleString("en-GB", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
}

/** Routines in a line or two, for the space tool. Null when routines aren't running here. */
export function routinesGlance(sessionId: string | null): string | null {
  if (!backend) return null;
  const { routines } = backend.overview();
  if (!routines.length) return "none yet";
  const here = routines.filter((r) => r.target.kind === "session" && r.target.sessionId === sessionId);
  const on = routines.filter((r) => r.enabled && !r.done).length;
  const lines = [`${routines.length} in Resonant, ${on} on; ${here.length} come back to this session.`];
  for (const r of here) lines.push(`- ${describe(r, backend)}`);
  return lines.join("\n");
}
