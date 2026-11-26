import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, Socket, type SearchResult, type ServerMessage, type SessionSummary } from "./api";
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ArrowRight,
  Bell,
  BellOff,
  CalendarClock,
  ChartColumn,
  ChevronRight,
  Download,
  FileDiff,
  FolderPlus,
  GitBranch,
  Keyboard,
  LogOut,
  Monitor,
  Moon,
  PanelLeft,
  PanelRight,
  Search,
  SquarePen,
  Sun,
} from "lucide-react";
import { onThemeChange, readTheme, setTheme, type ThemePref } from "./theme";
import { SessionView, folderName } from "./SessionView";
import { MenuButton } from "./components/MenuButton";
import { UsageView } from "./components/Usage";
import { RoutinesView } from "./components/Routines";
import { usePresence } from "./presence";
import { STATE_LABEL, StatusLabel, stateOf, type State } from "./components/Status";
import { CommandPalette, ShortcutsDialog, type PaletteAction } from "./components/CommandPalette";
import { DeviceButton } from "./components/DeviceCard";
import { SHORTCUTS, comboKeys, focusNextRegion, useShortcuts } from "./shortcuts";
import { disablePush, enablePush, onOpenSession, promptInstall, testPush, useInstallState, usePushState } from "./pwa";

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
  // "Connecting…" on first load, "Reconnecting…" only once a connection has dropped.
  const [everConnected, setEverConnected] = useState(false);
  const [host, setHost] = useState("");
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [listError, setListError] = useState("");
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<string | null>(() => (location.hash === "#new" ? null : location.hash.slice(1) || null));
  const [newOpen, setNewOpen] = useState(() => location.hash === "#new");
  const [menuOpen, setMenuOpen] = useState(false);
  const [settledOpen, setSettledOpen] = useState(false);
  const [newFolder, setNewFolder] = useState<string | null>(null);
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
    socket.onConnectionChange = (c) => {
      setConnected(c);
      if (c) setEverConnected(true);
    };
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

  const [usageOpen, setUsageOpen] = useState(false);
  const [routinesOpen, setRoutinesOpen] = useState(false);
  usePresence(socket);
  // A message to scroll to after opening a session from a search hit.
  const [focus, setFocus] = useState<{ uuid: string; at: number } | null>(null);

  const open = (id: string, uuid?: string | null) => {
    setSelected(id);
    setFocus(uuid ? { uuid, at: Date.now() } : null);
    setNewOpen(false);
    setUsageOpen(false);
    setRoutinesOpen(false);
    setMenuOpen(false);
  };
  const openUsage = () => {
    setUsageOpen(true);
    setRoutinesOpen(false);
    setNewOpen(false);
    setMenuOpen(false);
  };
  const openRoutines = () => {
    setRoutinesOpen(true);
    setUsageOpen(false);
    setNewOpen(false);
    setMenuOpen(false);
  };

  const choosePanel = (p: string | null) => {
    setPanel(p);
    writePref("clod.panel", p ?? "");
  };

  const startNew = (folder: string | null) => {
    setNewFolder(folder);
    setNewOpen(true);
    setUsageOpen(false);
    setRoutinesOpen(false);
    setMenuOpen(false);
  };

  // Ctrl B hides the sidebar on wide screens; on a phone the same key and the menu button
  // slide it in and out.
  const [sidebarHidden, setSidebarHidden] = useState(() => readPref("clod.sidebar", "") === "hidden");
  const narrow = () => window.matchMedia("(max-width: 760px)").matches;
  const toggleSidebar = () => {
    if (narrow()) return setMenuOpen((m) => !m);
    setSidebarHidden((h) => {
      writePref("clod.sidebar", h ? "" : "hidden");
      return !h;
    });
  };
  const toggleMenu = () => (!narrow() && sidebarHidden ? toggleSidebar() : setMenuOpen(!menuOpen));

  // Back and forward between the sessions opened here (Ctrl [ and Ctrl ]).
  const trail = useRef<{ back: string[]; forward: string[]; moving: boolean; last: string | null }>({ back: [], forward: [], moving: false, last: selected });
  useEffect(() => {
    const t = trail.current;
    if (!selected || selected === t.last) return;
    if (!t.moving && t.last) {
      t.back = [...t.back.filter((id) => id !== t.last), t.last].slice(-50);
      t.forward = [];
    }
    t.moving = false;
    t.last = selected;
  }, [selected]);
  const step = (dir: "back" | "forward") => {
    const t = trail.current;
    const from = dir === "back" ? t.back : t.forward;
    const to = dir === "back" ? t.forward : t.back;
    const id = from.pop();
    if (!id) return;
    if (t.last) to.push(t.last);
    t.moving = true;
    open(id);
  };

  // A tapped notification, while Clod is already open, shows its session.
  useEffect(() => onOpenSession((id) => open(id)));

  const lists = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const shown = sessions
      .filter((s) => !q || `${s.title} ${s.cwd ?? ""} ${s.gitBranch ?? ""}`.toLowerCase().includes(q))
      .sort((a, b) => b.lastModified - a.lastModified);
    const busy = (s: SessionSummary) => s.status === "running" || s.status === "waiting";
    const open = shown.filter((s) => busy(s) || !s.archived);
    const byFolder = new Map<string, SessionSummary[]>();
    for (const s of open) {
      const key = s.cwd ?? "";
      if (!byFolder.has(key)) byFolder.set(key, []);
      byFolder.get(key)!.push(s);
    }
    return {
      folders: [...byFolder.entries()].map(([cwd, list]) => ({ cwd, list })),
      settled: shown.filter((s) => !busy(s) && s.archived),
    };
  }, [sessions, filter]);
  const [closedFolders, setClosedFolders] = useState<Set<string>>(() => new Set(readPref("clod.closedFolders", "").split("\n").filter(Boolean)));
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set());
  const toggleFolder = (cwd: string) => {
    const next = new Set(closedFolders);
    if (next.has(cwd)) next.delete(cwd);
    else next.add(cwd);
    setClosedFolders(next);
    writePref("clod.closedFolders", [...next].join("\n"));
  };

  // Full-text search through every message, once the query is long enough to be useful.
  const [found, setFound] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    const q = filter.trim();
    if (q.length < 3) {
      setFound([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    let cancelled = false;
    const timer = setTimeout(() => {
      api
        .search(q, 20)
        .then((r) => !cancelled && setFound(r.results))
        .catch(() => !cancelled && setFound([]))
        .finally(() => !cancelled && setSearching(false));
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [filter]);
  const byId = useMemo(() => new Map(sessions.map((s) => [s.sessionId, s])), [sessions]);

  const settle = (s: SessionSummary) =>
    api
      .setArchived(s.sessionId, !s.archived)
      .then(refresh)
      .catch((err) => setListError(err.message));

  const current = sessions.find((s) => s.sessionId === selected) ?? null;
  const knownFolders = useMemo(() => [...new Set(sessions.map((s) => s.cwd).filter(Boolean) as string[])], [sessions]);
  const anyLive = sessions.some((s) => s.status === "running");

  // Command palette, shortcuts list, and the keys that open them.
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const push = usePushState();
  const install = useInstallState();
  const focusComposer = () =>
    window.setTimeout(() => {
      if (!window.matchMedia("(pointer: coarse)").matches) document.querySelector<HTMLTextAreaElement>(".composer textarea, .new-session textarea")?.focus();
    }, 60);
  const cycleTheme = () => {
    const order: ThemePref[] = ["system", "light", "dark"];
    setTheme(order[(order.indexOf(readTheme()) + 1) % order.length]);
  };
  useShortcuts({
    palette: () => {
      setHelpOpen(false);
      setPaletteOpen((o) => !o);
    },
    newSession: () => {
      startNew(current?.cwd ?? null);
      focusComposer();
    },
    toggleSidebar,
    togglePanel: () => selected && !newOpen && !usageOpen && !routinesOpen && choosePanel(panel ? null : "diff"),
    back: () => step("back"),
    forward: () => step("forward"),
    cycleTheme,
    help: () => {
      setPaletteOpen(false);
      setHelpOpen((o) => !o);
    },
    nextRegion: () => focusNextRegion(),
  });
  const closePalette = useCallback(() => setPaletteOpen(false), []);
  const closeHelp = useCallback(() => setHelpOpen(false), []);
  const keys = (id: keyof typeof SHORTCUTS) => comboKeys(SHORTCUTS[id].combo);
  const inSession = Boolean(selected && !newOpen && !usageOpen && !routinesOpen);
  const paletteActions: PaletteAction[] = [
    { id: "new", label: "New session", Icon: SquarePen, keys: keys("newSession"), run: () => (startNew(null), focusComposer()) },
    ...(current?.cwd
      ? [{ id: "new-here", label: `New session in ${folderName(current.cwd)}`, Icon: FolderPlus, run: () => (startNew(current.cwd), focusComposer()) }]
      : []),
    ...(inSession
      ? [
          { id: "panel", label: panel ? "Close the side panel" : "Open the side panel", Icon: PanelRight, keys: keys("togglePanel"), run: () => choosePanel(panel ? null : "diff") },
          { id: "diff", label: "Show changes", keywords: "diff edits files", Icon: FileDiff, run: () => choosePanel("diff") },
        ]
      : []),
    ...(current && current.status !== "running" && current.status !== "waiting"
      ? [
          {
            id: "settle",
            label: current.archived ? "Restore this session" : "Settle this session",
            keywords: "archive",
            Icon: current.archived ? ArchiveRestore : Archive,
            run: () => settle(current),
          },
        ]
      : []),
    {
      id: "search",
      label: "Search in messages",
      keywords: "find",
      Icon: Search,
      run: () => {
        if (sidebarHidden && !narrow()) toggleSidebar();
        setMenuOpen(true);
        window.setTimeout(() => document.querySelector<HTMLInputElement>(".sb-search input")?.focus(), 60);
      },
    },
    { id: "usage", label: "Usage across sessions", keywords: "tokens cost", Icon: ChartColumn, run: openUsage },
    { id: "routines", label: "Routines, timers and watchers", keywords: "schedule cron reminder timer watcher orchestrator", Icon: CalendarClock, run: openRoutines },
    { id: "sidebar", label: "Show or hide the sidebar", Icon: PanelLeft, keys: keys("toggleSidebar"), run: toggleSidebar },
    { id: "back", label: "Back to the previous session", Icon: ArrowLeft, keys: keys("back"), run: () => step("back") },
    { id: "forward", label: "Forward again", Icon: ArrowRight, keys: keys("forward"), run: () => step("forward") },
    { id: "theme-system", label: "Theme: System", keywords: "appearance auto", Icon: Monitor, run: () => setTheme("system") },
    { id: "theme-light", label: "Theme: Light", keywords: "appearance", Icon: Sun, run: () => setTheme("light") },
    { id: "theme-dark", label: "Theme: Dark", keywords: "appearance", Icon: Moon, run: () => setTheme("dark") },
    ...(push === "off" ? [{ id: "push-on", label: "Turn on notifications", keywords: "alerts push", Icon: Bell, run: () => void enablePush().catch(() => {}) }] : []),
    ...(push === "on"
      ? [
          { id: "push-test", label: "Send a test notification", keywords: "alerts push", Icon: Bell, run: () => void testPush().catch(() => {}) },
          { id: "push-off", label: "Turn off notifications", keywords: "alerts push", Icon: BellOff, run: () => void disablePush().catch(() => {}) },
        ]
      : []),
    ...(install === "ready" ? [{ id: "install", label: "Install Clod as an app", keywords: "pwa home screen", Icon: Download, run: () => void promptInstall() }] : []),
    { id: "keys", label: "Keyboard shortcuts", Icon: Keyboard, keys: keys("help"), run: () => setHelpOpen(true) },
    { id: "logout", label: "Sign out", Icon: LogOut, run: () => api.logout().then(onLogout) },
  ];

  // The tab title follows the most urgent session, so a background tab still says when Claude needs you.
  useEffect(() => {
    const states = sessions.map((s) => stateOf(s.status, false)).filter(Boolean) as State[];
    const top = (["approval", "working"] as State[]).find((st) => states.includes(st));
    const n = top ? states.filter((st) => st === top).length : 0;
    document.title = top ? `${n > 1 ? `${n} · ` : ""}${STATE_LABEL[top]} · Clod` : "Clod";
  }, [sessions]);
  const showPanel = Boolean(panel && selected && !newOpen && !usageOpen && !routinesOpen);

  return (
    <div className={`shell ${showPanel ? "with-panel" : ""} ${menuOpen ? "menu-open" : ""} ${sidebarHidden ? "sb-hidden" : ""}`}>
      <aside className="sidebar">
        <div className="brand">
          <span className={`orb ${anyLive ? "live" : ""}`} aria-hidden="true" />
          <span className="brand-name">Clod</span>
          <button
            className="btn icon sm muted brand-new"
            aria-label="New session"
            title="New session"
            onClick={() => startNew(null)}
          >
            <SquarePen size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
        <label className="sb-search">
          <Search size={14} strokeWidth={1.75} aria-hidden="true" />
          <span className="sr-only">Search sessions</span>
          <input placeholder="Search" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <button type="button" className="sb-kbd" title="Command palette" aria-label="Open the command palette" onClick={() => setPaletteOpen(true)}>
            {keys("palette").map((k) => (
              <span className="kbd" key={k}>
                {k}
              </span>
            ))}
          </button>
        </label>
        {listError && <p className="error small sb-error">{listError}</p>}
        <nav className="sessions" aria-label="Sessions">
          {lists.folders.map(({ cwd, list }) => {
            const closed = closedFolders.has(cwd) && !filter;
            const limit = expandedFolders.has(cwd) || filter ? list.length : 5;
            const isActive = (s: SessionSummary) => s.sessionId === selected && !newOpen && !usageOpen && !routinesOpen;
            // A closed or shortened folder still shows the open session and anything that needs you.
            const pinned = (s: SessionSummary) => isActive(s) || s.status === "waiting";
            const visible = closed ? list.filter(pinned) : list.filter((s, i) => i < limit || pinned(s));
            const extra = closed ? 0 : list.length - visible.length;
            const hiddenWorking = closed ? list.filter((s) => s.status === "running" && !pinned(s)).length : 0;
            return (
              <section className="folder" key={cwd || "none"}>
                <div className="folder-head">
                  <button className="folder-toggle" aria-expanded={!closed} title={cwd || undefined} onClick={() => toggleFolder(cwd)}>
                    <ChevronRight className="folder-chev" size={14} strokeWidth={1.75} aria-hidden="true" />
                    <span className="mono-badge" aria-hidden="true">
                      {monogram(cwd || null)}
                    </span>
                    <span className="folder-name">{folderName(cwd || null)}</span>
                    {hiddenWorking > 0 && (
                      <span className="status s-working pulse folder-busy" title={`${hiddenWorking} working`}>
                        <span className="dot" aria-hidden="true" />
                        <span className="sr-only">{hiddenWorking} working</span>
                      </span>
                    )}
                    <span className="folder-count">{list.length}</span>
                  </button>
                  {cwd && (
                    <button
                      className="folder-new"
                      aria-label={`New session in ${folderName(cwd)}`}
                      title={`New session in ${folderName(cwd)}`}
                      onClick={() => startNew(cwd)}
                    >
                      <SquarePen size={14} strokeWidth={1.75} aria-hidden="true" />
                    </button>
                  )}
                </div>
                {visible.map((s) => (
                  <SessionRow key={s.sessionId} s={s} active={isActive(s)} onOpen={open} onSettle={settle} inFolder />
                ))}
                {extra > 0 && (
                  <button className="folder-more" onClick={() => setExpandedFolders(new Set(expandedFolders).add(cwd))}>
                    Show {extra} more
                  </button>
                )}
                {!closed && !filter && expandedFolders.has(cwd) && list.length > 5 && (
                  <button
                    className="folder-more"
                    onClick={() => {
                      const next = new Set(expandedFolders);
                      next.delete(cwd);
                      setExpandedFolders(next);
                    }}
                  >
                    Show less
                  </button>
                )}
              </section>
            );
          })}
          {lists.settled.length > 0 && (
            <button className="sb-group fold" aria-expanded={settledOpen || Boolean(filter)} onClick={() => setSettledOpen(!settledOpen)}>
              <span>Settled</span>
              <span>
                {lists.settled.length}
                <ChevronRight size={14} strokeWidth={1.75} aria-hidden="true" />
              </span>
            </button>
          )}
          {(settledOpen || filter) &&
            lists.settled.map((s) => (
              <SessionRow key={s.sessionId} s={s} active={s.sessionId === selected && !newOpen && !usageOpen && !routinesOpen} onOpen={open} onSettle={settle} />
            ))}
          {filter.trim().length >= 3 && (found.length > 0 || searching) && (
            <div className="sb-group">
              <span>In messages</span>
              <span>{searching ? "Searching…" : found.length}</span>
            </div>
          )}
          {found.map((r) => {
            const s = byId.get(r.sessionId);
            const hit = r.hits[0];
            return (
              <div className="row-wrap" key={`found-${r.sessionId}`}>
                <button
                  className={`row ${r.sessionId === selected && !newOpen && !usageOpen && !routinesOpen ? "active" : ""}`}
                  title={hit?.uuid ? "Open at this message" : undefined}
                  onClick={() => open(r.sessionId, hit?.uuid)}
                >
                  <span className="l1">
                    <span className="mono-badge" aria-hidden="true">
                      {monogram(r.cwd)}
                    </span>
                    <span className="folder">{folderName(r.cwd)}</span>
                    <span className="right">
                      <span className="time">
                        {r.matchCount} {r.matchCount === 1 ? "match" : "matches"}
                      </span>
                    </span>
                  </span>
                  <span className="title">{s?.title ?? "Untitled session"}</span>
                  {hit && (
                    <span className="snippet">
                      <span className="who">{hit.role === "user" ? "You" : "Claude"}:</span> {hit.snippet}
                    </span>
                  )}
                </button>
              </div>
            );
          })}
          {!sessions.length && !listError && <p className="muted small sb-empty">No Claude Code sessions found yet.</p>}
          {sessions.length > 0 && filter && !searching && !found.length && !lists.folders.length && !lists.settled.length && (
            <p className="muted small sb-empty">Nothing matches “{filter}”.</p>
          )}
        </nav>
        <div className="sb-foot">
          <span className="host" role="status" title={connected ? `Connected to ${host}` : everConnected ? "Lost the connection. Trying again…" : "Connecting to the server…"}>
            <span className={`conn ${connected ? "on" : ""}`} aria-hidden="true" />
            {connected ? host || "Connected" : <span className="conn-off">{everConnected ? "Reconnecting…" : "Connecting…"}</span>}
          </span>
          <button
            className="btn icon sm muted"
            aria-label="Usage"
            aria-pressed={usageOpen}
            title="Usage across sessions"
            onClick={() => (usageOpen ? setUsageOpen(false) : openUsage())}
          >
            <ChartColumn size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <button
            className="btn icon sm muted"
            aria-label="Routines"
            aria-pressed={routinesOpen}
            title="Routines, timers and watchers"
            onClick={() => (routinesOpen ? setRoutinesOpen(false) : openRoutines())}
          >
            <CalendarClock size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <DeviceButton />
          <ThemeSwitch />
          <button className="btn icon sm muted" aria-label="Sign out" title="Sign out" onClick={() => api.logout().then(onLogout)}>
            <LogOut size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      </aside>

      {newOpen ? (
        <NewSession
          key={newFolder ?? "any"}
          folders={knownFolders}
          initialFolder={newFolder}
          socket={socket}
          onMenu={toggleMenu}
          onStarted={(id) => {
            setNewOpen(false);
            setSelected(id);
            refresh();
          }}
          onCancel={() => setNewOpen(false)}
        />
      ) : routinesOpen ? (
        <RoutinesView socket={socket} sessions={sessions} folders={knownFolders} onOpen={(id) => open(id)} onMenu={toggleMenu} />
      ) : usageOpen ? (
        <UsageView sessions={sessions} onOpen={(id) => open(id)} onMenu={toggleMenu} />
      ) : selected ? (
        <SessionView
          key={selected}
          sessionId={selected}
          summary={current}
          socket={socket}
          connected={connected}
          panel={panel}
          onPanel={choosePanel}
          onMenu={toggleMenu}
          onForked={(id) => {
            setSelected(id);
            setFocus(null);
          }}
          focus={focus}
          onOpenUsage={openUsage}
        />
      ) : (
        <section className="convo">
          <MenuButton onClick={toggleMenu} floating />
          <div className="empty">
            <div>
              <span className="orb big" aria-hidden="true" style={{ display: "inline-block" }} />
              <h2>Pick up where you left off</h2>
              <p>Choose a session on the left, or start a new one.</p>
            </div>
          </div>
        </section>
      )}
      {paletteOpen && (
        <CommandPalette
          sessions={sessions}
          currentId={inSession ? selected : null}
          actions={paletteActions}
          onOpenSession={(id) => {
            open(id);
            focusComposer();
          }}
          onNewInFolder={(cwd) => {
            startNew(cwd);
            focusComposer();
          }}
          onClose={closePalette}
          folderName={folderName}
          monogram={monogram}
          ago={ago}
        />
      )}
      {helpOpen && <ShortcutsDialog onClose={closeHelp} />}
    </div>
  );
}

/** Two letters for a folder: "rose-notes" becomes "RN", "clod" becomes "CL". */
function monogram(cwd: string | null) {
  const name = folderName(cwd).replace(/[^\p{L}\p{N}\s._-]/gu, "");
  const words = name.split(/[\s._-]+/).filter(Boolean);
  const letters = words.length > 1 ? words[0][0] + words[1][0] : name.slice(0, 2);
  return letters.toUpperCase() || "?";
}

function SessionRow({
  s,
  active,
  onOpen,
  onSettle,
  inFolder,
}: {
  s: SessionSummary;
  active: boolean;
  onOpen: (id: string) => void;
  onSettle: (s: SessionSummary) => void;
  inFolder?: boolean;
}) {
  const state: State | null = stateOf(s.status, s.live);
  const branch = s.gitBranch && s.gitBranch !== "HEAD" ? s.gitBranch : null;
  const SettleIcon = s.archived ? ArchiveRestore : Archive;
  if (inFolder) {
    return (
      <div className={`row-wrap in-folder ${s.status === "running" && !active ? "recede" : ""}`}>
        <button className={`row ${active ? "active" : ""}`} aria-current={active ? "page" : undefined} onClick={() => onOpen(s.sessionId)}>
          <span className="title">{s.title}</span>
          <span className="l3">
            {state ? <StatusLabel state={state} /> : <span className="time">{ago(s.lastModified)}</span>}
            {branch && (
              <span className="branch">
                <GitBranch size={11} strokeWidth={1.75} aria-hidden="true" />
                {branch}
              </span>
            )}
          </span>
        </button>
        {!state && (
          <button className="row-act" title="Settle: move to the Settled list" onClick={() => onSettle(s)}>
            <SettleIcon size={13} strokeWidth={1.75} aria-hidden="true" />
            Settle
          </button>
        )}
      </div>
    );
  }
  return (
    <div className={`row-wrap ${s.status === "running" && !active ? "recede" : ""}`}>
      <button className={`row ${active ? "active" : ""}`} aria-current={active ? "page" : undefined} onClick={() => onOpen(s.sessionId)}>
        <span className="l1">
          <span className="mono-badge" aria-hidden="true">
            {monogram(s.cwd)}
          </span>
          <span className="folder" title={s.cwd ?? undefined}>
            {folderName(s.cwd)}
          </span>
          <span className="right">{state ? <StatusLabel state={state} /> : <span className="time">{ago(s.lastModified)}</span>}</span>
        </span>
        <span className="title">{s.title}</span>
        {(branch || s.maybeOpenElsewhere) && (
          <span className="l3">
            {branch && (
              <span className="branch">
                <GitBranch size={11} strokeWidth={1.75} aria-hidden="true" />
                {branch}
              </span>
            )}
            {s.maybeOpenElsewhere && !s.live && <span className="elsewhere">maybe open in a terminal</span>}
          </span>
        )}
      </button>
      {!state && (
        <button className="row-act" title={s.archived ? "Bring back" : "Settle: move to the Settled list"} onClick={() => onSettle(s)}>
          <SettleIcon size={13} strokeWidth={1.75} aria-hidden="true" />
          {s.archived ? "Restore" : "Settle"}
        </button>
      )}
    </div>
  );
}

const THEMES: { id: ThemePref; label: string; Icon: typeof Sun }[] = [
  { id: "system", label: "System", Icon: Monitor },
  { id: "light", label: "Light", Icon: Sun },
  { id: "dark", label: "Dark", Icon: Moon },
];

function ThemeSwitch() {
  const [pref, setPref] = useState<ThemePref>(readTheme);
  useEffect(() => onThemeChange(setPref), []);
  return (
    <div className="theme-switch" role="radiogroup" aria-label="Theme">
      {THEMES.map(({ id, label, Icon }) => (
        <label key={id} title={`Theme: ${label}`}>
          <input
            type="radio"
            name="clod-theme"
            value={id}
            checked={pref === id}
            aria-label={label}
            onChange={() => {
              setPref(id);
              setTheme(id);
            }}
          />
          <span>
            <Icon size={14} strokeWidth={1.75} aria-hidden="true" />
          </span>
        </label>
      ))}
    </div>
  );
}

function NewSession(props: { folders: string[]; initialFolder: string | null; socket: Socket; onStarted: (id: string) => void; onCancel: () => void; onMenu: () => void }) {
  const [cwd, setCwd] = useState(props.initialFolder ?? props.folders[0] ?? "");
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
          <div className="actions">
            <button className="btn primary" disabled={busy || !cwd.trim() || !text.trim()}>{busy ? "Starting…" : "Start"}</button>
            <button type="button" className="btn" onClick={props.onCancel}>Cancel</button>
          </div>
          {error && <p className="error">{error}</p>}
        </form>
      </div>
    </section>
  );
}
