import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  CalendarRange,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Droplet,
  Droplets,
  Footprints,
  Heart,
  Lock,
  Moon,
  PawPrint,
  Pill,
  Scale,
  ScrollText,
  Shapes,
  ShowerHead,
  Sparkle,
  Toothbrush,
  Utensils,
  X,
  type LucideIcon,
} from "lucide-react";
import { toast } from "./ui/toast";
import { KeepShelf } from "./KeepShelf";
import { KeepStickers } from "./KeepStickers";
import { I, PartError, Section, SheetView, Who, at, dayName, daysBetween, hm, localHM, nowHM, plural, shift, weekdayName, when, whoName, word, type Act, type Socket } from "./keep-ui";

import {
  COUNT_KINDS,
  FLOWS,
  PET_EVENTS,
  ROUTINE_KINDS,
  SCALE_KINDS,
  hasCounts,
  isSealed,
  useKeep,
  keepFor,
  KeepContext,
  type CareEntry,
  type CareKind,
  type Counts,
  type DayWord,
  type Door,
  type LedgerDay,
  type LedgerResponse,
  type Part,
  type PetEvent,
  type PetView,
  type Routine,
  type RoutineKind,
  type Slip,
  type Want,
} from "../keep-api";

// Keep: the records the two of you keep together, on this machine. Its first shelf is the
// Ledger, laid out as a day rather than a dashboard: today first (care, what's still open, how
// it feels, the day's pages), then one line for this week, then the rest of the Ledger folded
// into a list that opens in a sheet. Dark glass for the house; warm paper for anything one of
// you wrote to the other. Amber is the agent, lavender is you, green is what's shared.

const CARE: Record<CareKind, { label: string; short: string; Icon: LucideIcon }> = {
  meal: { label: "Meals", short: "meals", Icon: Utensils },
  water: { label: "Water", short: "water", Icon: Droplet },
  sleep: { label: "Sleep", short: "sleep", Icon: Moon },
  shower: { label: "Shower", short: "shower", Icon: ShowerHead },
  hygiene: { label: "Hygiene", short: "hygiene", Icon: Toothbrush },
  movement: { label: "Movement", short: "moving", Icon: Footprints },
  medication: { label: "Medication", short: "meds", Icon: Pill },
  other: { label: "Other care", short: "other", Icon: Shapes },
  energy: { label: "Energy", short: "energy", Icon: Sparkle },
  wellbeing: { label: "Wellbeing", short: "wellbeing", Icon: Sparkle },
  mood: { label: "Mood", short: "mood", Icon: Sparkle },
};

function useLedger(socket: Socket) {
  const keepApi = useKeep();
  const [day, setDay] = useState<string | null>(null);
  const [data, setData] = useState<LedgerResponse | null>(null);
  const [error, setError] = useState("");
  const dayRef = useRef(day);
  dayRef.current = day;
  const refresh = useCallback(
    () =>
      keepApi
        .ledger(dayRef.current ?? undefined)
        .then((r) => {
          setData(r);
          setError("");
        })
        .catch((err: Error) => setError(err.message)),
    [keepApi],
  );
  useEffect(() => {
    void refresh();
  }, [day, refresh]);
  useEffect(() => socket.on((msg) => msg.type === "keep_changed" && void refresh()), [socket, refresh]);
  const act: Act = useCallback(
    (fn) =>
      fn()
        .then(() => refresh())
        .catch((err: Error) => {
          toast({ text: err.message, kind: "error" });
          throw err;
        }),
    [refresh],
  );
  return { data, error, setDay, act, refresh };
}

/** One machine's Keep, read from that machine wherever this page is (its records stay there). */
export function KeepView({ machine, socket, machineName, onSettings }: { machine: string; socket: Socket; machineName: string; onSettings: () => void }) {
  const api = useMemo(() => keepFor(machine), [machine]);
  return (
    <KeepContext.Provider value={api}>
      <Shelves socket={socket} machineName={machineName} onSettings={onSettings} />
    </KeepContext.Provider>
  );
}

const SHELF_NAMES: Record<string, string> = { ledger: "Ledger", shelf: "Shelf", stickers: "Sticker book" };
const SHELF_KEY = "clod-keep-shelf";

/** Keep's shelves (each on or off in Settings › Keep), one at a time, with a quiet switch when there's more than one. */
function Shelves({ socket, machineName, onSettings }: { socket: Socket; machineName: string; onSettings: () => void }) {
  const keepApi = useKeep();
  const [state, setState] = useState<{ on: boolean; shelves: string[] } | { error: string } | null>(null);
  const [turning, setTurning] = useState(false);
  const [pick, setPick] = useState<string>(() => {
    try {
      return localStorage.getItem(SHELF_KEY) ?? "ledger";
    } catch {
      return "ledger";
    }
  });
  useEffect(() => {
    const load = () =>
      keepApi
        .settings()
        .then(setState)
        .catch((err: Error) => setState({ error: err.message }));
    void load();
    return socket.on((msg) => (msg.type === "home_changed" || msg.type === "keep_changed") && void load());
  }, [socket, keepApi]);
  if (!state) return null;
  if ("error" in state)
    return (
      <div className="kp">
        <h1 className="kp-greet">Keep on {machineName}.</h1>
        <p className="kp-plain">
          {machineName}'s Keep couldn't be opened: {state.error} If {machineName} runs an older Clod, it needs updating before its Keep can be opened from here.
        </p>
      </div>
    );
  if (!state.on)
    return (
      <div className="kp">
        <h1 className="kp-greet">Keep is off on {machineName}.</h1>
        <p className="kp-plain">Each machine keeps its own Keep, on that machine. Turning it on gives {machineName} a Keep of its own, and its sessions the keep tools.</p>
        <div className="kp-form-row kp-off-acts">
          <button
            className="btn sm primary"
            disabled={turning}
            onClick={() => {
              setTurning(true);
              void keepApi
                .setSettings({ on: true })
                .then(setState)
                .catch((err: Error) => toast({ text: err.message, kind: "error" }))
                .finally(() => setTurning(false));
            }}
          >
            Turn Keep on for {machineName}
          </button>
          <button className="btn sm ghost" onClick={onSettings}>
            Settings › Keep
          </button>
        </div>
      </div>
    );
  const { shelves } = state;
  if (!shelves.length)
    return (
      <div className="kp">
        <p className="kp-plain">
          No shelves are turned on here.{" "}
          <button className="linkish" onClick={onSettings}>
            Choose them in Settings
          </button>
        </p>
      </div>
    );
  const shown = shelves.includes(pick) ? pick : shelves[0]!;
  const choose = (s: string) => {
    setPick(s);
    try {
      localStorage.setItem(SHELF_KEY, s);
    } catch {
      /* remembered for this visit only */
    }
  };
  return (
    <>
      {shelves.length > 1 && (
        <div className="kp kp-shelves-wrap">
          <div className="kp-shelves" role="tablist" aria-label="Keep's shelves">
            {shelves.map((s) => (
              <button key={s} role="tab" aria-selected={shown === s} onClick={() => choose(s)}>
                {SHELF_NAMES[s] ?? s}
              </button>
            ))}
          </div>
        </div>
      )}
      {shown === "shelf" ? <KeepShelf socket={socket} /> : shown === "stickers" ? <KeepStickers socket={socket} /> : <Ledger socket={socket} onSettings={onSettings} />}
    </>
  );
}

interface Ctx {
  d: LedgerDay;
  name: string;
  act: Act;
  isToday: boolean;
  /** The day to send with a write: nothing for today, the day itself when looking back. */
  dayArg: string | undefined;
  /** Labels of your own care kinds ("other") from the last 30 days, for picking one again. */
  labels: string[];
}

type RestKind = "tally" | "cycle" | "pet" | "rules" | "counts";
type Sheet = { kind: "care"; care: CareKind } | { kind: RestKind | "weekly" | "manage" };

function Ledger({ socket, onSettings }: { socket: Socket; onSettings: () => void }) {
  const keepApi = useKeep();
  const { data, error, setDay, act, refresh } = useLedger(socket);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const close = useCallback(() => setSheet(null), []);
  if (!data)
    return (
      <div className="bn-empty" role={error ? "alert" : undefined}>
        {error ? (
          <>
            {error}{" "}
            {/off on this machine/.test(error) && (
              <button className="linkish" onClick={onSettings}>
                Open Settings
              </button>
            )}
          </>
        ) : (
          "Opening the Ledger…"
        )}
      </div>
    );
  const d = data.ledger;
  const isToday = d.day === d.today;
  const labels = [...new Set([...(d.care ?? []).filter((e) => e.kind === "other" && e.label).map((e) => e.label!), ...(hasCounts(data.month) ? (data.month.custom ?? []).map((c) => c.label) : [])])];
  const ctx: Ctx = { d, name: data.agent, act, isToday, dayArg: isToday ? undefined : d.day, labels };
  const err = (p: Part) => d.errors.find((e) => e.part === p)?.error;
  const retry = () => void act(() => keepApi.reload());
  const hour = Number(d.now.slice(0, 2));
  const evening = isToday && hour >= 18;
  const sheetPart = (k: string): Part | null => (k === "pet" ? "pets" : k === "tally" || k === "cycle" || k === "rules" || k === "weekly" ? k : null);

  return (
    <div className="kp">
      <div className="kp-date" role="group" aria-label="Day">
        <button className="kp-step" aria-label="The day before" onClick={() => setDay(shift(d.day, -1))}>
          <ChevronLeft {...I} size={16} />
        </button>
        <span aria-live="polite">{dayName(d.day, true)}</span>
        <button className="kp-step" aria-label="The day after" disabled={isToday} onClick={() => setDay(shift(d.day, 1))}>
          <ChevronRight {...I} size={16} />
        </button>
        {!isToday && (
          <button className="kp-back" onClick={() => setDay(null)}>
            Back to today
          </button>
        )}
      </div>
      <h1 className="kp-greet">{isToday ? (hour < 12 ? "Good morning." : hour < 18 ? "Good afternoon." : "Good evening.") : `${weekdayName(d.day)}, looking back.`}</h1>
      <p className="kp-plain">{plainLine(ctx)}</p>
      {error && <p className="error small">{error}</p>}

      {err("today") ? <PartError text={err("today")!} onRetry={retry} /> : <Strip ctx={ctx} hour={hour} />}

      {err("care") ? (
        <PartError text={err("care")!} onRetry={retry} />
      ) : (
        <>
          <Ribbon ctx={ctx} onOpen={(k) => setSheet({ kind: "care", care: k })} />
          <OtherLine ctx={ctx} onOpen={() => setSheet({ kind: "care", care: "other" })} />
        </>
      )}

      <Section label={isToday ? "Still open" : "That day"}>
        {err("routines") || err("doors") ? <PartError text={(err("routines") ?? err("doors"))!} onRetry={retry} /> : <Open ctx={ctx} onManage={() => setSheet({ kind: "manage" })} />}
      </Section>

      <Section label={isToday ? "How today is" : "How it was"}>{err("care") ? <p className="kp-quiet">This needs the care log, above.</p> : <Feel ctx={ctx} />}</Section>

      <Section label={evening ? "Tonight's pages" : isToday ? "Today's pages" : "That day's pages"}>
        {err("pairs") ? <PartError text={err("pairs")!} onRetry={retry} /> : <Spread ctx={ctx} />}
      </Section>

      <Section label="This week">{err("weekly") ? <PartError text={err("weekly")!} onRetry={retry} /> : <WeekLine ctx={ctx} onOpen={() => setSheet({ kind: "weekly" })} />}</Section>

      <Section label="The rest of the Ledger">
        <Rest ctx={ctx} err={err} onOpen={(kind) => setSheet({ kind })} />
      </Section>

      {sheet && (
        <SheetView title={sheetTitle(sheet, ctx)} onClose={close}>
          {sheet.kind === "care" ? (
            err("care") ? (
              <PartError text={err("care")!} onRetry={retry} />
            ) : (
              <CareSheet ctx={ctx} kind={sheet.care} />
            )
          ) : sheet.kind === "manage" ? (
            <Manage ctx={ctx} />
          ) : sheet.kind === "counts" ? (
            <CountsSheet data={data} onRetry={() => void refresh()} />
          ) : sheetPart(sheet.kind) && err(sheetPart(sheet.kind)!) ? (
            <PartError text={err(sheetPart(sheet.kind)!)!} onRetry={retry} />
          ) : sheet.kind === "weekly" ? (
            <Weekly ctx={ctx} />
          ) : sheet.kind === "tally" ? (
            <Tally ctx={ctx} />
          ) : sheet.kind === "cycle" ? (
            <Cycle ctx={ctx} />
          ) : sheet.kind === "pet" ? (
            <Pets ctx={ctx} />
          ) : (
            <Rules ctx={ctx} />
          )}
        </SheetView>
      )}
    </div>
  );
}

function sheetTitle(s: Sheet, { d, isToday }: Ctx): string {
  switch (s.kind) {
    case "care":
      return `${CARE[s.care].label}, ${isToday ? "today" : dayName(d.day)}`;
    case "weekly":
      return "This week's question";
    case "tally":
      return "Tally";
    case "cycle":
      return "Cycle";
    case "pet":
      return d.pets?.[0]?.name ?? "Pet";
    case "rules":
      return "Our rules";
    case "counts":
      return "Counts";
    case "manage":
      return "Routines and doors";
  }
}

/** One or two plain sentences about the day, from what's kept. Never a score. */
function plainLine({ d, isToday, name }: Ctx): string {
  const out: string[] = [];
  const unseen = isToday ? (d.strip?.slips.filter((x) => !x.seen).length ?? 0) : 0;
  if (unseen) out.push(`${word(unseen)} ${plural(unseen, "slip")} from ${name}.`);
  if (d.routines && d.doors) {
    const total = d.routines.length + d.doors.length;
    const open = d.routines.filter((r) => r.status.state === "pending" || r.status.state === "later").length + d.doors.filter((x) => !x.tick).length;
    if (isToday && total) out.push(open ? `${word(open)} ${plural(open, "thing")} still open.` : "Nothing left open.");
    if (!isToday && total) {
      const done = d.routines.filter((r) => r.status.state === "done").length + d.doors.filter((x) => x.tick).length;
      const missed = d.routines.filter((r) => r.status.state === "missed").length;
      out.push(`${word(done)} done${missed ? `, ${word(missed, true)} missed` : ""}.`);
    }
  }
  if (d.care) {
    const glasses = d.care.filter((e) => e.kind === "water").reduce((a, e) => a + (e.value ?? 1), 0);
    out.push(glasses ? `${word(glasses)} ${plural(glasses, "glass", "glasses")} of water${isToday ? " so far" : ""}.` : isToday ? "No water yet." : "No water logged.");
  }
  if (isToday && d.pets) {
    for (const p of d.pets) {
      const next = p.due[0];
      if (!next?.due) continue;
      const n = daysBetween(d.today, next.due);
      if (n > 7) continue;
      const what = next.kind === "other" ? (next.note ?? "something") : next.kind;
      out.push(
        n < 0
          ? `${p.name}'s ${what} was due ${word(-n, true)} ${plural(-n, "day")} ago.`
          : n === 0
            ? `${p.name}'s ${what} is today.`
            : n === 1
              ? `${p.name}'s ${what} is tomorrow.`
              : `${p.name}'s ${what} is in ${word(n, true)} days.`,
      );
    }
  }
  return out.join(" ") || (isToday ? "A clean page so far." : "Nothing was kept that day.");
}

// ───────────────────────── The top of the day: slips, and the agent's want ─────────────────────────

function Strip({ ctx, hour }: { ctx: Ctx; hour: number }) {
  const { d, name, isToday } = ctx;
  const t = d.strip!;
  return (
    <>
      {t.slips.length > 0 && (
        <Section label={isToday && hour < 12 ? "While you slept" : isToday ? `Left for you` : "Slips that day"}>
          <ul className="kp-slips">
            {t.slips.map((x) => (
              <SlipCard key={x.id} ctx={ctx} slip={x} />
            ))}
          </ul>
        </Section>
      )}
      {t.want.agent ? (
        <WantCard ctx={ctx} want={t.want.agent} />
      ) : (
        isToday && <p className="kp-quiet kp-want-none">No want from {name} for today yet.</p>
      )}
    </>
  );
}

function SlipCard({ ctx, slip }: { ctx: Ctx; slip: Slip }) {
  const keepApi = useKeep();
  const { name, act, d } = ctx;
  return (
    <li className={`kp-slip ${slip.seen ? "seen" : ""}`}>
      <p className="kp-slip-t">{slip.text}</p>
      <div className="kp-slip-m">
        <span>
          {slip.day !== d.day && `${dayName(slip.day)}, `}
          {hm(slip.time)} · {name}
        </span>
        <span className="kp-slip-acts">
          {slip.seen ? (
            <span className="kp-slip-seen">Seen {at(slip.seen.at)}</span>
          ) : (
            <button className="kp-ink-btn" onClick={() => void act(() => keepApi.seeSlip(slip.id))}>
              Seen
            </button>
          )}
          <button
            className={`kp-ink-btn kp-heart ${slip.heart ? "on" : ""}`}
            aria-pressed={Boolean(slip.heart)}
            aria-label={slip.heart ? "Hearted. Take the heart back" : "Heart it"}
            title={slip.heart ? `Hearted ${at(slip.heart.at)}` : "Heart it"}
            onClick={() => void act(() => keepApi.heartSlip(slip.id, !slip.heart))}
          >
            <Heart {...I} size={15} fill={slip.heart ? "currentColor" : "none"} />
          </button>
        </span>
      </div>
    </li>
  );
}

function WantCard({ ctx, want }: { ctx: Ctx; want: Want }) {
  const keepApi = useKeep();
  const { name, act, isToday, dayArg } = ctx;
  const [how, setHow] = useState<string | null>(null);
  return (
    <div className="kp-want">
      <span className="kp-want-k">
        {name}'s want for {isToday ? "today" : "the day"} · {at(want.at)}
        {want.was.length > 0 && ", changed"}
      </span>
      <b>{want.text}</b>
      {want.closed ? (
        <span className="kp-want-how">
          {want.closed.how} <span className="kp-meta">· {whoName(want.closed.by, name)}, {at(want.closed.at)}</span>
        </span>
      ) : how === null ? (
        <button className="kp-link" onClick={() => setHow("")}>
          Close it with how it went
        </button>
      ) : (
        <form
          className="kp-add"
          onSubmit={(e) => {
            e.preventDefault();
            void act(() => keepApi.closeWant("agent", how, dayArg)).then(() => setHow(null));
          }}
        >
          <input className="field" autoFocus placeholder="How it went" aria-label="How it went" value={how} onChange={(e) => setHow(e.target.value)} maxLength={400} />
          <button className="btn sm primary" type="submit" disabled={!how.trim()}>
            Close
          </button>
        </form>
      )}
    </div>
  );
}

// ───────────────────────── Care: one ribbon ─────────────────────────

function Ribbon({ ctx, onOpen }: { ctx: Ctx; onOpen: (k: CareKind) => void }) {
  const keepApi = useKeep();
  const { d, act, dayArg } = ctx;
  const entries = d.care!;
  return (
    <div className="kp-ribbon" role="group" aria-label="Care">
      {COUNT_KINDS.map((k) => {
        const es = entries.filter((e) => e.kind === k);
        const { Icon, label, short } = CARE[k];
        let value: ReactNode = "—";
        let small = short;
        let said = "nothing yet";
        if (es.length) {
          if (k === "water") {
            const n = es.reduce((a, e) => a + (e.value ?? 1), 0);
            value = n;
            said = `${n} ${plural(n, "glass", "glasses")}`;
          } else if (k === "sleep") {
            const h = es.reduce((a, e) => a + (e.value ?? 0), 0);
            value = h ? `${h}h` : hm(es.at(-1)!.time);
            said = h ? `${h} hours` : `logged at ${hm(es.at(-1)!.time)}`;
          } else if (k === "shower") {
            value = <Check {...I} size={16} strokeWidth={2.25} className="kp-yes" />;
            small = hm(es.at(-1)!.time);
            said = `at ${small}`;
          } else {
            value = es.length;
            said = `${es.length} logged`;
          }
        }
        return (
          <div key={k} className={`kp-rc ${es.length ? "" : "none"}`}>
            <button className="kp-rc-b" aria-label={`${label}: ${said}. Open`} onClick={() => onOpen(k)}>
              <Icon {...I} size={16} />
              <span className="kp-rc-v">{value}</span>
              {k !== "water" && <small>{small}</small>}
            </button>
            {k === "water" && (
              <button className="kp-rc-add" aria-label="Log a glass of water" onClick={() => void act(() => keepApi.logCare({ kind: "water", day: dayArg, time: dayArg ? "12:00" : undefined }))}>
                + glass
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Care of your own kinds, in one quiet line under the ribbon. */
function OtherLine({ ctx, onOpen }: { ctx: Ctx; onOpen: () => void }) {
  const es = ctx.d.care!.filter((e) => e.kind === "other");
  const byLabel = new Map<string, number>();
  for (const e of es) byLabel.set(e.label ?? "Other", (byLabel.get(e.label ?? "Other") ?? 0) + 1);
  const said = [...byLabel].map(([l, n]) => (n > 1 ? `${l} ×${n}` : l)).join(", ");
  return (
    <button className="kp-other" onClick={onOpen} aria-label={es.length ? `Other care: ${said}. Open` : "Log other care"}>
      <Shapes {...I} size={13} />
      {es.length ? (
        <span>
          Other care: <b>{said}</b>
        </span>
      ) : (
        <span>Other care</span>
      )}
    </button>
  );
}

function CareSheet({ ctx, kind }: { ctx: Ctx; kind: CareKind }) {
  const keepApi = useKeep();
  const { d, name, act, isToday, dayArg, labels } = ctx;
  const entries = d.care!.filter((e) => e.kind === kind);
  const [note, setNote] = useState("");
  const [time, setTime] = useState(isToday ? nowHM() : "12:00");
  const [hours, setHours] = useState("");
  const [label, setLabel] = useState("");
  const other = kind === "other";
  const log = () =>
    act(() => keepApi.logCare({ kind, label: other ? label : undefined, note: note.trim() || undefined, time, day: dayArg, value: kind === "sleep" && hours ? Number(hours) : undefined })).then(() => {
      setNote("");
      setHours("");
    });
  return (
    <div className="kp-stack">
      {other && <p className="kp-quiet">Care that has no kind of its own here. Name it, and the name is kept with each entry.</p>}
      {entries.length ? (
        <ul className="kp-list">
          {entries.map((e) => (
            <EntryRow key={e.id} e={e} name={name} label={CARE[kind].label} act={act} />
          ))}
        </ul>
      ) : (
        <p className="kp-quiet">Nothing logged{isToday ? " yet today" : " that day"}.</p>
      )}
      <form
        className="kp-add"
        onSubmit={(e) => {
          e.preventDefault();
          void log();
        }}
      >
        {other && (
          <>
            <input className="field kp-label-in" placeholder="What it was" aria-label="What it was (its own name)" list="kp-other-labels" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={40} required />
            <datalist id="kp-other-labels">
              {labels.map((l) => (
                <option key={l} value={l} />
              ))}
            </datalist>
          </>
        )}
        {kind === "sleep" && (
          <input className="field kp-num" type="number" inputMode="decimal" step="0.25" min="0" max="24" placeholder="Hours" aria-label="Hours slept" value={hours} onChange={(e) => setHours(e.target.value)} />
        )}
        <input className="field" placeholder={kind === "meal" ? "What it was (optional)" : "A note (optional)"} aria-label={`${CARE[kind].label} note`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={400} />
        <input className="field kp-time" type="time" aria-label="When" value={time} onChange={(e) => setTime(e.target.value)} />
        <button className="btn sm primary" type="submit" disabled={other && !label.trim()}>
          Log
        </button>
      </form>
    </div>
  );
}

/** One care entry. Tap it to change the time or note; when it was first logged stays, and an edit says so. */
function EntryRow({ e, name, label, act }: { e: CareEntry; name: string; label: string; act: Act }) {
  const keepApi = useKeep();
  const [edit, setEdit] = useState<{ time: string; note: string } | null>(null);
  const said = (
    <>
      {e.kind === "other" && e.label && <b className="kp-entry-k">{e.label}</b>}
      {e.kind === "water" && (e.value ?? 1) > 1 && `${e.value} glasses `}
      {e.kind === "sleep" && e.value !== null && `${e.value} h `}
      {e.note ?? (e.kind === "water" ? "A glass" : e.kind === "other" || e.value ? "" : label)}
    </>
  );
  return (
    <li>
      <span className="kp-t">{hm(e.time)}</span>
      {edit ? (
        <form
          className="kp-add"
          onSubmit={(ev) => {
            ev.preventDefault();
            void act(() => keepApi.editCare(e.id, { time: edit.time, note: edit.note.trim() || null })).then(() => setEdit(null));
          }}
        >
          <input className="field" autoFocus placeholder="A note" aria-label="Note" value={edit.note} onChange={(ev) => setEdit({ ...edit, note: ev.target.value })} maxLength={400} />
          <input className="field kp-time" type="time" aria-label="When it happened" value={edit.time} onChange={(ev) => setEdit({ ...edit, time: ev.target.value })} />
          <button className="btn sm ghost" type="button" onClick={() => setEdit(null)}>
            Cancel
          </button>
          <button className="btn sm primary" type="submit">
            Keep
          </button>
        </form>
      ) : (
        <button className="kp-li-main kp-li-btn" aria-label={`Change this entry`} onClick={() => setEdit({ time: e.time, note: e.note ?? "" })}>
          <span>{said}</span>
          <span className="kp-meta">
            <Who by={e.by} name={name} />
            {at(e.at) !== hm(e.time) && ` · written ${at(e.at)}`}
            {e.edited && (
              <>
                {" "}
                · edited {at(e.edited.at)} by <Who by={e.edited.by} name={name} />
              </>
            )}
          </span>
        </button>
      )}
      {!edit && (
        <button className="kp-x" aria-label="Take this entry back" title="Take back (it stays in the record)" onClick={() => void act(() => keepApi.removeCare(e.id))}>
          <X {...I} />
        </button>
      )}
    </li>
  );
}

// ───────────────────────── Still open, and what's done ─────────────────────────

type RoutineRow = Routine & { status: Routine["status"] };

/** When a routine's window is, in words: "08:00–10:00", or "any time" for a plain one with none. */
const windowOf = (r: Routine) => (r.from && r.to ? `${hm(r.from)}–${hm(r.to)}` : "any time");

function Open({ ctx, onManage }: { ctx: Ctx; onManage: () => void }) {
  const keepApi = useKeep();
  const { d, name, act, isToday, dayArg } = ctx;
  const [fold, setFold] = useState(false);
  /** The open row whose name was tapped: it opens a line for words, and (for a routine) a skip. */
  const [opened, setOpened] = useState<string | null>(null);
  const routines = d.routines!;
  const doors = d.doors!;
  if (!routines.length && !doors.length)
    return (
      <p className="kp-quiet">
        No routines or doors yet.{" "}
        <button className="linkish" onClick={onManage}>
          Set some up
        </button>
      </p>
    );
  const openR = routines.filter((r) => r.status.state === "pending" || r.status.state === "later");
  const openD = doors.filter((x) => !x.tick);
  const missed = routines.filter((r) => r.status.state === "missed");
  const skipped = routines.filter((r) => r.status.state === "skipped");
  // Done things, in the order they happened.
  type DoneRow = { key: string; t: string; label: string; by: Routine["created"]["by"]; note: string | null; late: boolean; door: string | null; routine: string | null };
  const doneRows: DoneRow[] = [
    ...routines.flatMap((r) => (r.status.state === "done" ? [{ key: r.id, t: r.status.time, label: r.label, by: r.status.by, note: r.status.note ?? null, late: Boolean(r.status.late), door: null, routine: r.id }] : [])),
    ...doors.flatMap((x) => (x.tick ? [{ key: x.id, t: x.tick.time ?? localHM(x.tick.at), label: x.label, by: x.tick.by, note: x.tick.note ?? null, late: false, door: x.id, routine: null }] : [])),
  ].sort((a, b) => a.t.localeCompare(b.t));
  const done = doneRows.length;
  return (
    <>
      {openR.length + openD.length > 0 ? (
        <ul className="kp-todo">
          {openR.map((r) => (
            <OpenRoutine key={r.id} ctx={ctx} r={r} opened={opened === r.id} onOpen={() => setOpened(opened === r.id ? null : r.id)} />
          ))}
          {openD.map((x) => (
            <li key={x.id} className={opened === x.id ? "opened" : ""}>
              <div className="kp-todo-row">
                <button className="kp-tick" role="checkbox" aria-checked={false} aria-label={`${x.label}, done`} onClick={() => void act(() => keepApi.tickDoor(x.id, true, dayArg))} />
                <button className="kp-todo-l kp-todo-name" aria-expanded={opened === x.id} onClick={() => setOpened(opened === x.id ? null : x.id)}>
                  {x.label}
                </button>
              </div>
              {opened === x.id && (
                <LineForm
                  placeholder="A line to keep with it (optional)"
                  label={`A line for ${x.label}`}
                  submit="Tick it"
                  onSubmit={(line) => act(() => keepApi.tickDoor(x.id, true, dayArg, line || null)).then(() => setOpened(null))}
                />
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="kp-quiet">{isToday ? "Nothing left open today." : "Nothing was left open."}</p>
      )}
      <button className="kp-fold" aria-expanded={fold} onClick={() => setFold(!fold)}>
        <span className={`kp-tick sm ${done ? "on" : ""}`} aria-hidden="true">
          {done > 0 && <Check {...I} size={10} strokeWidth={3} />}
        </span>
        <span>
          {done ? `${word(done)} done${isToday ? " today" : ""}` : "Nothing done yet"}
          {skipped.length > 0 && `, ${word(skipped.length, true)} skipped`}
          {missed.length > 0 && `, ${word(missed.length, true)} missed`}
        </span>
        <ChevronDown {...I} size={14} className={`kp-chev ${fold ? "up" : ""}`} />
      </button>
      {fold && (
        <div className="kp-folded">
          {done + skipped.length + missed.length > 0 && (
            <ul className="kp-list">
              {doneRows.map((x) => (
                <DoneRowView key={x.key} ctx={ctx} x={x} />
              ))}
              {skipped.map((r) => (
                <li key={r.id} className="kp-missed">
                  <span className="kp-t">{r.from ? hm(r.from) : "all day"}</span>
                  <span className="kp-li-main">
                    <span>
                      {r.label}, skipped{r.status.state === "skipped" && r.status.note && <span className="kp-said">: {r.status.note}</span>}
                    </span>
                    <span className="kp-meta">{r.status.state === "skipped" && <Who by={r.status.by} name={name} />}</span>
                  </span>
                  <button className="kp-x" aria-label={`Take back skipping ${r.label}`} title="Take the skip back" onClick={() => void act(() => keepApi.skipRoutine(r.id, false, dayArg))}>
                    <X {...I} />
                  </button>
                </li>
              ))}
              {missed.map((r) => (
                <li key={r.id} className="kp-missed">
                  <span className="kp-t">{r.from ? hm(r.from) : "all day"}</span>
                  <span className="kp-li-main">
                    <span>{r.label}, missed</span>
                    <span className="kp-meta">{windowOf(r)}</span>
                  </span>
                  <span />
                </li>
              ))}
            </ul>
          )}
          <button className="kp-link" onClick={onManage}>
            Change routines and doors
          </button>
        </div>
      )}
    </>
  );
}

/** A routine still open: tick it, or tap its name to tick it with a note or skip it for the day. */
function OpenRoutine({ ctx, r, opened, onOpen }: { ctx: Ctx; r: RoutineRow; opened: boolean; onOpen: () => void }) {
  const keepApi = useKeep();
  const { act, dayArg } = ctx;
  const later = r.status.state === "later";
  const [note, setNote] = useState("");
  return (
    <li className={opened ? "opened" : ""}>
      <div className="kp-todo-row">
        <button
          className={`kp-tick ${r.status.state === "pending" && r.from ? "now" : ""}`}
          role="checkbox"
          aria-checked={false}
          aria-label={later ? `${r.label} opens at ${hm(r.from!)}` : `${r.label}, done`}
          disabled={later}
          title={later ? `Opens at ${hm(r.from!)}` : undefined}
          onClick={() => void act(() => keepApi.tickRoutine(r.id, dayArg))}
        />
        <button className="kp-todo-l kp-todo-name" aria-expanded={opened} onClick={onOpen}>
          {r.label}
        </button>
        <span className="kp-todo-r">{r.status.state === "pending" ? (r.status.until ? `until ${hm(r.status.until)}` : "today") : `from ${hm(r.from!)}`}</span>
      </div>
      {opened && (
        <form
          className="kp-add kp-open-more"
          onSubmit={(e) => {
            e.preventDefault();
            void act(() => keepApi.tickRoutine(r.id, dayArg, note.trim() || undefined)).then(onOpen);
          }}
        >
          <input className="field" autoFocus placeholder={later ? "Why it's skipped (optional)" : "A note, or why it's skipped (optional)"} aria-label={`A note for ${r.label}`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} />
          <button className="btn sm ghost" type="button" onClick={() => void act(() => keepApi.skipRoutine(r.id, true, dayArg, note.trim() || undefined)).then(onOpen)}>
            Skip {dayArg ? "that day" : "today"}
          </button>
          {!later && (
            <button className="btn sm primary" type="submit">
              Done
            </button>
          )}
        </form>
      )}
    </li>
  );
}

/** One line of words, for a door's tick. */
function LineForm({ placeholder, label, submit, initial = "", onSubmit, onCancel }: { placeholder: string; label: string; submit: string; initial?: string; onSubmit: (line: string) => Promise<unknown>; onCancel?: () => void }) {
  const [line, setLine] = useState(initial);
  return (
    <form
      className="kp-add kp-open-more"
      onSubmit={(e) => {
        e.preventDefault();
        void onSubmit(line.trim());
      }}
    >
      <input className="field" autoFocus placeholder={placeholder} aria-label={label} value={line} onChange={(e) => setLine(e.target.value)} maxLength={200} />
      {onCancel && (
        <button className="btn sm ghost" type="button" onClick={onCancel}>
          Cancel
        </button>
      )}
      <button className="btn sm primary" type="submit">
        {submit}
      </button>
    </form>
  );
}

/** Something done: when, what, who, the line or note with it. A door's line can be changed. */
function DoneRowView({ ctx, x }: { ctx: Ctx; x: { t: string; label: string; by: Routine["created"]["by"]; note: string | null; late: boolean; door: string | null; routine: string | null } }) {
  const keepApi = useKeep();
  const { name, act, dayArg } = ctx;
  const [editing, setEditing] = useState(false);
  const main = (
    <>
      <span>
        {x.label}
        {x.note && <span className="kp-said">: {x.note}</span>}
      </span>
      <span className="kp-meta">
        <Who by={x.by} name={name} />
        {x.late && " · after its window"}
        {x.door && !x.note && " · add a line"}
      </span>
    </>
  );
  return (
    <li>
      <span className="kp-t">{hm(x.t)}</span>
      {editing && x.door ? (
        <LineForm
          placeholder="A line to keep with it"
          label={`The line for ${x.label}`}
          submit="Keep"
          initial={x.note ?? ""}
          onCancel={() => setEditing(false)}
          onSubmit={(line) => act(() => keepApi.tickDoor(x.door!, true, dayArg, line || null)).then(() => setEditing(false))}
        />
      ) : x.door ? (
        <button className="kp-li-main kp-li-btn" aria-label={`${x.label}${x.note ? `: ${x.note}` : ""}. ${x.note ? "Change the line" : "Add a line"}`} onClick={() => setEditing(true)}>
          {main}
        </button>
      ) : (
        <span className="kp-li-main">{main}</span>
      )}
      {!editing && (
        <button
          className="kp-x"
          aria-label={`Untick ${x.label}`}
          title="Untick (it stays in the record)"
          onClick={() => void act(() => (x.door ? keepApi.tickDoor(x.door, false, dayArg) : keepApi.untickRoutine(x.routine!, dayArg)))}
        >
          <X {...I} />
        </button>
      )}
    </li>
  );
}

const DAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

function Manage({ ctx }: { ctx: Ctx }) {
  const keepApi = useKeep();
  const { d, act, name } = ctx;
  const [label, setLabel] = useState("");
  return (
    <div className="kp-stack">
      <h3 className="kp-sub">Routines</h3>
      {d.routines?.length ? (
        <ul className="kp-list">
          {d.routines.map((r) => (
            <li key={r.id}>
              <span className="kp-t">{r.from ? hm(r.from) : "all day"}</span>
              <span className="kp-li-main">
                <span>{r.label}</span>
                <span className="kp-meta">
                  {r.kind ? CARE[r.kind].label : "Plain"} · {r.to ? `until ${hm(r.to)}` : "any time"}
                  {r.days.length < 7 && ` · ${r.days.map((x) => DAYS[x]).join(" ")}`} · <Who by={r.created.by} name={name} />
                </span>
              </span>
              <button className="kp-x" aria-label={`Retire ${r.label}`} title="Retire (it stays in the record)" onClick={() => void act(() => keepApi.retireRoutine(r.id))}>
                <X {...I} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="kp-quiet">
          {d.routines ? "None on this day. A routine about care is done when its care is logged in its window. A plain one, like a chore, is simply ticked." : "Couldn't read the routines."}
        </p>
      )}
      <RoutineForm act={act} />
      <h3 className="kp-sub">Doors</h3>
      <p className="kp-quiet">The few things you both mean to do each day.</p>
      {d.doors && d.doors.length > 0 && (
        <ul className="kp-list">
          {d.doors.map((x) => (
            <li key={x.id}>
              <span />
              <span className="kp-li-main">
                <span>{x.label}</span>
                <span className="kp-meta">
                  <Who by={x.created.by} name={name} /> · {when(x.created.at, false)}
                </span>
                <DoorGreeting door={x} act={act} name={name} />
              </span>
              <button className="kp-x" aria-label={`Retire ${x.label}`} title="Retire (it stays in the record)" onClick={() => void act(() => keepApi.retireDoor(x.id))}>
                <X {...I} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="kp-add"
        onSubmit={(e) => {
          e.preventDefault();
          void act(() => keepApi.addDoor(label)).then(() => setLabel(""));
        }}
      >
        <input className="field" placeholder="Open the curtains" aria-label="New door" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} />
        <button className="btn sm primary" type="submit" disabled={!label.trim()}>
          Add door
        </button>
      </form>
    </div>
  );
}

/**
 * A door's greeting: words that tick it when the person's message to the agent opens with them
 * (a morning door and "good morning"). Off unless set; the server does the ticking.
 */
function DoorGreeting({ door, act, name }: { door: Door; act: Act; name: string }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(door.greeting ?? "");
  const keepApi = useKeep();
  const save = (value: string) => void act(() => keepApi.setDoorGreeting(door.id, value)).then(() => setOpen(false), () => {});
  if (!open)
    return (
      <button
        className="kp-link kp-greet-link"
        onClick={() => {
          setText(door.greeting ?? "");
          setOpen(true);
        }}
      >
        {door.greeting ? `Ticks when you say \u201c${door.greeting}\u201d` : "Tick it with a greeting"}
      </button>
    );
  return (
    <form
      className="kp-form kp-greet-form"
      onSubmit={(e) => {
        e.preventDefault();
        save(text);
      }}
    >
      <input className="field" autoFocus placeholder="good morning, morning love" aria-label={`Greeting for ${door.label}`} value={text} onChange={(e) => setText(e.target.value)} maxLength={120} />
      <span className="kp-quiet">
        When a message to {name} starts with this, the door ticks by itself. A few ways of saying it can go in, separated by commas.
      </span>
      <span className="kp-form-row end">
        {door.greeting && (
          <button type="button" className="btn sm ghost kp-push" onClick={() => save("")}>
            Turn off
          </button>
        )}
        <button type="button" className={`btn sm ghost${door.greeting ? "" : " kp-push"}`} onClick={() => setOpen(false)}>
          Cancel
        </button>
        <button className="btn sm primary" type="submit" disabled={!text.trim() || text.trim() === door.greeting}>
          Save
        </button>
      </span>
    </form>
  );
}

function RoutineForm({ act }: { act: Act }) {
  const keepApi = useKeep();
  const [label, setLabel] = useState("");
  const [kind, setKind] = useState<RoutineKind | "">("medication");
  const [anyTime, setAnyTime] = useState(false);
  const [from, setFrom] = useState("08:00");
  const [to, setTo] = useState("10:00");
  const [days, setDays] = useState([0, 1, 2, 3, 4, 5, 6]);
  const plain = kind === "";
  const noWindow = plain && anyTime;
  return (
    <form
      className="kp-form"
      onSubmit={(e) => {
        e.preventDefault();
        void act(() => keepApi.addRoutine({ label, kind: plain ? null : kind, from: noWindow ? null : from, to: noWindow ? null : to, days })).then(() => setLabel(""));
      }}
    >
      <input className="field" placeholder={plain ? "Hoover the stairs" : "Morning tablets"} aria-label="New routine" value={label} onChange={(e) => setLabel(e.target.value)} required maxLength={80} />
      <div className="kp-form-row">
        <select className="field" aria-label="What it's about" value={kind} onChange={(e) => setKind(e.target.value as RoutineKind | "")}>
          {ROUTINE_KINDS.map((k) => (
            <option key={k} value={k}>
              {k === "other" ? "Other care (its own name)" : CARE[k].label}
            </option>
          ))}
          <option value="">Plain, like a chore</option>
        </select>
        {!noWindow && (
          <>
            <input className="field kp-time" type="time" aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)} />
            <input className="field kp-time" type="time" aria-label="Until" value={to} onChange={(e) => setTo(e.target.value)} />
          </>
        )}
      </div>
      {plain && (
        <label className="kp-meta kp-check">
          <input type="checkbox" checked={anyTime} onChange={(e) => setAnyTime(e.target.checked)} /> Any time of the day
        </label>
      )}
      <div className="kp-form-row">
        <span className="kp-daypick" role="group" aria-label="Days">
          {DAYS.map((x, i) => (
            <button type="button" key={x} aria-pressed={days.includes(i)} className={days.includes(i) ? "on" : ""} onClick={() => setDays(days.includes(i) ? days.filter((y) => y !== i) : [...days, i])}>
              {x}
            </button>
          ))}
        </span>
        <button className="btn sm primary kp-push" type="submit" disabled={!label.trim()}>
          Add routine
        </button>
      </div>
    </form>
  );
}

// ───────────────────────── How today is ─────────────────────────

function Feel({ ctx }: { ctx: Ctx }) {
  const keepApi = useKeep();
  const { d, name, act, dayArg } = ctx;
  const [open, setOpen] = useState<CareKind | null>(null);
  const by = (k: CareKind) => d.care!.filter((e) => e.kind === k);
  const es = open ? by(open) : [];
  const last = es.at(-1);
  return (
    <>
      <div className="kp-feel">
        {SCALE_KINDS.map((k) => {
          const l = by(k).at(-1);
          return (
            <button key={k} className={`kp-feel-b ${open === k ? "on" : ""}`} aria-expanded={open === k} aria-label={`${CARE[k].label}: ${l?.value ?? "not rated"}. Change`} onClick={() => setOpen(open === k ? null : k)}>
              {CARE[k].label} <b className={l ? (l.by.kind === "you" ? "you" : "agent") : "none"}>{l?.value ?? "—"}</b>
            </button>
          );
        })}
      </div>
      {open && (
        <div className="kp-pick">
          <span className="kp-dots" role="group" aria-label={`${CARE[open].label}, 1 to 5`}>
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                key={n}
                className={`kp-dot ${last?.value === n ? (last.by.kind === "you" ? "you" : "agent") : ""}`}
                aria-pressed={last?.value === n}
                aria-label={`${CARE[open].label} ${n} of 5`}
                onClick={() => void act(() => keepApi.logCare({ kind: open, value: n, day: dayArg, time: dayArg ? "12:00" : undefined })).then(() => setOpen(null))}
              >
                {n}
              </button>
            ))}
          </span>
          <span className="kp-meta">
            {last ? (
              <>
                {hm(last.time)} · <Who by={last.by} name={name} />
                {es.length > 1 &&
                  ` · before that ${es
                    .slice(0, -1)
                    .map((e) => e.value)
                    .join(", ")}`}
              </>
            ) : (
              "Not rated yet. 1 is low, 5 is high."
            )}
          </span>
        </div>
      )}
    </>
  );
}

// ───────────────────────── The day's pages: a win and one true thing ─────────────────────────

function Spread({ ctx }: { ctx: Ctx }) {
  const p = ctx.d.pairs!;
  return (
    <div className="kp-spread">
      <div className="kp-leaf you">
        <h3>You</h3>
        <Mine ctx={ctx} kind="win" w={p.win.you} />
        <Mine ctx={ctx} kind="true" w={p.true.you} />
      </div>
      <div className="kp-leaf agent">
        <h3>{ctx.name}</h3>
        <Theirs ctx={ctx} kind="win" w={p.win.agent} />
        <Theirs ctx={ctx} kind="true" w={p.true.agent} />
      </div>
    </div>
  );
}

const KIND_LABEL = { win: "Win", true: "True thing" } as const;

function Words({ w }: { w: DayWord }) {
  return (
    <>
      <span className="kp-words-t">{w.text}</span>
      <small>
        {at(w.at)}
        {w.was.length > 0 && ` · changed, was “${w.was.at(-1)!.value}”`}
      </small>
    </>
  );
}

function Mine({ ctx, kind, w }: { ctx: Ctx; kind: "win" | "true"; w: DayWord | null }) {
  const keepApi = useKeep();
  const { act, dayArg } = ctx;
  const [text, setText] = useState<string | null>(null);
  const label = KIND_LABEL[kind];
  if (text !== null)
    return (
      <form
        className="kp-words writing"
        onSubmit={(e) => {
          e.preventDefault();
          void act(() => keepApi.writeWord(kind, text, dayArg)).then(() => setText(null));
        }}
      >
        <span className="kp-k">{label}</span>
        <textarea autoFocus aria-label={`Your ${label.toLowerCase()}`} value={text} onChange={(e) => setText(e.target.value)} maxLength={600} rows={3} />
        <span className="kp-words-acts">
          <button className="kp-ink-btn" type="button" onClick={() => setText(null)}>
            Cancel
          </button>
          <button className="kp-ink-btn strong" type="submit" disabled={!text.trim()}>
            Keep it
          </button>
        </span>
      </form>
    );
  return (
    <button className="kp-words" onClick={() => setText(w?.text ?? "")} aria-label={w ? `Your ${label.toLowerCase()}: ${w.text}. Change it` : `Write your ${label.toLowerCase()}`}>
      <span className="kp-k">{label}</span>
      {w ? <Words w={w} /> : <span className="kp-words-blank">Write yours</span>}
    </button>
  );
}

function Theirs({ ctx, kind, w }: { ctx: Ctx; kind: "win" | "true"; w: DayWord | null }) {
  return (
    <div className="kp-words">
      <span className="kp-k">{KIND_LABEL[kind]}</span>
      {w ? <Words w={w} /> : <span className="kp-words-none">Not written{ctx.isToday ? " yet" : ""}.</span>}
    </div>
  );
}

// ───────────────────────── This week ─────────────────────────

function WeekLine({ ctx, onOpen }: { ctx: Ctx; onOpen: () => void }) {
  const { d, name } = ctx;
  const w = d.weekly!;
  const you = Boolean(w.you);
  const agent = Boolean(w.agent);
  const status = !w.question
    ? "Ask one."
    : w.open
      ? you || agent
        ? "Open now."
        : "Open now. Neither of you answered."
      : you && agent
        ? "Both answered. Opens Sunday."
        : you
          ? `You've answered. ${name} hasn't yet.`
          : agent
            ? `${name} has answered. Yours isn't written yet.`
            : "Neither of you has answered yet.";
  return (
    <button className="kp-seal" onClick={onOpen}>
      <Lock {...I} size={15} />
      <span>
        <b>{w.question ? w.question.question : "No question this week yet."}</b>
        {status}
      </span>
    </button>
  );
}

function Weekly({ ctx }: { ctx: Ctx }) {
  const keepApi = useKeep();
  const { d, name, act } = ctx;
  const w = d.weekly!;
  const [asking, setAsking] = useState("");
  const [writing, setWriting] = useState<string | null>(null);
  const [past, setPast] = useState(false);
  const mine = w.you && !isSealed(w.you) ? w.you : null;
  return (
    <div className="kp-stack">
      {w.question ? (
        <p className="kp-q">{w.question.question}</p>
      ) : (
        <form
          className="kp-add"
          onSubmit={(e) => {
            e.preventDefault();
            void act(() => keepApi.ask(asking)).then(() => setAsking(""));
          }}
        >
          <input className="field" placeholder="Ask this week's question" aria-label="This week's question" value={asking} onChange={(e) => setAsking(e.target.value)} maxLength={300} />
          <button className="btn sm primary" type="submit" disabled={!asking.trim()}>
            Ask
          </button>
        </form>
      )}
      {w.question && (
        <div className="kp-envs">
          {writing !== null ? (
            <form
              className="kp-paper you writing"
              onSubmit={(e) => {
                e.preventDefault();
                void act(() => keepApi.answer(writing)).then(() => setWriting(null));
              }}
            >
              <textarea autoFocus aria-label="Your answer" value={writing} onChange={(e) => setWriting(e.target.value)} rows={4} maxLength={2000} />
              <span className="kp-words-acts">
                <button className="kp-ink-btn" type="button" onClick={() => setWriting(null)}>
                  Cancel
                </button>
                <button className="kp-ink-btn strong" type="submit" disabled={!writing.trim()}>
                  Seal it
                </button>
              </span>
            </form>
          ) : mine ? (
            <button className="kp-env you" disabled={w.open} onClick={() => setWriting(mine.text)}>
              <span className="kp-env-h">
                <Lock {...I} size={12} /> Yours
              </span>
              {w.open ? <span className="kp-paper-t">{mine.text}</span> : <span className="kp-env-s">Written {when(mine.at)}. Only you can read it until Sunday.</span>}
            </button>
          ) : (
            <button className="kp-env you blank" disabled={w.open} onClick={() => setWriting("")}>
              <span className="kp-env-h">Yours</span>
              <span className="kp-env-s">{w.open ? "Not written." : "Write yours"}</span>
            </button>
          )}
          <div className={`kp-env agent ${w.agent ? "" : "blank"}`}>
            <span className="kp-env-h">
              {w.agent && !w.open && <Lock {...I} size={12} />} {name}'s
            </span>
            {!w.agent ? <span className="kp-env-s">Not written yet.</span> : isSealed(w.agent) ? <span className="kp-env-s">Sealed. Written {when(w.agent.at)}.</span> : <span className="kp-paper-t">{w.agent.text}</span>}
          </div>
        </div>
      )}
      {!w.open && w.question && <p className="kp-quiet">Both open on {dayName(w.opens)}.</p>}
      {w.past.length > 0 && (
        <>
          <button className="kp-link" onClick={() => setPast(!past)} aria-expanded={past}>
            {past ? "Hide" : "Show"} past weeks ({w.past.length})
          </button>
          {past && (
            <ul className="kp-past">
              {w.past.map((x) => (
                <li key={x.id}>
                  <span className="kp-meta">Week of {dayName(x.week)}</span>
                  <span className="kp-q sm">{x.question}</span>
                  <span className="kp-past-a">
                    <span className="you">You: {x.answers.you?.text ?? "—"}</span>
                    <span className="agent">
                      {name}: {x.answers.agent?.text ?? "—"}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

// ───────────────────────── The rest of the Ledger ─────────────────────────

function petLine(p: PetView, today: string): string {
  const next = p.due[0];
  if (!next?.due) return p.kind ?? "nothing due";
  const n = daysBetween(today, next.due);
  const what = next.kind === "other" ? (next.note ?? "something") : next.kind;
  return n < 0 ? `${what} ${-n} ${plural(-n, "day")} late` : n === 0 ? `${what} today` : n === 1 ? `${what} tomorrow` : `${what} in ${n} days`;
}

function Rest({ ctx, err, onOpen }: { ctx: Ctx; err: (p: Part) => string | undefined; onOpen: (k: RestKind) => void }) {
  const { d } = ctx;
  const pet = d.pets?.[0];
  const c = d.cycle;
  const next = c?.next;
  const rows: { k: RestKind; part?: Part; Icon: LucideIcon; label: string; said: string }[] = [
    { k: "tally", part: "tally", Icon: Scale, label: "Tally", said: d.tally ? (d.tally.open.length ? `${d.tally.open.length} open` : "nothing owed") : "" },
    {
      k: "cycle",
      part: "cycle",
      Icon: Droplets,
      label: "Cycle",
      said: c ? (c.cycleDay ? `day ${c.cycleDay}${next ? ` · next around ${dayName(next.around)}` : ""}` : "nothing logged") : "",
    },
    { k: "pet", part: "pets", Icon: PawPrint, label: pet?.name ?? "Pet", said: d.pets ? (pet ? petLine(pet, d.today) : "add one") : "" },
    { k: "rules", part: "rules", Icon: ScrollText, label: "Our rules", said: d.rules ? (d.rules.length ? String(d.rules.length) : "none yet") : "" },
    { k: "counts", Icon: CalendarRange, label: "Last 7 and 30 days", said: "counts" },
  ];
  return (
    <ul className="kp-rest">
      {rows.map(({ k, part, Icon, label, said }) => {
        const bad = part && err(part);
        return (
          <li key={k}>
            <button onClick={() => onOpen(k)}>
              <Icon {...I} size={16} />
              <span className="kp-rest-l">{label}</span>
              <em className={bad ? "bad" : ""}>{bad ? "couldn't read" : said}</em>
              <ChevronRight {...I} size={14} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

// ───────────────────────── Sheets ─────────────────────────

// ───────────────────────── Tally ─────────────────────────

function Tally({ ctx }: { ctx: Ctx }) {
  const keepApi = useKeep();
  const { d, name, act } = ctx;
  const t = d.tally!;
  const [settling, setSettling] = useState<string | null>(null);
  const [how, setHow] = useState("");
  const [what, setWhat] = useState("");
  const [owes, setOwes] = useState<"you" | "agent">("agent");
  const owesLine = (o: "you" | "agent") => (o === "you" ? `You owe ${name}` : `${name} owes you`);
  return (
    <div className="kp-stack">
      {t.open.length ? (
        <ul className="kp-rows">
          {t.open.map((o) => (
            <li key={o.id} className="kp-owed">
              <span className={`kp-pip ${o.owes}`} aria-hidden="true" />
              <span className="kp-li-main">
                <span>{o.what}</span>
                <span className="kp-meta">
                  {owesLine(o.owes)} · since {when(o.created.at, false)}
                </span>
                {settling === o.id && (
                  <form
                    className="kp-add"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void act(() => keepApi.settleOwed(o.id, how)).then(() => {
                        setSettling(null);
                        setHow("");
                      });
                    }}
                  >
                    <input className="field" autoFocus placeholder="How it was settled" aria-label="How it was settled" value={how} onChange={(e) => setHow(e.target.value)} maxLength={300} />
                    <button className="btn sm primary" type="submit" disabled={!how.trim()}>
                      Settle
                    </button>
                  </form>
                )}
              </span>
              {settling !== o.id && (
                <button className="btn sm ghost" onClick={() => setSettling(o.id)}>
                  Settle
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="kp-quiet">Nothing owed either way.</p>
      )}
      <form
        className="kp-form"
        onSubmit={(e) => {
          e.preventDefault();
          void act(() => keepApi.addOwed(what, owes)).then(() => setWhat(""));
        }}
      >
        <input className="field" placeholder="Something owed" aria-label="What's owed" value={what} onChange={(e) => setWhat(e.target.value)} maxLength={200} />
        <div className="kp-form-row">
          <span className="pswitch" role="radiogroup" aria-label="Who owes">
            {(["agent", "you"] as const).map((o) => (
              <button type="button" key={o} role="radio" aria-checked={owes === o} className={owes === o ? "on" : ""} onClick={() => setOwes(o)}>
                {owesLine(o)}
              </button>
            ))}
          </span>
          <button className="btn sm primary kp-push" type="submit" disabled={!what.trim()}>
            Add
          </button>
        </div>
      </form>
      {t.settled.length > 0 && (
        <>
          <h3 className="kp-sub">Settled</h3>
          <div className="kp-settled">
            {t.settled.map((o) => (
              <p key={o.id}>
                <Check {...I} size={12} /> {o.what}{" "}
                <span className="kp-meta">
                  · {when(o.settled!.at, false)}: {o.settled!.how}
                </span>
              </p>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ───────────────────────── Cycle ─────────────────────────

function Cycle({ ctx }: { ctx: Ctx }) {
  const keepApi = useKeep();
  const { d, act, isToday, dayArg } = ctx;
  const c = d.cycle!;
  const l = c.log;
  const open = c.current && !c.current.end;
  const [flow, setFlow] = useState<(typeof FLOWS)[number] | null>(l?.flow ?? null);
  const [symptoms, setSymptoms] = useState(l?.symptoms.join(", ") ?? "");
  /** Writing a period's start, or the note on the latest start: the words so far. */
  const [starting, setStarting] = useState<string | null>(null);
  const [noting, setNoting] = useState<string | null>(null);
  return (
    <div className="kp-stack">
      {c.cycleDay ? (
        <span className="big">
          <small className="pre">Day</small>
          {c.cycleDay}
          <small>{`of this cycle${open ? ", period on" : ""}`}</small>
        </span>
      ) : (
        <p className="kp-quiet">No start logged yet.</p>
      )}
      {c.current &&
        (noting !== null ? (
          <LineForm
            placeholder="A note on the start"
            label="A note on the start"
            submit="Keep"
            initial={noting}
            onCancel={() => setNoting(null)}
            onSubmit={(note) => act(() => keepApi.notePeriod(note || null)).then(() => setNoting(null))}
          />
        ) : c.current.note ? (
          <button className="kp-line kp-li-btn" aria-label={`On the start: ${c.current.note}. Change it`} onClick={() => setNoting(c.current!.note ?? "")}>
            <span className="kp-meta">Started {dayName(c.current.start)}: </span>
            {c.current.note}
          </button>
        ) : (
          <button className="kp-link" onClick={() => setNoting("")}>
            Add a note on the start
          </button>
        ))}
      {c.next ? (
        <p className="kp-line">
          Next start {c.next.from === c.next.to ? `around ${dayName(c.next.around)}` : `between ${dayName(c.next.from)} and ${dayName(c.next.to)}`}
          <span className="kp-meta">
            {" "}
            · from {c.next.cycles} {plural(c.next.cycles, "cycle")}
          </span>
        </p>
      ) : (
        c.cycleDay !== null && <p className="kp-line kp-meta">A guess at the next start needs two starts logged.</p>
      )}
      {l && (
        <p className="kp-line">
          {[l.flow && l.flow !== "none" && `Flow ${l.flow}`, l.symptoms.join(", "), l.mood && `mood ${l.mood}`, l.energy && `energy ${l.energy}`].filter(Boolean).join(" · ") || l.note}
          <span className="kp-meta"> · {at(l.at)}</span>
        </p>
      )}
      <h3 className="kp-sub">{isToday ? "Today" : dayName(d.day)}</h3>
      <form
        className="kp-form"
        onSubmit={(e) => {
          e.preventDefault();
          void act(() =>
            keepApi.logCycleDay({
              day: dayArg,
              flow,
              symptoms: symptoms
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean),
            }),
          );
        }}
      >
        <div className="kp-daypick wrap" role="radiogroup" aria-label="Flow">
          {FLOWS.map((f) => (
            <button type="button" key={f} role="radio" aria-checked={flow === f} className={flow === f ? "on" : ""} onClick={() => setFlow(flow === f ? null : f)}>
              {f}
            </button>
          ))}
        </div>
        <input className="field" placeholder="Symptoms, with commas" aria-label="Symptoms" value={symptoms} onChange={(e) => setSymptoms(e.target.value)} />
        <div className="kp-form-row">
          {starting === null && (
            <button className="kp-link" type="button" onClick={() => (open ? void act(() => keepApi.endPeriod(dayArg)) : setStarting(""))}>
              {open ? `Period ended ${isToday ? "today" : "that day"}` : `Period started ${isToday ? "today" : "that day"}`}
            </button>
          )}
          <button className="btn sm primary kp-push" type="submit">
            Log
          </button>
        </div>
      </form>
      {starting !== null && (
        <LineForm
          placeholder="A note on the start (optional)"
          label="A note on the start"
          submit={`Started ${isToday ? "today" : "that day"}`}
          onCancel={() => setStarting(null)}
          onSubmit={(note) => act(() => keepApi.startPeriod(dayArg, note || undefined)).then(() => setStarting(null))}
        />
      )}
    </div>
  );
}

// ───────────────────────── Pet ─────────────────────────

function Pets({ ctx }: { ctx: Ctx }) {
  const keepApi = useKeep();
  const { d, act, name: agent } = ctx;
  const [name, setName] = useState("");
  const pet = d.pets![0];
  if (!pet)
    return (
      <form
        className="kp-add"
        onSubmit={(e) => {
          e.preventDefault();
          void act(() => keepApi.addPet({ name }));
        }}
      >
        <input className="field" placeholder="Their name" aria-label="Pet's name" value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn sm primary" type="submit" disabled={!name.trim()}>
          Add
        </button>
      </form>
    );
  const recent = pet.recent.filter((e) => !pet.due.some((x) => x.id === e.id));
  return (
    <div className="kp-stack">
      {pet.kind && <p className="kp-quiet kp-cap">{pet.kind}</p>}
      {pet.due.length > 0 && (
        <>
          <h3 className="kp-sub">Coming up</h3>
          <ul className="kp-list">
            {pet.due.map((e) => (
              <PetRow key={e.id} e={e} right={`due ${dayName(e.due!)}`} agent={agent} />
            ))}
          </ul>
        </>
      )}
      {pet.weight && (
        <p className="kp-line">
          {pet.weight.weightKg} kg <span className="kp-meta">· weighed {dayName(pet.weight.day)}</span>
        </p>
      )}
      {recent.length > 0 && (
        <>
          <h3 className="kp-sub">Lately</h3>
          <ul className="kp-list">
            {recent.map((e) => (
              <PetRow key={e.id} e={e} right={dayName(e.day)} agent={agent} />
            ))}
          </ul>
        </>
      )}
      <PetEventForm act={act} petId={pet.id} />
    </div>
  );
}

function PetRow({ e, right, agent }: { e: PetEvent; right: string; agent: string }) {
  return (
    <li>
      <span />
      <span className="kp-li-main">
        <span>
          <span className="kp-cap">{e.kind}</span>
          {e.weightKg !== null && ` ${e.weightKg} kg`}
          {e.note && `: ${e.note}`}
        </span>
        <span className="kp-meta">
          <Who by={e.by} name={agent} />
        </span>
      </span>
      <span className="kp-meta">{right}</span>
    </li>
  );
}

function PetEventForm({ act, petId }: { act: Act; petId: string }) {
  const keepApi = useKeep();
  const [kind, setKind] = useState<PetEvent["kind"]>("vet");
  const [note, setNote] = useState("");
  const [kg, setKg] = useState("");
  const [due, setDue] = useState("");
  return (
    <form
      className="kp-form"
      onSubmit={(e) => {
        e.preventDefault();
        void act(() => keepApi.addPetEvent(petId, { kind, note: note.trim() || undefined, weightKg: kind === "weight" && kg ? Number(kg) : undefined, due: due || undefined })).then(() => {
          setNote("");
          setKg("");
          setDue("");
        });
      }}
    >
      <h3 className="kp-sub">Add</h3>
      <div className="kp-daypick wrap" role="radiogroup" aria-label="What">
        {PET_EVENTS.map((k) => (
          <button type="button" key={k} role="radio" aria-checked={kind === k} className={kind === k ? "on" : ""} onClick={() => setKind(k)}>
            {k}
          </button>
        ))}
      </div>
      <div className="kp-form-row">
        {kind === "weight" && <input className="field kp-num" type="number" inputMode="decimal" step="0.01" min="0" placeholder="kg" aria-label="Weight in kg" value={kg} onChange={(e) => setKg(e.target.value)} />}
        <input className="field kp-grow" placeholder="A note (optional)" aria-label="Note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />
      </div>
      <div className="kp-form-row">
        <label className="kp-meta kp-due">
          Next one due <input className="field kp-date-in" type="date" value={due} onChange={(e) => setDue(e.target.value)} />
        </label>
        <button className="btn sm primary kp-push" type="submit">
          Add
        </button>
      </div>
    </form>
  );
}

// ───────────────────────── Rules ─────────────────────────

function Rules({ ctx }: { ctx: Ctx }) {
  const keepApi = useKeep();
  const { d, name, act } = ctx;
  const rules = d.rules!;
  const [text, setText] = useState("");
  return (
    <div className="kp-stack">
      {rules.length ? (
        <ol className="kp-rules">
          {rules.map((r) => (
            <li key={r.id} className="kp-rule">
              {r.text}
              <span className="kp-meta">
                {" "}
                · <Who by={r.was.at(-1)?.by ?? r.created.by} name={name} /> {when(r.was.at(-1)?.at ?? r.created.at, false)}
                {r.was.length > 0 && ", changed"}
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="kp-quiet">No rules written down yet.</p>
      )}
      <form
        className="kp-form"
        onSubmit={(e) => {
          e.preventDefault();
          void act(() => keepApi.addRule(text)).then(() => setText(""));
        }}
      >
        <textarea className="field" rows={2} placeholder="A new rule" aria-label="New rule" value={text} onChange={(e) => setText(e.target.value)} maxLength={600} />
        <div className="kp-form-row end">
          <button className="btn sm primary" type="submit" disabled={!text.trim()}>
            Add rule
          </button>
        </div>
      </form>
    </div>
  );
}

// ───────────────────────── Counts ─────────────────────────

function CountsSheet({ data, onRetry }: { data: LedgerResponse; onRetry: () => void }) {
  const [span, setSpan] = useState<7 | 30>(7);
  const c = span === 7 ? data.week : data.month;
  return (
    <div className="kp-stack">
      <span className="pswitch kp-span" role="tablist" aria-label="How many days">
        {([7, 30] as const).map((n) => (
          <button key={n} role="tab" aria-selected={span === n} className={span === n ? "on" : ""} onClick={() => setSpan(n)}>
            Last {n} days
          </button>
        ))}
      </span>
      {hasCounts(c) ? <CountsView c={c} /> : <PartError text={c.error} onRetry={onRetry} />}
    </div>
  );
}

function CountsView({ c }: { c: Counts }) {
  return (
    <div className="kp-counts">
      <ul className="kp-crows">
        {COUNT_KINDS.map((k) => {
          const x = c.care[k];
          const { Icon, label } = CARE[k];
          return (
            <li key={k}>
              <span className="kp-c-l">
                <Icon {...I} size={13} /> {label}
              </span>
              <span className={`kp-strip n${c.days}`} aria-hidden="true">
                {c.strip.map((s) => (
                  <i key={s.day} className={s.kinds.includes(k) ? "on" : ""} />
                ))}
              </span>
              <span className="kp-c-v">{k === "water" ? `${x.total} glasses, on ${x.days} of ${c.days} days` : `${x.entries} logged, on ${x.days} of ${c.days} days`}</span>
            </li>
          );
        })}
        {(c.custom ?? []).map((x) => (
          <li key={`other-${x.label}`}>
            <span className="kp-c-l">
              <Shapes {...I} size={13} /> {x.label}
            </span>
            <span className={`kp-strip n${c.days}`} aria-hidden="true" />
            <span className="kp-c-v">{`${x.entries} logged, on ${x.days} of ${c.days} days`}</span>
          </li>
        ))}
        {SCALE_KINDS.map((k) => (
          <li key={k}>
            <span className="kp-c-l">{CARE[k].label}</span>
            <span className={`kp-strip nums n${c.days}`} aria-label={`${CARE[k].label} by day`}>
              {c.scales[k].map((v, i) => (
                <i key={i}>{v ?? "·"}</i>
              ))}
            </span>
            <span className="kp-c-v">{c.scales[k].filter((v) => v !== null).length} days rated</span>
          </li>
        ))}
      </ul>
      <p className="kp-line kp-meta">
        Routines: {c.routines.done} done{c.routines.late ? `, ${c.routines.late} late` : ""}{c.routines.skipped ? `, ${c.routines.skipped} skipped` : ""}, {c.routines.missed} missed. Doors: {c.doors.ticked} ticked.
      </p>
    </div>
  );
}
