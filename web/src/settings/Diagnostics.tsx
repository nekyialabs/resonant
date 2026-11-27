import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Copy, RefreshCw, Square } from "lucide-react";
import { apiFor, type DiagnosticsInfo } from "../api";
import { folderName } from "../folders";
import { modeInfo } from "../components/ModePicker";
import { useAgentName } from "../agent";
import { formatDuration } from "../transcript";
import { useSettings } from "./sections";
import { SavedNote, SettingsGroup, SettingsRow } from "./ui";
import { Switch } from "./ext";
import { useMachineSettings } from "./useMachineSettings";

// Settings › Diagnostics: one machine's Clod, for when something went wrong. How it last
// stopped and what a restart picked up, the Claude Code sessions running now (with Stop),
// versions, errors pages reported, and the server's log. "Copy report" puts it all in one
// piece of text for a bug report.

const POLL_MS = 5000;

export function DiagnosticsSection() {
  const { machine, machines } = useSettings();
  const name = machines.find((m) => m.id === machine)?.name || "this machine";
  const agent = useAgentName();
  const { settings, error: settingsError, saved, save } = useMachineSettings(machine);
  const [info, setInfo] = useState<DiagnosticsInfo | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [stopping, setStopping] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);

  const load = useCallback(() => {
    apiFor(machine)
      .diagnostics()
      .then((d) => {
        setInfo(d);
        setError("");
      })
      .catch((err: Error) => setError(/not found/i.test(err.message) ? `${name} runs a Clod from before Diagnostics. Update it to see this.` : err.message));
  }, [machine, name]);

  useEffect(() => {
    setInfo(null);
    load();
    const t = window.setInterval(() => document.visibilityState === "visible" && load(), POLL_MS);
    return () => window.clearInterval(t);
  }, [load]);

  const stop = async (sessionId: string) => {
    setConfirm(null);
    setStopping(sessionId);
    try {
      await apiFor(machine).stopSession(sessionId);
    } catch (err) {
      setError((err as Error).message);
    }
    setStopping(null);
    load();
  };

  const copyReport = () => {
    if (!info) return;
    void navigator.clipboard
      ?.writeText(report(info))
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1800);
      })
      .catch(() => setError("Couldn't copy. The browser didn't allow it."));
  };

  // Ages from the server's clock, so a phone whose clock is off still reads right.
  const skew = info ? Date.now() - info.now : 0;
  const since = (at: number) => formatAgo(Date.now() - skew - at);

  return (
    <>
      <p className="st-lead">
        What Clod on {name} is doing, how it last stopped, and what went wrong lately. When something needs fixing, copy the report and paste it where you'll
        look at it.
      </p>
      <div className="dg-tools">
        <button type="button" className="btn sm primary" onClick={copyReport} disabled={!info}>
          <Copy size={14} strokeWidth={1.75} aria-hidden="true" />
          {copied ? "Copied" : "Copy report"}
        </button>
        <button type="button" className="btn sm" onClick={load}>
          <RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" />
          Refresh
        </button>
        <span className="grow" />
        <span className="st-note">Check a report before you share it: the log can hold folder names and bits of conversations.</span>
      </div>
      {error && <p className="error small">{error}</p>}

      <SettingsGroup title="Restarts">
        <SettingsRow
          title="Pick up turns a restart cut off"
          hint={`When Clod restarts while ${agent} works (an update, a deploy, a crash, the computer restarting), it opens the session again and tells ${agent} to carry on. Never for home sessions or sessions another app has open, and not after more than an hour away.`}
        >
          {settings && (
            <Switch
              checked={settings.carryOn !== false}
              disabled={settings.carryOn === undefined}
              label="Pick up turns a restart cut off"
              onChange={(on) => void save({ carryOn: on })}
            />
          )}
        </SettingsRow>
        <SettingsRow title="This start" hint={info ? startLine(info, since) : "…"} />
        {info?.lastCrash && (
          <SettingsRow
            title="Last crash"
            hint={
              <>
                {since(info.lastCrash.at)}: <code>{info.lastCrash.message}</code>
              </>
            }
          />
        )}
        {info?.carried.length ? (
          <div className="st-row">
            <ul className="dg-list" aria-label="Turns the last restart cut off">
              {info.carried.map((c) => (
                <li key={c.sessionId} className="dg-row">
                  <span className={`dg-dot ${c.carried ? "ok" : "stopped"}`} aria-hidden="true" />
                  <span className="dg-main">
                    <span className="dg-title">{c.title}</span>
                    <span className="dg-sub">
                      {c.carried
                        ? `Picked up again${c.queued ? `, with ${c.queued} queued ${c.queued === 1 ? "message" : "messages"}` : ""}`
                        : `Stopped. ${c.reason ?? ""}`}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </SettingsGroup>
      <SavedNote saved={saved} error={settingsError} />

      <SettingsGroup title="Claude Code running now">
        <div className="st-row">
          {!info ? (
            <p className="dg-empty">Looking…</p>
          ) : info.sessions.length === 0 ? (
            <p className="dg-empty">No Claude Code is running on {name}. A session starts one when you send it a message.</p>
          ) : (
            <ul className="dg-list" aria-label="Sessions with Claude Code running">
              {info.sessions.map((s, i) => {
                const id = s.sessionId ?? `new-${i}`;
                const state = s.waiting ? "waiting" : s.status === "idle" ? "idle" : "running";
                const what =
                  state === "waiting"
                    ? "waiting for you"
                    : state === "running"
                      ? `working${s.turnSince ? ` for ${formatDuration(Date.now() - skew - s.turnSince)}` : ""}`
                      : `idle, last active ${since(s.lastActivity)}`;
                return (
                  <li key={id} className="dg-row">
                    <span className={`dg-dot ${state}`} aria-hidden="true" />
                    <span className="dg-main">
                      <span className="dg-title">{s.title}</span>
                      <span className="dg-sub">{[what, folderName(s.cwd), modeInfo(s.mode).label, s.model].filter(Boolean).join(" · ")}</span>
                    </span>
                    {s.sessionId &&
                      (confirm === s.sessionId ? (
                        <>
                          <button type="button" className="btn sm" onClick={() => setConfirm(null)}>
                            Keep
                          </button>
                          <button type="button" className="btn sm danger" onClick={() => void stop(s.sessionId!)}>
                            {state === "idle" ? "Close it" : "Stop the turn"}
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="btn sm"
                          disabled={stopping === s.sessionId}
                          aria-label={`Stop Claude Code in ${s.title}`}
                          onClick={() => setConfirm(s.sessionId)}
                        >
                          <Square size={12} strokeWidth={2} aria-hidden="true" />
                          {stopping === s.sessionId ? "Stopping…" : "Stop"}
                        </button>
                      ))}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <SettingsRow
          title="What Stop does"
          hint="Closes that session's Claude Code. A turn in progress ends where it is, and the conversation picks up again with your next message."
        />
      </SettingsGroup>

      <SettingsGroup title="Versions">
        <div className="st-row">
          {info ? (
            <dl className="dg-facts">
              <dt>Clod</dt>
              <dd>
                {info.clod.version}
                {info.clod.commit && (
                  <>
                    {" "}
                    · <code>{info.clod.commit}</code>
                  </>
                )}
              </dd>
              <dt>Claude Code</dt>
              <dd>
                {info.sdk.claudeCodeVersion ?? "unknown"} (Agent SDK {info.sdk.version})
              </dd>
              <dt>Node</dt>
              <dd>{info.node}</dd>
              <dt>Computer</dt>
              <dd>
                {info.hostname} · {info.platform} {info.arch}
              </dd>
              <dt>Running since</dt>
              <dd>
                {since(info.startedAt)} · process {info.pid}
              </dd>
            </dl>
          ) : (
            <p className="dg-empty">…</p>
          )}
        </div>
      </SettingsGroup>

      {info && info.clientErrors.length > 0 && (
        <SettingsGroup title="Errors pages reported">
          <div className="st-row">
            <ul className="dg-list">
              {[...info.clientErrors]
                .reverse()
                .slice(0, 8)
                .map((e, i) => (
                  <li key={`${e.at}-${i}`} className="dg-row">
                    <span className="dg-dot stopped" aria-hidden="true" />
                    <span className="dg-main">
                      <span className="dg-title">{e.message}</span>
                      <span className="dg-sub">
                        {cap(e.where)} · {since(e.at)}
                        {e.agent ? ` · ${device(e.agent)}` : ""}
                      </span>
                    </span>
                  </li>
                ))}
            </ul>
          </div>
        </SettingsGroup>
      )}

      <LogView info={info} />
    </>
  );
}

function LogView({ info }: { info: DiagnosticsInfo | null }) {
  const [errorsOnly, setErrorsOnly] = useState(false);
  const box = useRef<HTMLPreElement>(null);
  const stick = useRef(true);
  const lines = (info?.log ?? []).filter((l) => !errorsOnly || l.stream === "err");
  useLayoutEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [info, errorsOnly]);
  return (
    <section className="st-group">
      <h3 className="st-group-h">
        Server log
        <span className="st-open">
          <label className="dg-check">
            <Switch checked={errorsOnly} onChange={setErrorsOnly} label="Errors only" /> Errors only
          </label>
        </span>
      </h3>
      <pre
        className="dg-log"
        ref={box}
        tabIndex={0}
        aria-label="The last lines Clod's server wrote"
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {!info
          ? "…"
          : lines.length === 0
            ? errorsOnly
              ? "No errors."
              : "Nothing yet."
            : lines.map((l, i) => (
                <span key={i} className={`${l.stream === "err" ? "err" : ""} ${l.before ? "before" : ""}`}>
                  <span className="t">{l.at ? clock(l.at) : ""}</span>
                  {l.text}
                  {"\n"}
                </span>
              ))}
      </pre>
      <p className="st-note">The last 500 lines. Dimmer lines are from before the last restart.</p>
    </section>
  );
}

function startLine(info: DiagnosticsInfo, since: (at: number) => string): string {
  const started = `Started ${since(info.startedAt)}`;
  const s = info.lastStop;
  if (s.how === "first") return `${started}.`;
  if (s.how === "clean") return `${started}, after a clean stop${s.at ? ` ${since(s.at)}` : ""}${s.detail ? ` (${s.detail})` : ""}.`;
  if (s.how === "crash") return `${started}, after a crash${s.at ? ` ${since(s.at)}` : ""}.`;
  return `${started}. The Clod before it stopped without warning${s.at ? ` around ${since(s.at)}` : ""}: the computer restarted or lost power, or the process was killed.`;
}

/** Everything on this page as one piece of text. */
export function report(d: DiagnosticsInfo): string {
  const t = (at: number | null) => (at ? new Date(at).toISOString() : "unknown");
  const out: string[] = [
    `Clod diagnostics, ${d.machine} (${t(d.now)})`,
    "",
    `Clod ${d.clod.version}${d.clod.commit ? ` (${d.clod.commit})` : ""}; Claude Code ${d.sdk.claudeCodeVersion ?? "unknown"} via Agent SDK ${d.sdk.version}; Node ${d.node}; ${d.platform} ${d.arch}`,
    `Started ${t(d.startedAt)}, pid ${d.pid}. Before that: ${d.lastStop.how}${d.lastStop.at ? ` at ${t(d.lastStop.at)}` : ""}${d.lastStop.detail ? ` (${d.lastStop.detail})` : ""}`,
  ];
  if (d.lastCrash) out.push("", `Last crash ${t(d.lastCrash.at)}: ${d.lastCrash.message}`, ...(d.lastCrash.stack ?? "").split("\n").slice(0, 12));
  if (d.carried.length) {
    out.push("", "Turns the last restart cut off:");
    for (const c of d.carried)
      out.push(`  ${c.sessionId.slice(0, 8)} ${c.carried ? `picked up${c.queued ? ` (+${c.queued} queued)` : ""}` : `stopped: ${c.reason ?? ""}`}`);
  }
  out.push("", `Claude Code running now: ${d.sessions.length}`);
  for (const s of d.sessions)
    out.push(
      `  ${(s.sessionId ?? "new").slice(0, 8)} ${s.status}${s.waiting ? " (waiting for approval)" : ""} · ${s.mode} · ${s.model ?? "default model"} · ${folderName(s.cwd)}`,
    );
  if (d.clientErrors.length) {
    out.push("", "Errors pages reported:");
    for (const e of d.clientErrors.slice(-10))
      out.push(
        `  ${t(e.at)} ${e.where}: ${e.message}${e.agent ? ` [${device(e.agent)}]` : ""}`,
        ...(e.stack ?? "")
          .split("\n")
          .slice(1, 4)
          .map((l) => `      ${l.trim()}`),
      );
  }
  out.push("", "Server log (last 150 lines):");
  for (const l of d.log.slice(-150)) out.push(`${l.at ? t(l.at) : "?"} ${l.stream === "err" ? "!" : " "} ${l.text}`);
  return out.join("\n");
}

function formatAgo(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "iPhone", "Android", "Windows"… from a browser's user agent. */
function device(agent: string): string {
  if (/iPhone|iPad/.test(agent)) return "iPhone or iPad";
  if (/Android/.test(agent)) return "Android";
  if (/Windows/.test(agent)) return "Windows";
  if (/Mac OS X/.test(agent)) return "Mac";
  if (/Linux/.test(agent)) return "Linux";
  return "a browser";
}
