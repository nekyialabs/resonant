import { useState } from "react";
import { Check, ChevronDown, X } from "lucide-react";
import { I, Who, hm, localHM, when, word, type Act } from "./keep-ui";
import { ROUTINE_KINDS, useKeep, type Door, type Routine, type RoutineKind } from "../keep-api";
import { CARE, LineForm, type Ctx } from "./keep-ledger-ui";

// ───────────────────────── Still open, and what's done ─────────────────────────

type RoutineRow = Routine & { status: Routine["status"] };

/** When a routine's window is, in words: "08:00–10:00", or "any time" for a plain one with none. */
const windowOf = (r: Routine) => (r.from && r.to ? `${hm(r.from)}–${hm(r.to)}` : "any time");

export function Open({ ctx, onManage }: { ctx: Ctx; onManage: () => void }) {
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

export function Manage({ ctx }: { ctx: Ctx }) {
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
