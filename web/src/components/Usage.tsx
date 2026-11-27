import { useEffect, useId, useRef, useState } from "react";
import { ChartColumn, ChevronRight, Coins } from "lucide-react";
import { apiFor, type SessionSummary, type SessionUsage, type UsageOverview, type UsageTotals } from "../api";
import { MenuButton } from "./MenuButton";
import { thumbRef } from "./ui/thumb";
import { ListSkeleton } from "./ui/Skeleton";
import { Empty } from "./ui/Empty";

// Token use and what it would cost on the API. Most people are on a subscription, so the dollar
// figure is a yardstick ("API-equivalent estimate"), never a bill.

export function tokens(n: number) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(n);
}

export function dollars(usd: number) {
  if (usd > 0 && usd < 0.01) return "<$0.01";
  return `$${usd.toFixed(usd < 100 ? 2 : 0)}`;
}

const tokensIn = (u: UsageTotals) => u.input + u.cacheRead + u.cacheWrite5m + u.cacheWrite1h;

/** What the session's tokens would cost on the API, by kind and by model. The header chip's card,
 *  and on a phone a row in the session details sheet. */
export function UsageBreakdown({ usage, onOpenTotals }: { usage: SessionUsage; onOpenTotals: () => void }) {
  const cost = dollars(usage.costUsd);
  const models = Object.entries(usage.byModel).sort((a, b) => b[1].costUsd - a[1].costUsd);
  return (
    <>
      <div className="uc-head">
        <span className="uc-cost">{cost}</span>
        <span className="uc-note">API-equivalent estimate</span>
      </div>
      <dl className="uc-grid">
        <dt>Tokens in</dt>
        <dd>{tokens(tokensIn(usage))}</dd>
        <dt>From cache</dt>
        <dd>{tokens(usage.cacheRead)}</dd>
        <dt>Written to cache</dt>
        <dd>{tokens(usage.cacheWrite5m + usage.cacheWrite1h)}</dd>
        <dt>Tokens out</dt>
        <dd>{tokens(usage.output)}</dd>
        <dt>Replies</dt>
        <dd>{usage.messages}</dd>
        {usage.subagents && usage.subagents.messages > 0 && (
          <>
            <dt>Subagents</dt>
            <dd>{dollars(usage.subagents.costUsd)}</dd>
          </>
        )}
      </dl>
      {models.length > 1 && (
        <ul className="uc-models">
          {models.map(([model, t]) => (
            <li key={model}>
              <span>{model}</span>
              <span>{dollars(t.costUsd)}</span>
            </li>
          ))}
        </ul>
      )}
      {models.length === 1 && <p className="uc-small">{models[0][0]}</p>}
      {usage.unpricedModels.length > 0 && <p className="uc-small">No price known for {usage.unpricedModels.join(", ")}, so it isn't counted.</p>}
      <p className="uc-small">What the same use would cost on the API. A subscription is billed differently.</p>
      <button className="inline-btn uc-more" onClick={onOpenTotals}>
        <ChartColumn size={14} strokeWidth={1.75} aria-hidden="true" />
        All sessions
        <ChevronRight size={14} strokeWidth={1.75} aria-hidden="true" />
      </button>
    </>
  );
}

/** The session header chip. Opens a small card with the breakdown (a tooltip can't be read on a phone). */
export function UsageChip({ usage, onOpenTotals }: { usage: SessionUsage; onOpenTotals: () => void }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const cardId = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const cost = dollars(usage.costUsd);
  return (
    <span className="usage-wrap" ref={wrap}>
      <button
        className="usage-chip"
        aria-expanded={open}
        aria-controls={cardId}
        aria-label={`Usage: API-equivalent estimate ${cost}`}
        title="API-equivalent estimate"
        onClick={() => setOpen(!open)}
      >
        <Coins size={12} strokeWidth={1.75} aria-hidden="true" />~{cost}
      </button>
      {open && (
        <div className="usage-card" id={cardId} role="dialog" aria-label="Session usage">
          <UsageBreakdown usage={usage} onOpenTotals={() => (setOpen(false), onOpenTotals())} />
        </div>
      )}
    </span>
  );
}

const RANGES = [7, 30, 90] as const;

/** Totals across every session changed in the last few days, biggest first. */
export function UsageView({
  sessions,
  machines = ["local"],
  onOpen,
  onMenu,
}: {
  sessions: SessionSummary[];
  /** Machines to add up, each asked for its own sessions. */
  machines?: string[];
  onOpen: (sessionId: string) => void;
  onMenu: () => void;
}) {
  const [days, setDays] = useState<number>(7);
  const [data, setData] = useState<{ days: number; overview: UsageOverview } | null>(null);
  const [error, setError] = useState("");
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setError("");
    Promise.all(machines.map((m) => apiFor(m).usageOverview(days)))
      .then((all) => !cancelled && setData({ days, overview: combine(all) }))
      .catch((err) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [days, machines.join("\n")]);

  const byId = new Map(sessions.map((s) => [s.sessionId, s]));
  const fresh = data?.days === days ? data.overview : null;
  const rows = fresh?.sessions ?? [];
  const top = rows[0]?.usage.costUsd || 1;
  const shown = showAll ? rows : rows.slice(0, 25);
  const t = fresh?.total;

  return (
    <section className="convo">
      <header className="topbar">
        <MenuButton onClick={onMenu} />
        <div className="crumb">
          <h1 className="crumb-title">Usage</h1>
        </div>
        <div className="seg" role="radiogroup" aria-label="Period" ref={thumbRef}>
          {RANGES.map((d) => (
            <button key={d} role="radio" aria-checked={days === d} onClick={() => (setDays(d), setShowAll(false))}>
              {d} days
            </button>
          ))}
        </div>
      </header>
      <div className="scroll">
        <div className="column usage-view">
          {error && <p className="banner error">{error}</p>}
          {!fresh && !error && <ListSkeleton label="Adding up your sessions" rows={5} />}
          {t && (
            <>
              <div className="uv-total">
                <span className="uv-cost">{dollars(t.costUsd)}</span>
                <span className="uv-note">
                  API-equivalent estimate for the last {days} days. Your subscription is billed differently, so this is a yardstick, not a bill.
                </span>
              </div>
              <dl className="uv-stats">
                <div>
                  <dt>Sessions</dt>
                  <dd>{rows.length}</dd>
                </div>
                <div>
                  <dt>Replies</dt>
                  <dd>{t.messages.toLocaleString()}</dd>
                </div>
                <div>
                  <dt>Tokens in</dt>
                  <dd>{tokens(tokensIn(t))}</dd>
                </div>
                <div>
                  <dt>From cache</dt>
                  <dd>{tokensIn(t) ? `${Math.round((t.cacheRead / tokensIn(t)) * 100)}%` : "0%"}</dd>
                </div>
                <div>
                  <dt>Tokens out</dt>
                  <dd>{tokens(t.output)}</dd>
                </div>
              </dl>
              {rows.length > 0 ? (
                <>
                  <h2 className="uv-h">By session</h2>
                  <ol className="uv-list">
                    {shown.map((r) => {
                      const s = byId.get(r.sessionId);
                      return (
                        <li key={r.sessionId}>
                          <button className="uv-row" onClick={() => onOpen(r.sessionId)}>
                            <span className="uv-title">{s?.title ?? "Untitled session"}</span>
                            <span className="uv-folder">{s?.cwd ? folderOf(s.cwd) : r.project}</span>
                            <span className="uv-num">{dollars(r.usage.costUsd)}</span>
                            <span className="uv-bar" aria-hidden="true">
                              <span style={{ width: `${Math.max(1, (r.usage.costUsd / top) * 100)}%` }} />
                            </span>
                            <span className="uv-sub">
                              {tokens(r.usage.output)} out · {r.usage.messages} {r.usage.messages === 1 ? "reply" : "replies"}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ol>
                  {rows.length > shown.length && (
                    <button className="inline-btn muted uv-more" onClick={() => setShowAll(true)}>
                      Show {rows.length - shown.length} more
                    </button>
                  )}
                </>
              ) : (
                <Empty Icon={ChartColumn} title="Quiet stretch">
                  No sessions with replies in the last {days} days.
                </Empty>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}

function folderOf(cwd: string) {
  const parts = cwd.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || cwd;
}

/** Several machines' overviews as one: totals added up, sessions merged, biggest first. */
function combine(all: UsageOverview[]): UsageOverview {
  if (all.length === 1) return all[0]!;
  const total = { input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, costUsd: 0, messages: 0 } as UsageTotals;
  for (const o of all) for (const k of Object.keys(total) as (keyof UsageTotals)[]) total[k] += o.total[k] ?? 0;
  return {
    since: Math.min(...all.map((o) => o.since)),
    total,
    sessions: all.flatMap((o) => o.sessions).sort((a, b) => b.usage.costUsd - a.usage.costUsd),
  };
}
