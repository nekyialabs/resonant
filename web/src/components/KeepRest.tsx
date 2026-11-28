import { useState } from "react";
import { CalendarRange, Check, ChevronRight, Droplets, PawPrint, Scale, ScrollText, Shapes, type LucideIcon } from "lucide-react";
import { I, PartError, Who, at, dayName, daysBetween, plural, when, type Act } from "./keep-ui";
import {
  COUNT_KINDS,
  FLOWS,
  PET_EVENTS,
  SCALE_KINDS,
  hasCounts,
  useKeep,
  type Counts,
  type LedgerResponse,
  type Part,
  type PetEvent,
  type PetView,
} from "../keep-api";
import { CARE, LineForm, type Ctx, type RestKind } from "./keep-ledger-ui";

// ───────────────────────── The rest of the Ledger ─────────────────────────

function petLine(p: PetView, today: string): string {
  const next = p.due[0];
  if (!next?.due) return p.kind ?? "nothing due";
  const n = daysBetween(today, next.due);
  const what = next.kind === "other" ? (next.note ?? "something") : next.kind;
  return n < 0 ? `${what} ${-n} ${plural(-n, "day")} late` : n === 0 ? `${what} today` : n === 1 ? `${what} tomorrow` : `${what} in ${n} days`;
}

export function Rest({ ctx, err, onOpen }: { ctx: Ctx; err: (p: Part) => string | undefined; onOpen: (k: RestKind) => void }) {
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

export function Tally({ ctx }: { ctx: Ctx }) {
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

export function Cycle({ ctx }: { ctx: Ctx }) {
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

export function Pets({ ctx }: { ctx: Ctx }) {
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

export function Rules({ ctx }: { ctx: Ctx }) {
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

export function CountsSheet({ data, onRetry }: { data: LedgerResponse; onRetry: () => void }) {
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
