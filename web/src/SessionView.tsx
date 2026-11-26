import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { api, type ServerMessage, type SessionSummary, Socket } from "./api";
import type { PermissionRequest, SessionStatus } from "../../server/protocol";
import { Transcript, toolSummary } from "./transcript";
import { ItemList } from "./components/ItemList";
import { Markdown } from "./components/Markdown";
import { SidePanel } from "./components/SidePanel";
import { MenuButton } from "./components/MenuButton";

interface Props {
  sessionId: string;
  summary: SessionSummary | null;
  socket: Socket;
  connected: boolean;
  onForked: (newId: string) => void;
  panel: string | null;
  onPanel: (p: string | null) => void;
  onMenu: () => void;
}

export function SessionView({ sessionId, summary, socket, connected, onForked, panel, onPanel, onMenu }: Props) {
  const transcript = useRef(new Transcript());
  const [version, rerender] = useReducer((n: number) => n + 1, 0);
  const [loading, setLoading] = useState(true);
  const [olderCount, setOlderCount] = useState(0);
  const [status, setStatus] = useState<SessionStatus>(summary?.status ?? "idle");
  const [draft, setDraft] = useState("");
  const [permissions, setPermissions] = useState<PermissionRequest[]>([]);
  const [error, setError] = useState("");
  const [text, setText] = useState("");
  const [fork, setFork] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  // Default to forking when the session looks like it's still open in a terminal.
  useEffect(() => setFork(Boolean(summary?.maybeOpenElsewhere)), [summary?.maybeOpenElsewhere]);

  // Saved history first, then live updates.
  useEffect(() => {
    let cancelled = false;
    const t = (transcript.current = new Transcript());
    setLoading(true);
    api
      .history(sessionId)
      .then((h) => {
        if (cancelled) return;
        for (const m of h.messages) t.add(m, false);
        setOlderCount(h.total - h.messages.length);
        setLoading(false);
        rerender();
        socket.send({ type: "subscribe", sessionId });
      })
      .catch((err) => !cancelled && (setError(err.message), setLoading(false)));
    return () => {
      cancelled = true;
      socket.send({ type: "unsubscribe", sessionId });
    };
  }, [sessionId, socket]);

  // The server forgets subscriptions when the socket drops, so ask again after reconnecting.
  const wasConnected = useRef(connected);
  useEffect(() => {
    if (connected && !wasConnected.current && !loading) socket.send({ type: "subscribe", sessionId });
    wasConnected.current = connected;
  }, [connected, loading, sessionId, socket]);

  useEffect(
    () =>
      socket.on((msg: ServerMessage) => {
        if (msg.type === "session_started" && msg.forkedFrom === sessionId) return onForked(msg.sessionId);
        if (!("sessionId" in msg) || msg.sessionId !== sessionId) return;
        const t = transcript.current;
        switch (msg.type) {
          case "snapshot":
            setStatus(msg.status);
            setPermissions(msg.permissions);
            for (const m of msg.messages) t.add(m, true);
            rerender();
            break;
          case "sdk": {
            const m = msg.message as { type?: string; event?: { type?: string; delta?: { type?: string; text?: string } } };
            if (m.type === "stream_event") {
              const ev = m.event;
              if (ev?.type === "content_block_delta" && ev.delta?.type === "text_delta") setDraft((d) => d + (ev.delta?.text ?? ""));
              else if (ev?.type === "message_start") setDraft("");
              return;
            }
            if (m.type === "assistant" || m.type === "result") setDraft("");
            if (t.add(msg.message, true)) rerender();
            break;
          }
          case "status":
            setStatus(msg.status);
            if (msg.status === "idle") setDraft("");
            break;
          case "permission_request":
            setPermissions((p) => [...p.filter((x) => x.requestId !== msg.request.requestId), msg.request]);
            break;
          case "permission_resolved":
            setPermissions((p) => p.filter((x) => x.requestId !== msg.requestId));
            break;
          case "error":
            setError(msg.message);
            break;
        }
      }),
    [socket, sessionId, onForked],
  );

  // Keep the view pinned to the bottom unless the reader scrolled up.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });

  const busy = status !== "idle";
  const send = () => {
    if (!text.trim() || busy) return;
    setError("");
    stick.current = true;
    socket.send({ type: "send", sessionId, text, fork: fork && !summary?.live ? true : undefined });
    setText("");
  };

  const cwd = summary?.cwd ?? null;
  const t = transcript.current;
  const changedFiles = new Set(t.edits().map((e) => String(e.input.file_path ?? e.input.notebook_path ?? ""))).size;
  const statusLabel = status === "waiting" ? "Needs you" : status === "running" ? "Working" : summary?.live ? "Open here" : "";

  return (
    <>
      <section className="convo">
        <header className="convo-head">
          <MenuButton onClick={onMenu} />
          <div className="titles">
            <h1 className="convo-title">{summary?.title ?? "Session"}</h1>
            <div className="convo-path" title={cwd ?? undefined}>
              {cwd}
              {summary?.gitBranch && summary.gitBranch !== "HEAD" ? ` · ${summary.gitBranch}` : ""}
            </div>
          </div>
          {statusLabel && (
            <span className={`status-chip ${status}`}>
              {status !== "idle" && <span className="pulse-dot" />}
              {statusLabel}
            </span>
          )}
          <button className="btn small" aria-pressed={panel === "diff"} onClick={() => onPanel(panel === "diff" ? null : "diff")}>
            Changes{changedFiles ? ` · ${changedFiles}` : ""}
          </button>
        </header>

        <div
          className="scroll"
          ref={scroller}
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          }}
        >
          <div className="column">
            {loading && <p className="history-note">Loading history…</p>}
            {olderCount > 0 && <p className="history-note">{olderCount} earlier messages not shown</p>}
            <ItemList items={t.items} cwd={cwd} latestTodoId={t.latestTodoId} />
            {draft && (
              <div className="msg assistant streaming">
                <Markdown text={draft} />
              </div>
            )}
            {busy && !draft && !permissions.length && (
              <div className="working">
                <span className="orb live" aria-hidden="true" />
                Claude is working
              </div>
            )}
            {permissions.map((p) => (
              <div className="permission" key={p.requestId} role="alert">
                <div className="permission-title">{p.title ?? `Claude wants to use ${p.toolName}`}</div>
                <pre>{toolSummary(p.toolName, p.input, cwd) || JSON.stringify(p.input, null, 2)}</pre>
                {p.reason && <p className="muted small" style={{ margin: 0 }}>{p.reason}</p>}
                <div className="actions">
                  <button className="btn primary" onClick={() => socket.send({ type: "permission", sessionId, requestId: p.requestId, allow: true })}>
                    Allow
                  </button>
                  <button className="btn" onClick={() => socket.send({ type: "permission", sessionId, requestId: p.requestId, allow: false })}>
                    Deny
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>

        {error && <p className="banner error">{error}</p>}

        {summary?.maybeOpenElsewhere && !summary.live && (
          <label className="banner warn">
            <input type="checkbox" checked={fork} onChange={(e) => setFork(e.target.checked)} />
            <span>
              This session changed in the last few minutes, so it may still be open in a terminal. Continue in a copy (a fork) so
              the two don't overwrite each other.
            </span>
          </label>
        )}

        <div className="composer-wrap">
          <form
            className="composer"
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
          >
            <label>
              <span className="sr-only">Message</span>
              <textarea
                rows={2}
                value={text}
                placeholder={summary?.live ? "Reply to Claude" : "Message Claude to pick this session up here"}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    send();
                  }
                }}
              />
            </label>
            <div className="composer-bar">
              <span className="chip">Asks before acting</span>
              <span className="grow" />
              {busy ? (
                <button type="button" className="btn danger small" onClick={() => socket.send({ type: "interrupt", sessionId })}>
                  Stop
                </button>
              ) : (
                <button className="btn primary small" disabled={!text.trim()}>
                  Send
                </button>
              )}
            </div>
          </form>
        </div>
      </section>
      {panel && <SidePanel transcript={t} version={version} cwd={cwd} panel={panel} onPanel={onPanel} />}
    </>
  );
}
