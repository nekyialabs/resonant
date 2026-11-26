import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, Socket, type ServerMessage, type SessionSummary } from "./api";
import { SessionView } from "./SessionView";
import { MenuButton } from "./components/MenuButton";

export function App() {
  const [auth, setAuth] = useState<"checking" | "in" | "out">("checking");
  useEffect(() => {
    api.me().then((r) => setAuth(r.authenticated ? "in" : "out")).catch(() => setAuth("out"));
  }, []);
  if (auth === "checking") return <div className="splash"><span className="orb big live" /></div>;
  if (auth === "out") return <Login onDone={() => setAuth("in")} />;
  return <Shell onLogout={() => setAuth("out")} />;
}

function Login({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="login"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        try {
          await api.login(password);
          onDone();
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <h1>
        <span className="orb big" aria-hidden="true" />
        Clod
      </h1>
      <label>
        <span className="sr-only">Password</span>
        <input className="field" type="password" autoFocus placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      <button className="btn primary" disabled={busy || !password}>Sign in</button>
      {error && <p className="error">{error}</p>}
    </form>
  );
}

function folderName(cwd: string | null) {
  if (!cwd) return "Unknown folder";
  const parts = cwd.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || cwd;
}

export function ago(ms: number) {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d ago`;
  return new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

function readPref(key: string, fallback: string) {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}
function writePref(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // private window: keep it for this visit only
  }
}

function Shell({ onLogout }: { onLogout: () => void }) {
  const socket = useMemo(() => new Socket(), []);
  const [connected, setConnected] = useState(false);
  const [host, setHost] = useState("");
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [listError, setListError] = useState("");
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<string | null>(() => location.hash.slice(1) || null);
  const [newOpen, setNewOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // The side panel starts closed on narrow screens, where it would cover the conversation.
  const [panel, setPanel] = useState<string | null>(() => (window.matchMedia("(max-width: 1100px)").matches ? null : readPref("clod.panel", "diff") || null));
  const refreshTimer = useRef<number | null>(null);

  const refresh = useCallback(() => {
    api
      .sessions()
      .then((r) => {
        setSessions(r.sessions);
        setListError("");
      })
      .catch((err) => {
        if (/signed in/i.test(err.message)) onLogout();
        else setListError(err.message);
      });
  }, [onLogout]);

  useEffect(() => {
    socket.onConnectionChange = setConnected;
    socket.connect();
    refresh();
    api.info().then((i) => setHost(i.hostname)).catch(() => {});
    const off = socket.on((msg: ServerMessage) => {
      if (msg.type === "sessions_changed") {
        if (refreshTimer.current) clearTimeout(refreshTimer.current);
        refreshTimer.current = window.setTimeout(refresh, 300);
      }
    });
    const interval = setInterval(refresh, 30_000);
    return () => {
      off();
      clearInterval(interval);
      socket.close();
    };
  }, [socket, refresh]);

  useEffect(() => {
    if (selected) history.replaceState(null, "", `#${selected}`);
  }, [selected]);

  const choosePanel = (p: string | null) => {
    setPanel(p);
    writePref("clod.panel", p ?? "");
  };

  const groups = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const map = new Map<string, SessionSummary[]>();
    for (const s of sessions) {
      if (q && !`${s.title} ${s.cwd ?? ""}`.toLowerCase().includes(q)) continue;
      const key = s.cwd ?? "";
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(s);
    }
    return [...map.entries()];
  }, [sessions, filter]);

  const current = sessions.find((s) => s.sessionId === selected) ?? null;
  const knownFolders = useMemo(() => [...new Set(sessions.map((s) => s.cwd).filter(Boolean) as string[])], [sessions]);
  const anyLive = sessions.some((s) => s.status === "running");
  const showPanel = Boolean(panel && selected && !newOpen);

  return (
    <div className={`shell ${showPanel ? "with-panel" : ""} ${menuOpen ? "menu-open" : ""}`}>
      <aside className="sidebar">
        <div className="brand">
          <span className={`orb ${anyLive ? "live" : ""}`} aria-hidden="true" />
          <span className="brand-name">Clod</span>
          <span className="brand-host" title={connected ? "Connected" : "Reconnecting"}>
            <span className={`conn ${connected ? "on" : ""}`} />
            {host}
          </span>
        </div>
        <button
          className="btn soft"
          onClick={() => {
            setNewOpen(true);
            setMenuOpen(false);
          }}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
          New session
        </button>
        <label>
          <span className="sr-only">Search sessions</span>
          <input className="field" placeholder="Search sessions" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </label>
        {listError && <p className="error small">{listError}</p>}
        <nav className="sessions" aria-label="Sessions">
          {groups.map(([cwd, list]) => (
            <section key={cwd}>
              <div className="group-label" title={cwd}>
                {folderName(cwd || null)}
              </div>
              {list.map((s) => (
                <button
                  key={s.sessionId}
                  className={`session-link ${s.sessionId === selected && !newOpen ? "active" : ""}`}
                  aria-current={s.sessionId === selected ? "page" : undefined}
                  onClick={() => {
                    setSelected(s.sessionId);
                    setNewOpen(false);
                    setMenuOpen(false);
                  }}
                >
                  <span className="session-title">{s.title}</span>
                  <SessionMeta s={s} />
                </button>
              ))}
            </section>
          ))}
          {!groups.length && !listError && <p className="muted small" style={{ padding: "0 10px" }}>No Claude Code sessions found yet.</p>}
        </nav>
        <div className="sidebar-foot">
          <button className="btn small" onClick={() => api.logout().then(onLogout)}>Sign out</button>
        </div>
      </aside>

      {newOpen ? (
        <NewSession
          folders={knownFolders}
          socket={socket}
          onMenu={() => setMenuOpen(!menuOpen)}
          onStarted={(id) => {
            setNewOpen(false);
            setSelected(id);
            refresh();
          }}
          onCancel={() => setNewOpen(false)}
        />
      ) : selected ? (
        <SessionView
          key={selected}
          sessionId={selected}
          summary={current}
          socket={socket}
          connected={connected}
          panel={panel}
          onPanel={choosePanel}
          onMenu={() => setMenuOpen(!menuOpen)}
          onForked={(id) => setSelected(id)}
        />
      ) : (
        <section className="convo">
          <MenuButton onClick={() => setMenuOpen(!menuOpen)} floating />
          <div className="empty">
            <div>
              <span className="orb big" aria-hidden="true" style={{ display: "inline-block" }} />
              <h2>Pick up where you left off</h2>
              <p>Choose a session on the left, or start a new one.</p>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}

function SessionMeta({ s }: { s: SessionSummary }) {
  if (s.status === "running")
    return (
      <span className="session-meta running">
        <span className="pulse-dot" />
        Working
      </span>
    );
  if (s.status === "waiting")
    return (
      <span className="session-meta waiting">
        <span className="pulse-dot" />
        Needs you
      </span>
    );
  if (s.live) return <span className="session-meta">Open here · {ago(s.lastModified)}</span>;
  if (s.maybeOpenElsewhere) return <span className="session-meta">Maybe open in a terminal · {ago(s.lastModified)}</span>;
  return <span className="session-meta">{ago(s.lastModified)}{s.gitBranch && s.gitBranch !== "HEAD" ? ` · ${s.gitBranch}` : ""}</span>;
}

function NewSession(props: { folders: string[]; socket: Socket; onStarted: (id: string) => void; onCancel: () => void; onMenu: () => void }) {
  const [cwd, setCwd] = useState(props.folders[0] ?? "");
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const ref = useRef(`new-${Math.random().toString(36).slice(2)}`);
  const { socket, onStarted } = props;

  useEffect(
    () =>
      socket.on((msg) => {
        if (msg.type === "session_started" && msg.clientRef === ref.current) onStarted(msg.sessionId);
        if (msg.type === "error" && msg.clientRef === ref.current) {
          setError(msg.message);
          setBusy(false);
        }
      }),
    [socket, onStarted],
  );

  return (
    <section className="convo">
      <MenuButton onClick={props.onMenu} floating />
      <div className="scroll">
        <form
          className="new-session"
          onSubmit={(e) => {
            e.preventDefault();
            setBusy(true);
            setError("");
            socket.send({ type: "start", clientRef: ref.current, cwd: cwd.trim(), text });
          }}
        >
          <h2>New session</h2>
          <label>
            Folder on this computer
            <input className="field" list="folders" value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="C:\path\to\project" />
            <datalist id="folders">
              {props.folders.map((f) => (
                <option key={f} value={f} />
              ))}
            </datalist>
          </label>
          <label>
            First message
            <textarea className="field" rows={6} value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          <div className="row">
            <button className="btn primary" disabled={busy || !cwd.trim() || !text.trim()}>{busy ? "Starting…" : "Start"}</button>
            <button type="button" className="btn" onClick={props.onCancel}>Cancel</button>
          </div>
          {error && <p className="error">{error}</p>}
        </form>
      </div>
    </section>
  );
}
