import { useEffect, useReducer, useRef, type ReactNode } from "react";
import { Lightbulb, X } from "lucide-react";
import { SHORTCUTS, comboKeys } from "../shortcuts";
import { isTouch } from "../mobile";
import { readHistory, step, writeHistory, type TipEvent, type TipState } from "../tips";
import "../tips.css";

// One quiet tip at a time, bottom left, paced by tips.ts: at most one a day, the first an hour
// after this browser first opened Resonant, each until it's closed. "No more tips" ends them here.

/** Look again this often while the page is in view (a day can turn over with the page open). */
const CHECK_MS = 10 * 60_000;
/** Give the page a moment before a tip comes up, so it never lands on top of opening. */
const SETTLE_MS = 20_000;

const keys = (id: keyof typeof SHORTCUTS) => comboKeys(SHORTCUTS[id].combo).join("+");

function words(id: string, agent: string): ReactNode {
  switch (id) {
    case "btw":
      return (
        <>
          Start a message with <kbd>/btw</kbd> to ask {agent} a side question. It's answered above the message box and stays out of the conversation.
        </>
      );
    case "palette":
      return (
        <>
          Press <kbd>{keys("palette")}</kbd> to jump to any session, page or setting.
        </>
      );
    case "select-reply":
      return <>Select a few words in a reply, then press Reply, to answer just that part.</>;
    case "edit-from-here":
      return <>The pencil on one of your messages goes back to before it, so you can change it and try again. Your files can go back too.</>;
    case "shortcuts":
      return (
        <>
          Press <kbd>{keys("help")}</kbd> to see every keyboard shortcut.
        </>
      );
    default:
      return null;
  }
}

function reduce(state: TipState, event: TipEvent): TipState {
  const { state: next, effects } = step(state, event);
  for (const e of effects) if (e.type === "save") writeHistory(e.history);
  return next;
}

export function Tips({ agent, quiet }: { agent: string; quiet?: boolean }) {
  const [state, send] = useReducer(reduce, { kind: "loading" });
  const started = useRef(Date.now());

  useEffect(() => send({ type: "loaded", history: readHistory(), now: Date.now() }), []);

  useEffect(() => {
    if (state.kind !== "resting") return;
    const check = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - started.current < SETTLE_MS) return;
      send({ type: "check", now: Date.now(), keyboard: !isTouch() });
    };
    const first = window.setTimeout(check, Math.max(0, SETTLE_MS - (Date.now() - started.current)));
    const every = window.setInterval(check, CHECK_MS);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(every);
      document.removeEventListener("visibilitychange", check);
    };
  }, [state.kind]);

  if (state.kind !== "showing" || quiet) return null;
  const text = words(state.tip, agent);
  if (!text) return null;
  return (
    <aside className="tip-card" aria-label="Tip">
      <Lightbulb size={15} strokeWidth={1.75} aria-hidden="true" className="tip-icon" />
      <div className="tip-body">
        <p className="tip-text">{text}</p>
        <div className="tip-acts">
          <button type="button" className="btn xs primary" onClick={() => send({ type: "close" })}>
            Got it
          </button>
          <button type="button" className="btn xs muted" onClick={() => send({ type: "stop" })}>
            No more tips
          </button>
        </div>
      </div>
      <button type="button" className="btn icon xs muted tip-x" aria-label="Close the tip" onClick={() => send({ type: "close" })}>
        <X size={14} strokeWidth={1.75} />
      </button>
    </aside>
  );
}
