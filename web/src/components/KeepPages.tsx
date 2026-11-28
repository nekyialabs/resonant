import { useState } from "react";
import { Lock } from "lucide-react";
import { I, Who, at, dayName, hm, when } from "./keep-ui";
import { SCALE_KINDS, isSealed, useKeep, type CareKind, type DayWord } from "../keep-api";
import { CARE, type Ctx } from "./keep-ledger-ui";

// ───────────────────────── How today is ─────────────────────────

export function Feel({ ctx }: { ctx: Ctx }) {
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

export function Spread({ ctx }: { ctx: Ctx }) {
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

export function WeekLine({ ctx, onOpen }: { ctx: Ctx; onOpen: () => void }) {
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

export function Weekly({ ctx }: { ctx: Ctx }) {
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
