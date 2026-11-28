import { useState, type ReactNode } from "react";
import { Check, Heart, Shapes, X } from "lucide-react";
import { I, Section, Who, at, dayName, hm, nowHM, plural, whoName, type Act } from "./keep-ui";
import { COUNT_KINDS, useKeep, type CareEntry, type CareKind, type Slip, type Want } from "../keep-api";
import { CARE, type Ctx } from "./keep-ledger-ui";

// ───────────────────────── The top of the day: slips, and the agent's want ─────────────────────────

export function Strip({ ctx, hour }: { ctx: Ctx; hour: number }) {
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

export function Ribbon({ ctx, onOpen }: { ctx: Ctx; onOpen: (k: CareKind) => void }) {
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
export function OtherLine({ ctx, onOpen }: { ctx: Ctx; onOpen: () => void }) {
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

export function CareSheet({ ctx, kind }: { ctx: Ctx; kind: CareKind }) {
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
