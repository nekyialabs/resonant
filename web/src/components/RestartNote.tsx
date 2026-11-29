import { useEffect, useState } from "react";
import { RotateCcw, Hourglass } from "lucide-react";
import type { ServerMessage, Socket } from "../api";
import { useAgentName } from "../agent";
import { formatDuration } from "../transcript";

// Two short lines under the conversation, each listening to the session on its own so the
// conversation's own drawing doesn't change for them.

/** A restart of Resonant cut the last turn off and Resonant couldn't pick it up: say so, and why. */
export function RestartNote({ socket, sessionId }: { socket: Socket; sessionId: string }) {
  const [note, setNote] = useState<{ at: number; reason: string } | null>(null);
  const agent = useAgentName();
  useEffect(
    () =>
      socket.on((msg: ServerMessage) => {
        if (!("sessionId" in msg) || msg.sessionId !== sessionId) return;
        if (msg.type === "restart_note") setNote({ at: msg.at, reason: msg.reason });
        // It runs again: the note has done its job.
        else if ((msg.type === "status" && msg.status !== "idle") || (msg.type === "snapshot" && msg.status !== "idle")) setNote(null);
      }),
    [socket, sessionId],
  );
  if (!note) return null;
  return (
    <p className="history-note restart-note" role="status">
      <span>
        <RotateCcw size={13} strokeWidth={1.75} aria-hidden="true" />A restart of Resonant stopped this turn before {agent} finished. {note.reason} Send a message
        to carry on.
      </span>
    </p>
  );
}

interface Retry {
  attempt: number;
  max: number;
  /** When the next try starts. */
  until: number;
  status: number | null;
}

/** What went wrong, by the status the API answered with. */
function why(status: number | null): string {
  if (status === 529) return "Anthropic is overloaded";
  if (status === 429) return "Anthropic asked to slow down";
  if (status && status >= 500) return "Anthropic had a problem";
  if (status === null) return "Couldn't reach Anthropic";
  return "Anthropic didn't answer";
}

function readRetry(message: unknown): Retry | null | undefined {
  const m = message as { type?: string; subtype?: string; attempt?: number; max_retries?: number; retry_delay_ms?: number; error_status?: number | null };
  if (m?.type === "system" && m.subtype === "api_retry") {
    return {
      attempt: Number(m.attempt) || 1,
      max: Number(m.max_retries) || 0,
      until: Date.now() + (Number(m.retry_delay_ms) || 0),
      status: m.error_status ?? null,
    };
  }
  // Anything Claude says, or the turn ending, means the retry worked (or is over).
  if (m?.type === "stream_event" || m?.type === "assistant" || m?.type === "result") return null;
  return undefined;
}

/** "Anthropic is overloaded, trying again (2 of 10)" while Claude Code waits to retry. */
export function RetryLine({ socket, sessionId }: { socket: Socket; sessionId: string }) {
  const [retry, setRetry] = useState<Retry | null>(null);
  const [, tick] = useState(0);
  useEffect(
    () =>
      socket.on((msg: ServerMessage) => {
        if (!("sessionId" in msg) || msg.sessionId !== sessionId) return;
        if (msg.type === "sdk") {
          const r = readRetry(msg.message);
          if (r !== undefined) setRetry(r);
        } else if (msg.type === "snapshot") {
          // Opened mid-turn: the last word on retrying, if any.
          let r: Retry | null = null;
          for (const m of msg.messages) {
            const x = readRetry(m);
            if (x !== undefined) r = x;
          }
          setRetry(msg.status === "idle" ? null : r);
        } else if (msg.type === "status" && msg.status === "idle") setRetry(null);
      }),
    [socket, sessionId],
  );
  useEffect(() => {
    if (!retry) return;
    const t = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(t);
  }, [retry]);
  if (!retry) return null;
  const left = retry.until - Date.now();
  return (
    <div className="retry-line" role="status">
      <Hourglass size={14} strokeWidth={1.75} aria-hidden="true" />
      <span>
        {why(retry.status)}, trying again{retry.max ? ` (${retry.attempt} of ${retry.max})` : ""}
      </span>
      {left >= 1000 && <span className="retry-sub">in {formatDuration(left)}</span>}
    </div>
  );
}
