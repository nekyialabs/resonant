import { useEffect, useId, useRef, useState } from "react";
import { Minimize2 } from "lucide-react";
import type { ContextInfo } from "../api";
import { modelName } from "../transcript";
import { useAgentName } from "../agent";

// How full the conversation's context window is, as Claude Code counts it (what /context
// shows). A chip in the session header and a row in the details card, after T3 Code's
// context row: a thin bar that warms from 80% and turns rose from 90%.

export function tokens(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  if (n < 999_500) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

const tone = (pct: number) => (pct >= 90 ? "full" : pct >= 80 ? "warn" : "");

function Bar({ pct }: { pct: number }) {
  const fill = Math.max(0, Math.min(100, pct));
  return (
    <span className="ctx-bar" aria-hidden="true">
      {fill > 0 && <span style={{ width: `max(${fill}%, 3px)` }} />}
    </span>
  );
}

/** The header chip; its card says what the number means and offers /compact. */
export function ContextChip({ context, onCompact }: { context: ContextInfo; onCompact?: () => void }) {
  const agent = useAgentName();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const cardId = useId();
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const pct = context.percent;
  const t = tone(pct);
  return (
    <span className="usage-wrap ctx-wrap" ref={wrap}>
      <button
        className={`usage-chip ctx-chip ${t}`}
        aria-expanded={open}
        aria-controls={cardId}
        aria-label={`Context ${pct}% full: ${tokens(context.used)} of ${tokens(context.max)} tokens`}
        data-tip={t ? "The context window is nearly full. Claude Code compacts it soon." : "How full the context window is"}
        onClick={() => setOpen(!open)}
      >
        <Bar pct={pct} />
        {pct}%
      </button>
      {open && (
        <div className="usage-card ctx-card" id={cardId} role="dialog" aria-label="Context window">
          <ContextRow context={context} />
          <p className="ctx-note">
            {t
              ? "When it fills, Claude Code compacts the conversation: a summary takes the place of the older messages."
              : `Everything ${agent} has in mind for this conversation: your messages, its replies, tool results, and its instructions. When it fills, Claude Code compacts it into a summary.`}
          </p>
          {context.model && <p className="ctx-note dim">Measured for {modelName(context.model)}, after the last turn.</p>}
          {onCompact && (
            <button
              type="button"
              className="btn sm"
              onClick={() => {
                setOpen(false);
                onCompact();
              }}
            >
              <Minimize2 size={14} strokeWidth={1.75} aria-hidden="true" />
              Compact now
            </button>
          )}
        </div>
      )}
    </span>
  );
}

/** "Context  [bar]  68k / 200k", for the chip's card and the details card. */
export function ContextRow({ context }: { context: ContextInfo }) {
  const t = tone(context.percent);
  return (
    <div className={`ctx-row ${t}`} role="meter" aria-label="Context window" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, context.percent)} aria-valuetext={`${context.percent}% used`}>
      <span className="ctx-label">Context</span>
      <Bar pct={context.percent} />
      <span className="ctx-value">
        {tokens(context.used)} / {tokens(context.max)}
      </span>
    </div>
  );
}
