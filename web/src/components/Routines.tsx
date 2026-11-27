import { useCallback, useEffect, useMemo, useState } from "react";
import { AlarmClock, ArrowUpRight, Eye, Pencil, Play, Plus, Repeat, Server, Sparkles, Trash2 } from "lucide-react";
import type { MachineInfo, ServerMessage, SessionSummary, Socket } from "../api";
import { folderName } from "../SessionView";
import { MenuButton } from "./MenuButton";
import {
  useRoutinesApi,
  WEEKDAYS,
  type Condition,
  type Routine,
  type RoutineInput,
  type RoutinesOverview,
  type Run,
  type Schedule,
  type Weekday,
} from "../routines-api";
import { thumbRef } from "./ui/thumb";
import { Select } from "./ui/Select";
import { ListSkeleton } from "./ui/Skeleton";
import { useAgentName, withAgent } from "../agent";
import { ModePicker, modeInfo } from "./ModePicker";
import type { PermissionMode } from "../../../server/protocol";

// Resonant's orchestrator, for Claude Code: prompts that run on a schedule (routines),
// once at a set time (timers), or when something is true (watchers).

type Kind = Schedule["kind"];

const KINDS: { id: Kind; label: string; plural: string; Icon: typeof Repeat; blurb: string }[] = [
  { id: "cron", label: "Routine", plural: "Routines", Icon: Repeat, blurb: "Runs on a schedule, like weekdays at 9:00." },
  { id: "once", label: "Timer", plural: "Timers", Icon: AlarmClock, blurb: "Runs once, at a time you pick." },
  { id: "when", label: "Watcher", plural: "Watchers", Icon: Eye, blurb: "Runs when something is true, like you've been away for 2 hours, then rests." },
];

const DAY_LABEL: Record<Weekday, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };
const CRON_DAY: Record<Weekday, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

export function RoutinesView({
  socket,
  sessions,
  folders,
  onOpen,
  onMenu,
  machines = [],
  machine,
  onMachine,
}: {
  socket: Socket;
  sessions: SessionSummary[];
  folders: string[];
  onOpen: (sessionId: string) => void;
  onMenu: () => void;
  /** With more than one, a picker in the top bar: each machine runs its own routines. */
  machines?: MachineInfo[];
  machine?: string;
  onMachine?: (id: string) => void;
}) {
  const agent = useAgentName();
  const routinesApi = useRoutinesApi();
  const [data, setData] = useState<RoutinesOverview | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<Routine | "new" | null>(null);
  const [newKind, setNewKind] = useState<Kind>("cron");
  const [, setTick] = useState(0);

  const refresh = useCallback(() => {
    routinesApi
      .list()
      .then((r) => {
        setData(r);
        setError("");
      })
      .catch((err) => setError(err.message));
  }, [routinesApi]);

  useEffect(() => {
    refresh();
    const off = socket.on((msg: ServerMessage) => {
      if (msg.type === "routines_changed") refresh();
    });
    // Keep "in 3 min" fresh.
    const t = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => {
      off();
      clearInterval(t);
    };
  }, [socket, refresh]);

  const titles = useMemo(() => new Map(sessions.map((s) => [s.sessionId, s])), [sessions]);
  const startNew = (kind: Kind) => {
    setNewKind(kind);
    setEditing("new");
  };

  if (editing) {
    return (
      <section className="convo">
        <header className="topbar rt-topbar">
          <MenuButton onClick={onMenu} />
          <div className="crumb">
            <h1 className="crumb-title">{editing === "new" ? "New" : "Edit"}</h1>
          </div>
        </header>
        <div className="scroll">
          <RoutineForm
            initial={editing === "new" ? null : editing}
            initialKind={newKind}
            sessions={sessions}
            folders={folders}
            timeZone={data?.timeZone ?? ""}
            onDone={() => {
              setEditing(null);
              refresh();
            }}
          />
        </div>
      </section>
    );
  }

  const routines = data?.routines ?? [];
  return (
    <section className="convo">
      <header className="topbar rt-topbar">
        <MenuButton onClick={onMenu} />
        <div className="crumb">
          <h1 className="crumb-title">Routines</h1>
        </div>
        {machines.length > 1 && onMachine && (
          <span className="rt-machine" title="Each machine runs its own routines">
            <Select
              variant="bare"
              className="align-end"
              label="Machine"
              icon={<Server size={14} strokeWidth={1.75} aria-hidden="true" />}
              value={machine ?? ""}
              onChange={onMachine}
              options={machines.map((m) => ({ value: m.id, label: m.name, sub: m.online ? undefined : "offline", disabled: !m.online, dot: m.online ? ("on" as const) : ("off" as const) }))}
            />
          </span>
        )}
        <button className="btn primary" onClick={() => startNew("cron")}>
          <Plus size={15} strokeWidth={2} aria-hidden="true" />
          New
        </button>
      </header>
      <div className="scroll">
        <div className="column routines-view">
          {error && <p className="banner error">{error}</p>}
          {!data && !error && <ListSkeleton label="Loading routines" rows={4} />}
          {data && routines.length === 0 && (
            <div className="rt-empty">
              <h2>Let {agent} pick things up on its own</h2>
              <p>Send a prompt to a new session or one you already have, on a schedule, at a set time, or when something happens.</p>
              <div className="rt-starters">
                {KINDS.map(({ id, label, Icon, blurb }) => (
                  <button key={id} className="rt-starter" onClick={() => startNew(id)}>
                    <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
                    <span className="rt-starter-name">{label}</span>
                    <span className="rt-starter-blurb">{blurb}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {KINDS.map(({ id, plural }) => {
            const list = routines.filter((r) => r.schedule.kind === id);
            if (!list.length) return null;
            return (
              <section key={id} className="rt-group" aria-label={plural}>
                <h2 className="uv-h">{plural}</h2>
                <ul className="rt-list">
                  {list.map((r) => (
                    <RoutineCard key={r.id} r={r} titles={titles} onOpen={onOpen} onEdit={() => setEditing(r)} onChanged={refresh} onError={setError} />
                  ))}
                </ul>
              </section>
            );
          })}
          {data && data.runs.length > 0 && <RecentRuns runs={data.runs} onOpen={onOpen} titles={titles} />}
          {data && (
            <p className="rt-foot">
              Times are in {data.timeZone}. {data.presence.awayMinutes < 2 ? "You're here now." : `Last saw you ${span(data.presence.awayMinutes)} ago.`} Runs ask before using tools, like
              any session, so one may wait for you in the sidebar, unless you give it its own permission mode.
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

function RoutineCard({
  r,
  titles,
  onOpen,
  onEdit,
  onChanged,
  onError,
}: {
  r: Routine;
  titles: Map<string, SessionSummary>;
  onOpen: (id: string) => void;
  onEdit: () => void;
  onChanged: () => void;
  onError: (msg: string) => void;
}) {
  const routinesApi = useRoutinesApi();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [note, setNote] = useState("");
  const act = (p: Promise<unknown>) => {
    setBusy(true);
    p.then(onChanged)
      .catch((err) => onError(err.message))
      .finally(() => setBusy(false));
  };
  const Icon = KINDS.find((k) => k.id === r.schedule.kind)!.Icon;
  const state = r.waitingSince ? (
    <span className="rt-state waiting">Waiting: {r.waitingReason ?? "busy"}</span>
  ) : !r.enabled ? (
    <span className="rt-state">Paused</span>
  ) : r.done ? (
    <span className="rt-state">Done</span>
  ) : r.nextRun ? (
    <span className="rt-state">
      {r.schedule.kind === "when" ? "Resting until" : "Next"} {when(r.nextRun)}
    </span>
  ) : r.schedule.kind === "when" ? (
    <span className="rt-state">Watching</span>
  ) : null;

  return (
    <li className={`rt-card ${r.enabled && !r.done ? "" : "off"}`}>
      <div className="rt-top">
        <Icon className="rt-icon" size={16} strokeWidth={1.75} aria-hidden="true" />
        <span className="rt-name">{r.name}</span>
        <label className="rt-switch" title={r.enabled ? "On: click to pause" : "Paused: click to turn on"}>
          <input type="checkbox" role="switch" checked={r.enabled} disabled={busy} onChange={(e) => act(routinesApi.update(r.id, { enabled: e.target.checked }))} />
          <span aria-hidden="true" />
          <span className="sr-only">{r.enabled ? "On" : "Paused"}</span>
        </label>
      </div>
      <p className="rt-when">{describeSchedule(r.schedule)}</p>
      <p className="rt-where">{describeTarget(r, titles)}</p>
      {r.mode && r.mode !== "default" && <ModeTag mode={r.mode} />}
      {r.madeBy?.kind === "claude" && (
        // Name the conversation only when it isn't the one the routine continues (named just above).
        <MadeBy sessionId={r.target.kind === "session" && r.target.sessionId === r.madeBy.sessionId ? null : r.madeBy.sessionId} titles={titles} onOpen={onOpen} />
      )}
      <div className="rt-meta">
        {state}
        {r.lastRunAt && (
          <span>
            Last ran {when(r.lastRunAt)}
            {r.lastSessionId && (
              <>
                {" · "}
                <button className="inline-btn" onClick={() => onOpen(r.lastSessionId!)}>
                  Open
                  <ArrowUpRight size={12} strokeWidth={1.75} aria-hidden="true" />
                </button>
              </>
            )}
          </span>
        )}
      </div>
      <div className="rt-acts">
        <button
          className="btn sm"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setNote("");
            routinesApi
              .run(r.id)
              .then(({ run }) => {
                if (run && run.outcome !== "started") setNote(run.detail ?? "It didn't start.");
                else if (run?.sessionId) onOpen(run.sessionId);
                onChanged();
              })
              .catch((err) => onError(err.message))
              .finally(() => setBusy(false));
          }}
        >
          <Play size={13} strokeWidth={1.75} aria-hidden="true" />
          Run now
        </button>
        <button className="btn sm muted" disabled={busy} onClick={onEdit}>
          <Pencil size={13} strokeWidth={1.75} aria-hidden="true" />
          Edit
        </button>
        {confirming ? (
          <span className="rt-confirm" role="group" aria-label="Delete this?">
            Delete?
            <button className="btn sm danger" disabled={busy} data-busy={busy || undefined} onClick={() => act(routinesApi.remove(r.id))}>
              Delete
            </button>
            <button className="btn sm muted" onClick={() => setConfirming(false)}>
              Keep
            </button>
          </span>
        ) : (
          <button className="btn sm muted" disabled={busy} onClick={() => setConfirming(true)} aria-label={`Delete ${r.name}`}>
            <Trash2 size={13} strokeWidth={1.75} aria-hidden="true" />
          </button>
        )}
      </div>
      {note && <p className="rt-note">{note}</p>}
    </li>
  );
}

/** A routine with a mode of its own says so on its card. Ask before acting, the usual, doesn't. */
function ModeTag({ mode }: { mode: PermissionMode }) {
  const m = modeInfo(mode);
  const Icon = m.icon;
  return (
    <p className={`rt-mode-tag mode-${mode}`}>
      <Icon size={12} strokeWidth={1.75} aria-hidden="true" />
      <span className="sr-only">Permission mode: </span>
      {m.label}
    </p>
  );
}

/** What a routine's runs will do about asking, under its mode picker. */
function modeHint(mode: PermissionMode, where: "new" | "session", agent: string): string {
  const what =
    mode === "default"
      ? "Runs ask before using tools, so one that needs a tool waits for you in the sidebar."
      : mode === "acceptEdits"
        ? "Runs edit files without asking. They still wait for you before running a command."
        : mode === "plan"
          ? "Runs look around and write a plan, then wait for you to approve it. Nothing changes before that."
          : "Runs never wait for you: Claude can change any file and run any command on this computer.";
  const after = where === "session" ? " Only for the run: the session goes back to its own mode afterwards." : "";
  return withAgent(what, agent) + after;
}

/** Routines Claude set up itself say so, with a way back to the conversation it came from. */
function MadeBy({ sessionId, titles, onOpen }: { sessionId: string | null; titles: Map<string, SessionSummary>; onOpen: (id: string) => void }) {
  const agent = useAgentName();
  const from = sessionId ? titles.get(sessionId) : undefined;
  return (
    <p className="rt-by">
      <Sparkles size={12} strokeWidth={1.75} aria-hidden="true" />
      {from ? (
        <>
          <span className="rt-by-lead">Set up by {agent} in</span>
          <button className="inline-btn" title={from.title} onClick={() => onOpen(sessionId!)}>
            {from.title}
          </button>
        </>
      ) : (
        `Set up by ${agent}`
      )}
    </p>
  );
}

const OUTCOME: Record<Run["outcome"], string> = { started: "Started", waiting: "Waiting", skipped: "Skipped", failed: "Failed" };

function RecentRuns({ runs, onOpen, titles }: { runs: Run[]; onOpen: (id: string) => void; titles: Map<string, SessionSummary> }) {
  const [all, setAll] = useState(false);
  const shown = all ? runs : runs.slice(0, 8);
  return (
    <section className="rt-group" aria-label="Recent runs">
      <h2 className="uv-h">Recent runs</h2>
      <ol className="rt-runs">
        {shown.map((run) => (
          <li key={run.id}>
            <span className={`rt-outcome ${run.outcome}`}>{OUTCOME[run.outcome]}</span>
            <span className="rt-run-name">{run.name}</span>
            <span className="rt-run-at">{when(run.at)}</span>
            {run.detail && <span className="rt-run-detail">{run.detail}</span>}
            {run.sessionId && titles.has(run.sessionId) && (
              <button className="inline-btn muted rt-run-open" onClick={() => onOpen(run.sessionId!)}>
                {titles.get(run.sessionId)!.title}
                <ArrowUpRight size={12} strokeWidth={1.75} aria-hidden="true" />
              </button>
            )}
          </li>
        ))}
      </ol>
      {runs.length > shown.length && (
        <button className="inline-btn muted" onClick={() => setAll(true)}>
          Show {runs.length - shown.length} more
        </button>
      )}
    </section>
  );
}

// ---------- The form ----------

type RepeatKind = "daily" | "weekdays" | "days" | "hours" | "custom";
type Watch = "away" | "back";

interface FormState {
  kind: Kind;
  name: string;
  prompt: string;
  where: "new" | "session";
  cwd: string;
  sessionId: string;
  repeat: RepeatKind;
  time: string;
  days: Weekday[];
  hours: number;
  cron: string;
  at: string;
  watch: Watch;
  amount: number;
  unit: "minutes" | "hours";
  windowOn: boolean;
  after: string;
  before: string;
  daysOn: boolean;
  restHours: number;
  enabled: boolean;
  /** Null until the picker is used: runs keep "as the session would have it" (see Routine.mode). */
  mode: PermissionMode | null;
}

function initialState(r: Routine | null, kind: Kind, folders: string[]): FormState {
  const s: FormState = {
    kind,
    name: "",
    prompt: "",
    where: "new",
    cwd: folders[0] ?? "",
    sessionId: "",
    repeat: "weekdays",
    time: "09:00",
    days: ["mon", "wed", "fri"],
    hours: 4,
    cron: "0 9 * * 1-5",
    at: localInput(new Date(Date.now() + 60 * 60_000)),
    watch: "away",
    amount: 2,
    unit: "hours",
    windowOn: false,
    after: "09:00",
    before: "22:00",
    daysOn: false,
    restHours: 4,
    enabled: true,
    mode: null,
  };
  if (!r) return s;
  s.mode = r.mode ?? null;
  s.kind = r.schedule.kind;
  s.name = r.name;
  s.prompt = r.prompt;
  s.enabled = r.enabled;
  if (r.target.kind === "new") s.cwd = r.target.cwd;
  else {
    s.where = "session";
    s.sessionId = r.target.sessionId;
  }
  const sch = r.schedule;
  if (sch.kind === "cron") {
    s.cron = sch.cron;
    Object.assign(s, readCron(sch.cron));
  } else if (sch.kind === "once") {
    s.at = localInput(new Date(sch.at));
  } else {
    s.restHours = Math.round((sch.cooldownMinutes / 60) * 10) / 10;
    for (const c of sch.conditions) {
      if (c.type === "away" || c.type === "back") {
        s.watch = c.type;
        if (c.minutes % 60 === 0) {
          s.amount = c.minutes / 60;
          s.unit = "hours";
        } else {
          s.amount = c.minutes;
          s.unit = "minutes";
        }
      } else if (c.type === "time") {
        s.windowOn = true;
        s.after = c.after;
        s.before = c.before ?? "";
      } else if (c.type === "days") {
        s.daysOn = true;
        s.days = c.days;
      }
    }
  }
  return s;
}

function buildCron(s: FormState): string {
  const [h, m] = s.time.split(":").map(Number);
  switch (s.repeat) {
    case "daily":
      return `${m} ${h} * * *`;
    case "weekdays":
      return `${m} ${h} * * 1-5`;
    case "days":
      return `${m} ${h} * * ${s.days.map((d) => CRON_DAY[d]).sort().join(",") || "*"}`;
    case "hours":
      return `0 */${Math.max(1, Math.min(23, Math.round(s.hours)))} * * *`;
    default:
      return s.cron.trim();
  }
}

function buildInput(s: FormState): RoutineInput {
  let schedule: Schedule;
  if (s.kind === "cron") schedule = { kind: "cron", cron: buildCron(s) };
  else if (s.kind === "once") schedule = { kind: "once", at: new Date(s.at).toISOString() };
  else {
    const conditions: Condition[] = [{ type: s.watch, minutes: Math.round(s.amount * (s.unit === "hours" ? 60 : 1)) }];
    if (s.windowOn) conditions.push(s.before ? { type: "time", after: s.after, before: s.before } : { type: "time", after: s.after });
    if (s.daysOn) conditions.push({ type: "days", days: s.days });
    schedule = { kind: "when", conditions, cooldownMinutes: Math.round(s.restHours * 60) };
  }
  return {
    name: s.name.trim(),
    prompt: s.prompt,
    target: s.where === "new" ? { kind: "new", cwd: s.cwd.trim() } : { kind: "session", sessionId: s.sessionId },
    schedule,
    enabled: s.enabled,
    mode: s.mode,
  };
}

function RoutineForm({
  initial,
  initialKind,
  sessions,
  folders,
  timeZone,
  onDone,
}: {
  initial: Routine | null;
  initialKind: Kind;
  sessions: SessionSummary[];
  folders: string[];
  timeZone: string;
  onDone: () => void;
}) {
  const agent = useAgentName();
  const routinesApi = useRoutinesApi();
  const [s, setS] = useState<FormState>(() => initialState(initial, initialKind, folders));
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setS((prev) => ({ ...prev, [key]: value }));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{ ok: boolean; error?: string; next: string[] } | null>(null);

  const cron = s.kind === "cron" ? buildCron(s) : "";
  useEffect(() => {
    if (!cron) return setPreview(null);
    let cancelled = false;
    const t = setTimeout(() => {
      routinesApi
        .checkCron(cron)
        .then((r) => !cancelled && setPreview(r))
        .catch(() => !cancelled && setPreview(null));
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [cron]);

  const recent = useMemo(() => [...sessions].sort((a, b) => b.lastModified - a.lastModified).slice(0, 150), [sessions]);
  const toggleDay = (d: Weekday) => set("days", s.days.includes(d) ? s.days.filter((x) => x !== d) : [...s.days, d]);
  const dayPicker = (
    <div className="rt-days" role="group" aria-label="Days">
      {WEEKDAYS.map((d) => (
        <label key={d}>
          <input type="checkbox" checked={s.days.includes(d)} onChange={() => toggleDay(d)} />
          <span>{DAY_LABEL[d]}</span>
        </label>
      ))}
    </div>
  );

  return (
    <form
      className="new-session rt-form"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        const input = buildInput(s);
        (initial ? routinesApi.update(initial.id, input) : routinesApi.create(input))
          .then(onDone)
          .catch((err) => setError(err.message))
          .finally(() => setBusy(false));
      }}
    >
      <div className="seg rt-kind" role="radiogroup" aria-label="Kind" ref={thumbRef}>
        {KINDS.map(({ id, label }) => (
          <button type="button" key={id} role="radio" aria-checked={s.kind === id} onClick={() => set("kind", id)}>
            {label}
          </button>
        ))}
      </div>
      <p className="rt-blurb">{KINDS.find((k) => k.id === s.kind)!.blurb}</p>

      <label>
        Prompt
        <textarea className="field" rows={5} value={s.prompt} onChange={(e) => set("prompt", e.target.value)} placeholder={`What should ${agent} do?`} />
      </label>
      <label>
        <span>
          Name <span className="rt-opt">(optional)</span>
        </span>
        <input className="field" value={s.name} onChange={(e) => set("name", e.target.value)} placeholder="Defaults to the prompt's first line" />
      </label>

      <fieldset className="rt-fs">
        <legend>Where it goes</legend>
        <div className="seg" role="radiogroup" aria-label="Where it goes" ref={thumbRef}>
          <button type="button" role="radio" aria-checked={s.where === "new"} onClick={() => set("where", "new")}>
            A new session
          </button>
          <button type="button" role="radio" aria-checked={s.where === "session"} onClick={() => set("where", "session")}>
            An existing session
          </button>
        </div>
        {s.where === "new" ? (
          <label>
            Folder on this computer
            <input className="field" list="rt-folders" value={s.cwd} onChange={(e) => set("cwd", e.target.value)} placeholder="C:\path\to\project" />
            <datalist id="rt-folders">
              {folders.map((f) => (
                <option key={f} value={f} />
              ))}
            </datalist>
          </label>
        ) : (
          <label>
            Session
            <Select
              label="Session"
              placeholder="Pick a session…"
              value={s.sessionId}
              onChange={(v) => set("sessionId", v)}
              options={recent.map((x) => ({ value: x.sessionId, label: x.title.slice(0, 80), sub: folderName(x.cwd) }))}
            />
          </label>
        )}
      </fieldset>

      <fieldset className="rt-fs rt-mode">
        <legend>Permission mode</legend>
        <ModePicker mode={s.mode ?? "default"} onChange={(m) => set("mode", m)} forRoutine />
        <p className="rt-hint">{modeHint(s.mode ?? "default", s.where, agent)}</p>
      </fieldset>

      <fieldset className="rt-fs">
        <legend>When</legend>
        {s.kind === "cron" && (
          <>
            <div className="rt-row">
              <Select
                label="Repeat"
                value={s.repeat}
                onChange={(v) => set("repeat", v as RepeatKind)}
                options={[
                  { value: "daily", label: "Every day" },
                  { value: "weekdays", label: "Weekdays" },
                  { value: "days", label: "On certain days" },
                  { value: "hours", label: "Every few hours" },
                  { value: "custom", label: "Custom (cron)" },
                ]}
              />
              {(s.repeat === "daily" || s.repeat === "weekdays" || s.repeat === "days") && (
                <label className="rt-inline">
                  at
                  <input className="field" type="time" value={s.time} onChange={(e) => set("time", e.target.value || "09:00")} />
                </label>
              )}
              {s.repeat === "hours" && (
                <label className="rt-inline">
                  every
                  <input className="field rt-num" type="number" min={1} max={23} value={s.hours} onChange={(e) => set("hours", Number(e.target.value))} />
                  hours
                </label>
              )}
              {s.repeat === "custom" && (
                <input className="field mono" aria-label="Cron expression" value={s.cron} onChange={(e) => set("cron", e.target.value)} placeholder="minute hour day month weekday" />
              )}
            </div>
            {s.repeat === "days" && dayPicker}
            {preview && (
              <p className={`rt-preview ${preview.ok ? "" : "error"}`}>
                {preview.ok ? `Next: ${preview.next.slice(0, 3).map((d) => when(d)).join(" · ")}` : preview.error}
              </p>
            )}
          </>
        )}
        {s.kind === "once" && (
          <label>
            At
            <input className="field" type="datetime-local" value={s.at} onChange={(e) => set("at", e.target.value)} />
          </label>
        )}
        {s.kind === "when" && (
          <>
            <div className="rt-row">
              <Select
                label="Watch for"
                value={s.watch}
                onChange={(v) => set("watch", v as Watch)}
                options={[
                  { value: "away", label: "I've been away for" },
                  { value: "back", label: "I come back after" },
                ]}
              />
              <input className="field rt-num" type="number" min={1} aria-label="How long" value={s.amount} onChange={(e) => set("amount", Number(e.target.value))} />
              <Select
                className="rt-unit"
                label="Unit"
                value={s.unit}
                onChange={(v) => set("unit", v as FormState["unit"])}
                options={[
                  { value: "minutes", label: "minutes" },
                  { value: "hours", label: "hours" },
                ]}
              />
              {s.watch === "back" && <span className="rt-inline">away</span>}
            </div>
            <p className="rt-hint">“Away” means no Clod page has seen a key, click or tap from you.</p>
            <label className="rt-check">
              <input type="checkbox" checked={s.windowOn} onChange={(e) => set("windowOn", e.target.checked)} />
              Only between
              <input className="field" type="time" aria-label="From" disabled={!s.windowOn} value={s.after} onChange={(e) => set("after", e.target.value)} />
              and
              <input className="field" type="time" aria-label="Until" disabled={!s.windowOn} value={s.before} onChange={(e) => set("before", e.target.value)} />
            </label>
            <label className="rt-check">
              <input type="checkbox" checked={s.daysOn} onChange={(e) => set("daysOn", e.target.checked)} />
              Only on certain days
            </label>
            {s.daysOn && dayPicker}
            <label className="rt-inline">
              Then rest for
              <input className="field rt-num" type="number" min={0.1} step={0.5} value={s.restHours} onChange={(e) => set("restHours", Number(e.target.value))} />
              hours before it can run again
            </label>
          </>
        )}
        {timeZone && <p className="rt-hint">Times are in {timeZone}.</p>}
      </fieldset>

      <label className="rt-check">
        <input type="checkbox" checked={s.enabled} onChange={(e) => set("enabled", e.target.checked)} />
        On
      </label>

      <div className="actions">
        <button className="btn primary" disabled={busy || !s.prompt.trim()} data-busy={busy || undefined}>
          {initial ? "Save" : "Add"}
        </button>
        <button type="button" className="btn" onClick={onDone}>
          Cancel
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </form>
  );
}

// ---------- Words ----------

function readCron(cron: string): Partial<FormState> {
  const daily = /^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5|[0-6](?:,[0-6])*)$/.exec(cron);
  if (daily) {
    const time = `${daily[2].padStart(2, "0")}:${daily[1].padStart(2, "0")}`;
    if (daily[3] === "*") return { repeat: "daily", time };
    if (daily[3] === "1-5") return { repeat: "weekdays", time };
    const nums = daily[3].split(",").map(Number);
    return { repeat: "days", time, days: WEEKDAYS.filter((d) => nums.includes(CRON_DAY[d])) };
  }
  const hours = /^0 \*\/(\d{1,2}) \* \* \*$/.exec(cron);
  if (hours) return { repeat: "hours", hours: Number(hours[1]) };
  return { repeat: "custom" };
}

export function describeSchedule(sch: Schedule): string {
  if (sch.kind === "cron") {
    const r = readCron(sch.cron);
    if (r.repeat === "daily") return `Every day at ${r.time}`;
    if (r.repeat === "weekdays") return `Weekdays at ${r.time}`;
    if (r.repeat === "days") return `${r.days!.map((d) => DAY_LABEL[d]).join(", ")} at ${r.time}`;
    if (r.repeat === "hours") return r.hours === 1 ? "Every hour" : `Every ${r.hours} hours`;
    return `Cron: ${sch.cron}`;
  }
  if (sch.kind === "once") return `Once, ${new Date(sch.at).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`;
  const parts = sch.conditions.map((c) => {
    if (c.type === "away") return `when you've been away ${span(c.minutes)}`;
    if (c.type === "back") return `when you come back after ${span(c.minutes)} away`;
    if (c.type === "time") return c.before ? `between ${c.after} and ${c.before}` : `after ${c.after}`;
    return `on ${c.days.map((d) => DAY_LABEL[d]).join(", ")}`;
  });
  const text = parts.join(", ");
  return `${text[0].toUpperCase()}${text.slice(1)} · rests ${span(sch.cooldownMinutes)}`;
}

function describeTarget(r: Routine, titles: Map<string, SessionSummary>): string {
  if (r.target.kind === "new") return `New session in ${folderName(r.target.cwd)}`;
  const s = titles.get(r.target.sessionId);
  return s ? `Continues “${s.title}” in ${folderName(s.cwd)}` : "Continues a session that's no longer listed";
}

function span(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const h = Math.round((minutes / 60) * 10) / 10;
  if (h < 48) return `${h}h`;
  return `${Math.round(h / 24)} days`;
}

/** "in 12 min", "3h ago", or a date for anything further out. */
function when(iso: string): string {
  const ms = Date.parse(iso);
  const diff = ms - Date.now();
  const mins = Math.round(Math.abs(diff) / 60_000);
  const say = (t: string) => (diff >= 0 ? `in ${t}` : `${t} ago`);
  if (mins < 1) return diff >= 0 ? "now" : "just now";
  if (mins < 60) return say(`${mins} min`);
  if (mins < 24 * 60) return say(`${Math.round(mins / 60)}h`);
  return new Date(ms).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

function localInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

