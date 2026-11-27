import { useEffect, useState } from "react";
import { House, MonitorSmartphone } from "lucide-react";
import type { OutsideProcess } from "../../../server/protocol";

// Sessions another app runs. Two Claude Code processes on one session each keep their own
// context and both write to the same file, so the conversation splits in two. Clod won't open
// a session while another app has it; the person can continue in a copy, or take it over,
// which closes the other app's process only after they confirm.

const when = (ms: number) => {
  const d = new Date(ms);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  return sameDay ? `today, ${time}` : `${d.toLocaleDateString(undefined, { day: "numeric", month: "short" })}, ${time}`;
};

/** "claude.exe, PID 26656, since 22 Nov, 09:14" */
export function describeProcess(p: OutsideProcess): string {
  return [p.name || "Claude Code", `PID ${p.pid}`, p.since ? `since ${when(p.since)}` : null].filter(Boolean).join(", ");
}

/** The session is open in another app now. */
export function ElsewhereBanner({
  processes,
  fork,
  onFork,
  onCheck,
  onTakeOver,
  onMarkHome,
  connected,
}: {
  processes: OutsideProcess[];
  fork: boolean;
  onFork: (on: boolean) => void;
  onCheck: () => void;
  onTakeOver: (pids: number[]) => void;
  /** Make it a home session: Clod stops offering to open it. */
  onMarkHome?: () => void;
  connected: boolean;
}) {
  const [confirm, setConfirm] = useState(false);
  const [checking, setChecking] = useState(false);
  const key = processes.map((p) => p.pid).join(",");
  // What's running changed: whatever was being confirmed was something else.
  useEffect(() => {
    setConfirm(false);
  }, [key]);
  // Every answer from the server ends a check, even one that finds the same app still running.
  useEffect(() => setChecking(false), [processes]);
  const many = processes.length > 1;
  const names = processes.map((p) => `${p.name || "Claude Code"} (PID ${p.pid})`).join(" and ");

  return (
    <div className="banner elsewhere-banner" role="status">
      <span className="what">
        <MonitorSmartphone size={16} strokeWidth={1.75} aria-hidden="true" />
        <span>
          <strong>This session is open in another app</strong>
          {many ? ":" : ` (${describeProcess(processes[0])}).`}
          {many && (
            <ul className="elsewhere-list">
              {processes.map((p) => (
                <li key={p.pid}>{describeProcess(p)}</li>
              ))}
            </ul>
          )}{" "}
          Clod won't open it as well, because two of it would split the conversation.
        </span>
      </span>
      {confirm ? (
        <div className="elsewhere-confirm" role="alert">
          <p>
            Close {names} in the other app, then open the session here? Whatever it is doing there stops, and that app shows the session as ended.
          </p>
          <span className="acts">
            <button type="button" className="btn sm" autoFocus onClick={() => setConfirm(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn sm danger"
              disabled={!connected}
              onClick={() => {
                setConfirm(false);
                onTakeOver(processes.map((p) => p.pid));
              }}
            >
              Close it and take over
            </button>
          </span>
        </div>
      ) : (
        <span className="elsewhere-acts">
          <label className="elsewhere-fork">
            <input type="checkbox" checked={fork} onChange={(e) => onFork(e.target.checked)} />
            <span>Continue in a copy (a fork) instead</span>
          </label>
          <span className="acts">
            <button
              type="button"
              className="btn sm"
              disabled={!connected || checking}
              onClick={() => {
                setChecking(true);
                onCheck();
              }}
            >
              {checking ? "Checking…" : "Check again"}
            </button>
            {onMarkHome && (
              <button type="button" className="btn sm" disabled={!connected} title="Clod shows it but never opens it, so it stays with the other app" onClick={onMarkHome}>
                <House size={14} strokeWidth={1.75} aria-hidden="true" />
                Make it a home session
              </button>
            )}
            <button type="button" className="btn sm" disabled={!connected} onClick={() => setConfirm(true)}>
              Take over…
            </button>
          </span>
        </span>
      )}
    </div>
  );
}

/** A home session: Clod shows it, never opens it. */
export function HomeSessionBanner({ agent }: { agent: string }) {
  return (
    <div className="banner home-session-banner" role="status">
      <House size={16} strokeWidth={1.75} aria-hidden="true" />
      <span>
        <strong>This is a home session that runs in another app.</strong> Clod shows it but won't open it, so there's only ever one {agent} in it. Settings › General
        lists home sessions.
      </span>
    </div>
  );
}

export const HOME_BLOCKED = "A home session: it runs in another app, so Clod won't send to it.";
export const ELSEWHERE_BLOCKED = "Open in another app. Take over, or continue in a copy.";
