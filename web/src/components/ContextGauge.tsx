import { useEffect, useId, useRef, useState } from "react";
import { ChevronRight, Minimize2 } from "lucide-react";
import type { ContextInfo } from "../api";
import type { ContextItem, ContextPart, ContextPartId } from "../../../server/protocol";
import { modelName } from "../transcript";
import { useAgentName } from "../agent";

// How full the conversation's context window is, as Claude Code counts it (what /context
// shows). A chip in the session header and a row in the details card, after T3 Code's
// context row: a thin bar that warms from 80% and turns rose from 90%, with a tick where
// Claude Code compacts on its own. Opened, it breaks the window down the way /context does:
// a segmented bar and a list of what fills it, each with its size.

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
          <ContextBreakdown context={context} />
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

/** One row of the breakdown: what it is, its colour, and what's inside it. */
interface Row {
  key: string;
  /** Colour slot (chat-extras.css), or "buffer" / "free". */
  slot: string;
  name: string;
  tokens: number;
  items?: ContextItem[];
}

// The colour each part wears, by its /context row. Six hues checked for colour-blind separation
// in both themes (chat-extras.css); anything Clod doesn't know yet folds into Other, in grey.
const SLOT: Partial<Record<ContextPartId, string>> = {
  system_prompt: "c1",
  system_tools: "c2",
  mcp_tools: "c3",
  mcp_instructions: "c3",
  memory_files: "c4",
  skills: "c5",
  messages: "c6",
};

const NAME: Partial<Record<ContextPartId, string>> = {
  system_prompt: "System prompt",
  system_tools: "Claude Code's tools",
  mcp_tools: "MCP tools",
  memory_files: "Memory files",
  skills: "Skills",
  messages: "Conversation",
  buffer: "Kept free for compacting",
  free: "Free",
};

/** The parts as rows: MCP tools and their instructions together, unknown ones as Other. */
function rows(context: ContextInfo, agent: string): Row[] {
  const out: Row[] = [];
  const byKey = new Map<string, Row>();
  for (const p of context.parts ?? []) {
    const slot = p.kind === "free" ? "free" : p.kind === "buffer" ? "buffer" : SLOT[p.id] ?? "other";
    const key = slot === "c3" ? "mcp" : slot === "other" ? "other" : p.id;
    const row = byKey.get(key);
    if (row) {
      row.tokens += p.tokens;
      continue;
    }
    const r: Row = { key, slot, name: slot === "other" ? "Other" : NAME[p.id] ?? p.name, tokens: p.tokens, items: itemsOf(p, context, agent) };
    byKey.set(key, r);
    out.push(r);
  }
  // Other sits last among what's in use.
  const other = out.findIndex((r) => r.key === "other");
  if (other >= 0) {
    const [r] = out.splice(other, 1);
    const at = out.findIndex((x) => x.slot === "buffer" || x.slot === "free");
    out.splice(at < 0 ? out.length : at, 0, r);
  }
  return out;
}

function itemsOf(p: ContextPart, c: ContextInfo, agent: string): ContextItem[] | undefined {
  if (p.id === "memory_files") return c.memory;
  if (p.id === "mcp_tools") return c.mcp;
  if (p.id === "skills") return c.skills;
  if (p.id === "messages" && c.messages) {
    const m = c.messages;
    const list = [
      { name: "Your messages", tokens: m.you },
      { name: `${agent}'s replies`, tokens: m.replies },
      { name: "Tool calls", tokens: m.toolCalls },
      { name: "Tool results", tokens: m.toolResults },
      { name: "Attachments", tokens: m.attachments },
      { name: "Other", tokens: m.other },
    ].filter((i) => i.tokens > 0);
    return list.length ? list : undefined;
  }
  return undefined;
}

const share = (n: number, max: number) => {
  const p = (n / max) * 100;
  return p >= 10 || p === 0 ? `${Math.round(p)}%` : p < 0.5 ? "<1%" : `${p.toFixed(1).replace(/\.0$/, "")}%`;
};

/**
 * The window broken down like /context: the total, a segmented bar with a tick where Claude
 * Code compacts, and a list of what fills it. Rows with more inside open in place. A reading
 * from before Clod kept the parts shows the plain row.
 */
export function ContextBreakdown({ context, onClose }: { context: ContextInfo; /** Makes the top line a button that folds it away again (the details card). */ onClose?: () => void }) {
  const agent = useAgentName();
  const [hover, setHover] = useState<string | null>(null);
  const [opened, setOpened] = useState<Set<string>>(() => new Set());
  const list = rows(context, agent);
  if (!list.length) {
    return (
      <>
        <ContextRow context={context} />
        <p className="ctx-note dim">The breakdown shows after {agent}'s next reply.</p>
      </>
    );
  }
  const t = tone(context.percent);
  const max = context.max;
  const compactAt = context.compactAt && context.compactAt < max ? context.compactAt : null;
  const left = Math.max(0, (compactAt ?? max) - context.used);
  const toggle = (key: string) =>
    setOpened((s) => {
      const next = new Set(s);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  return (
    <div className={`ctx-break ${t}`}>
      {(() => {
        const head = (
          <>
            <span className="ctx-label">Context</span>
            <span className="ctx-pct">{context.percent}%</span>
            <span className="ctx-value">
              {tokens(context.used)} / {tokens(max)}
            </span>
          </>
        );
        return onClose ? (
          <button type="button" className="ctx-head" aria-expanded="true" title="Hide the breakdown" onClick={onClose}>
            {head}
            <ChevronRight className="ctx-chev open" size={13} strokeWidth={1.75} aria-hidden="true" />
          </button>
        ) : (
          <div className="ctx-head">{head}</div>
        );
      })()}
      <div
        className="ctx-stack"
        role="meter"
        aria-label="Context window"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(100, context.percent)}
        aria-valuetext={`${context.percent}% used, ${tokens(context.used)} of ${tokens(max)} tokens`}
      >
        {list
          .filter((r) => r.slot !== "free" && r.tokens > 0)
          .map((r) => (
            <span
              key={r.key}
              className={`ctx-seg s-${r.slot}${hover && hover !== r.key ? " dim" : ""}`}
              style={{ flexGrow: r.tokens, flexBasis: 0 }}
              title={`${r.name}: ${tokens(r.tokens)} (${share(r.tokens, max)})`}
              onPointerEnter={(e) => e.pointerType === "mouse" && setHover(r.key)}
              onPointerLeave={() => setHover(null)}
            />
          ))}
        {(() => {
          const free = list.find((r) => r.slot === "free");
          return free && free.tokens > 0 ? <span className="ctx-seg s-free" style={{ flexGrow: free.tokens, flexBasis: 0 }} /> : null;
        })()}
        {compactAt !== null && <span className="ctx-tick" style={{ left: `${(compactAt / max) * 100}%` }} aria-hidden="true" />}
      </div>
      <p className="ctx-sub">
        {compactAt !== null ? (
          <>
            Compacts on its own at {tokens(compactAt)}: {left > 0 ? <><b>{tokens(left)}</b> to go.</> : <b>due now.</b>}
          </>
        ) : (
          <>
            Auto-compact is off: <b>{tokens(left)}</b> left.
          </>
        )}
      </p>
      <ul className="ctx-legend">
        {list.filter((r) => r.tokens > 0 || r.slot !== "free").map((r) => {
          const more = Boolean(r.items?.length);
          const isOpen = opened.has(r.key);
          const head = (
            <>
              <span className={`ctx-sw s-${r.slot}`} aria-hidden="true" />
              <span className="ctx-name">{r.name}</span>
              <span className="ctx-tok">{tokens(r.tokens)}</span>
              <span className="ctx-share">{share(r.tokens, max)}</span>
              {more ? <ChevronRight className="ctx-chev" size={13} strokeWidth={1.75} aria-hidden="true" /> : <span className="ctx-chev" />}
            </>
          );
          return (
            <li key={r.key} className={hover === r.key ? "hot" : undefined} onPointerEnter={(e) => e.pointerType === "mouse" && setHover(r.key)} onPointerLeave={() => setHover(null)}>
              {more ? (
                <button type="button" className="ctx-line" aria-expanded={isOpen} onClick={() => toggle(r.key)}>
                  {head}
                </button>
              ) : (
                <div className="ctx-line">{head}</div>
              )}
              {more && isOpen && (
                <ul className="ctx-items">
                  {r.items!.map((i) => (
                    <li key={i.name}>
                      <span className="ctx-name" title={i.name}>
                        {i.name}
                      </span>
                      <span className="ctx-tok">{tokens(i.tokens)}</span>
                    </li>
                  ))}
                  {r.key === "messages" && context.messages?.byTool.length ? (
                    <li className="ctx-items-head">
                      <span className="ctx-name">
                        Heaviest tools: {context.messages.byTool.slice(0, 3).map((x) => `${x.name} ${tokens(x.tokens)}`).join(", ")}
                      </span>
                    </li>
                  ) : null}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      {context.deferred ? <p className="ctx-note dim">Not counted yet: {tokens(context.deferred)} of tool details wait behind tool search until {agent} loads them.</p> : null}
    </div>
  );
}
