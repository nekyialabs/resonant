import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, apiFor, LOCAL, Socket, type ClientMessage, type MachineInfo, type SearchResult, type SessionSummary } from "./api";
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
  Server,
  SquarePen,
  Sun,
} from "lucide-react";
import { onThemeChange, readTheme, setTheme, type ThemePref } from "./theme";
import { SessionView, folderName } from "./SessionView";
import { MenuButton } from "./components/MenuButton";
import { UsageView } from "./components/Usage";
import { MachinesView, MachineSwitch } from "./components/Machines";
import { readHash, useMachines, writeHash, type Row } from "./machines";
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
  const m = useMachines(onLogout);
  const { sockets, names, refresh } = m;
  const connected = Boolean(m.connected[LOCAL]);
  // "Connecting…" on first load, "Reconnecting…" only once a connection has dropped.
  const everConnected = Boolean(m.everConnected[LOCAL]);
  const host = names.get(LOCAL) ?? "";
  // The switcher at the top of the sidebar: every machine, or just one.
  const [machineFilter, setMachineFilter] = useState(() => readPref("clod.machine", "all"));
  const multi = m.machines.length > 1;
  const shownMachine = multi && m.machines.some((x) => x.id === machineFilter) ? machineFilter : "all";
  const pickMachine = (id: string) => {
    setMachineFilter(id);
    writePref("clod.machine", id);
  };
  const sessions = useMemo(() => (shownMachine === "all" ? m.sessions : m.sessions.filter((s) => s.machine === shownMachine)), [m.sessions, shownMachine]);
  const [actionError, setListError] = useState("");
  const listError = actionError || Object.entries(m.errors).map(([id, e]) => (multi ? `${names.get(id) ?? id}: ${e}` : e))[0] || "";
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<string | null>(() => (location.hash === "#new" ? null : readHash().id));
  const [selectedMachine, setSelectedMachine] = useState(() => readHash().machine);
  const [machinesOpen, setMachinesOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(() => location.hash === "#new");
  const [menuOpen, setMenuOpen] = useState(false);
  const [settledOpen, setSettledOpen] = useState(false);
  const [newFolder, setNewFolder] = useState<string | null>(null);
  const [newMachine, setNewMachine] = useState<string | null>(null);
  // The side panel starts closed on narrow screens, where it would cover the conversation.
  const [panel, setPanel] = useState<string | null>(() => (window.matchMedia("(max-width: 1100px)").matches ? null : readPref("clod.panel", "diff") || null));

  useEffect(() => {
    if (selected) writeHash(selectedMachine, selected);
  }, [selected, selectedMachine]);

  const [usageOpen, setUsageOpen] = useState(false);
  const [routinesOpen, setRoutinesOpen] = useState(false);
  // Every machine's watchers want to know you're here, not just this one's.
  const everywhere = useMemo(() => ({ send: (msg: ClientMessage) => sockets.forEach((x) => x.send(msg)) }) as Socket, [sockets]);
  usePresence(everywhere);
  // A message to scroll to after opening a session from a search hit.
  const [focus, setFocus] = useState<{ uuid: string; at: number } | null>(null);

  const open = (id: string, uuid?: string | null, machine?: string) => {
    setSelected(id);
    setSelectedMachine(machine ?? m.sessions.find((s) => s.sessionId === id)?.machine ?? selectedMachine);
    setFocus(uuid ? { uuid, at: Date.now() } : null);
    setNewOpen(false);
    setUsageOpen(false);
    setMachinesOpen(false);
    setRoutinesOpen(false);
    setMenuOpen(false);
  };
  const openUsage = () => {
    setUsageOpen(true);
    setRoutinesOpen(false);
    setMachinesOpen(false);
    setNewOpen(false);
    setMenuOpen(false);
  };
  const openRoutines = () => {
    setRoutinesOpen(true);
    setUsageOpen(false);
    setNewOpen(false);
    setMachinesOpen(false);
    setMenuOpen(false);
  };
  const openMachines = () => {
    setMachinesOpen(true);
    setRoutinesOpen(false);
    setNewOpen(false);
    setUsageOpen(false);
    setMenuOpen(false);
  };

  const choosePanel = (p: string | null) => {
    setPanel(p);
    writePref("clod.panel", p ?? "");
  };

  const startNew = (folder: string | null, machine?: string | null) => {
    setNewFolder(folder);
    // A folder named without a machine is on whichever machine has sessions there.
    setNewMachine(machine ?? (folder ? (m.sessions.find((s) => s.cwd === folder)?.machine ?? null) : null));
    setNewOpen(true);
    setUsageOpen(false);
    setMachinesOpen(false);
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
    // The same path on two machines is two folders. This machine's keep their old key,
    // so folders folded before machines existed stay folded.
    const byFolder = new Map<string, { cwd: string; machine: string; list: Row[] }>();
    for (const s of open) {
      const cwd = s.cwd ?? "";
      const key = s.machine === LOCAL ? cwd : `${s.machine}:${cwd}`;
      if (!byFolder.has(key)) byFolder.set(key, { cwd, machine: s.machine, list: [] });
      byFolder.get(key)!.list.push(s);
    }
    return {
      folders: [...byFolder.entries()].map(([key, f]) => ({ key, ...f })),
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
  const [found, setFound] = useState<(SearchResult & { machine: string })[]>([]);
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
      // Every machine in view searches its own sessions; the best matches come first.
      const ids = [...sockets.keys()].filter((id) => shownMachine === "all" || id === shownMachine);
      Promise.all(
        ids.map((id) =>
          apiFor(id)
            .search(q, 20)
            .then((r) => r.results.map((x) => ({ ...x, machine: id })))
            .catch(() => []),
        ),
      )
        .then((all) => !cancelled && setFound(all.flat().sort((a, b) => b.matchCount - a.matchCount || b.lastModified - a.lastModified).slice(0, 20)))
        .finally(() => !cancelled && setSearching(false));
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [filter, sockets, shownMachine]);
  const byId = useMemo(() => new Map(m.sessions.map((s) => [s.sessionId, s])), [m.sessions]);

  const settle = (s: Row) =>
    apiFor(s.machine)
      .setArchived(s.sessionId, !s.archived)
      .then(() => refresh(s.machine))
      .catch((err) => setListError(err.message));

  const current = byId.get(selected ?? "") ?? null;
  // Routines run on this machine, so they pick from its sessions and folders.
  const localSessions = useMemo(() => m.sessions.filter((s) => s.machine === LOCAL), [m.sessions]);
  const localFolders = useMemo(() => [...new Set(localSessions.map((s) => s.cwd).filter(Boolean) as string[])], [localSessions]);
  const tagFor = (s: Row) => (multi && shownMachine === "all" ? names.get(s.machine) : undefined);
  const anyLive = m.sessions.some((s) => s.status === "running");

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
      startNew(current?.cwd ?? null, current?.machine);
      focusComposer();
    },
    toggleSidebar,
    togglePanel: () => inSession && choosePanel(panel ? null : "diff"),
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
  const inSession = Boolean(selected && !newOpen && !usageOpen && !machinesOpen && !routinesOpen);
  const paletteActions: PaletteAction[] = [
    { id: "new", label: "New session", Icon: SquarePen, keys: keys("newSession"), run: () => (startNew(null), focusComposer()) },
    ...(current?.cwd
      ? [{ id: "new-here", label: `New session in ${folderName(current.cwd)}`, Icon: FolderPlus, run: () => (startNew(current.cwd, current.machine), focusComposer()) }]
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
    { id: "machines", label: "Machines", keywords: "pair vps computer remote", Icon: Server, run: openMachines },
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
    const states = m.sessions.map((s) => stateOf(s.status, false)).filter(Boolean) as State[];
    const top = (["approval", "working"] as State[]).find((st) => states.includes(st));
    const n = top ? states.filter((st) => st === top).length : 0;
    document.title = top ? `${n > 1 ? `${n} · ` : ""}${STATE_LABEL[top]} · Clod` : "Clod";
  }, [m.sessions]);
  const showPanel = Boolean(panel && selected && !newOpen && !usageOpen && !machinesOpen && !routinesOpen);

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
            onClick={() => startNew(null, shownMachine === "all" ? null : shownMachine)}
          >
            <SquarePen size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
        {multi && <MachineSwitch machines={m.machines} value={shownMachine} onChange={pickMachine} />}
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
          {lists.folders.map(({ key, cwd, machine, list }) => {
            const closed = closedFolders.has(key) && !filter;
            const limit = expandedFolders.has(key) || filter ? list.length : 5;
            const isActive = (s: SessionSummary) => s.sessionId === selected && !newOpen && !usageOpen && !machinesOpen && !routinesOpen;
            const tag = multi && shownMachine === "all" ? names.get(machine) : undefined;
            // A closed or shortened folder still shows the open session and anything that needs you.
            const pinned = (s: SessionSummary) => isActive(s) || s.status === "waiting";
            const visible = closed ? list.filter(pinned) : list.filter((s, i) => i < limit || pinned(s));
            const extra = closed ? 0 : list.length - visible.length;
            const hiddenWorking = closed ? list.filter((s) => s.status === "running" && !pinned(s)).length : 0;
            return (
              <section className="folder" key={key || "none"}>
                <div className="folder-head">
                  <button className="folder-toggle" aria-expanded={!closed} title={tag ? `${cwd} on ${tag}` : cwd || undefined} onClick={() => toggleFolder(key)}>
                    <ChevronRight className="folder-chev" size={14} strokeWidth={1.75} aria-hidden="true" />
                    <span className="mono-badge" aria-hidden="true">
                      {monogram(cwd || null)}
                    </span>
                    <span className="folder-name">{folderName(cwd || null)}</span>
                    {tag && <span className="machine-tag">{tag}</span>}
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
                      onClick={() => startNew(cwd, machine)}
                    >
                      <SquarePen size={14} strokeWidth={1.75} aria-hidden="true" />
                    </button>
                  )}
                </div>
                {visible.map((s) => (
                  <SessionRow key={s.sessionId} s={s} active={isActive(s)} onOpen={open} onSettle={settle} inFolder />
                ))}
                {extra > 0 && (
                  <button className="folder-more" onClick={() => setExpandedFolders(new Set(expandedFolders).add(key))}>
                    Show {extra} more
                  </button>
                )}
                {!closed && !filter && expandedFolders.has(key) && list.length > 5 && (
                  <button
                    className="folder-more"
                    onClick={() => {
                      const next = new Set(expandedFolders);
                      next.delete(key);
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
              <SessionRow key={s.sessionId} s={s} active={s.sessionId === selected && !newOpen && !usageOpen && !machinesOpen && !routinesOpen} onOpen={open} onSettle={settle} machineName={tagFor(s)} />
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
                  className={`row ${r.sessionId === selected && !newOpen && !usageOpen && !machinesOpen && !routinesOpen ? "active" : ""}`}
                  title={hit?.uuid ? "Open at this message" : undefined}
                  onClick={() => open(r.sessionId, hit?.uuid, r.machine)}
                >
                  <span className="l1">
                    <span className="mono-badge" aria-hidden="true">
                      {monogram(r.cwd)}
                    </span>
                    <span className="folder">{folderName(r.cwd)}</span>
                    {multi && shownMachine === "all" && <span className="machine-tag">{names.get(r.machine)}</span>}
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
          {/* The machine you're signed in to; it opens the Machines view. */}
          <button
            className="host"
            aria-pressed={machinesOpen}
            title={`${connected ? `Connected to ${host}` : everConnected ? "Lost the connection. Trying again…" : "Connecting to the server…"} · Machines`}
            onClick={() => (machinesOpen ? setMachinesOpen(false) : openMachines())}
          >
            <span className={`conn ${connected ? "on" : ""}`} aria-hidden="true" />
            <span className="host-name" role="status">
              {connected ? host || "Connected" : <span className="conn-off">{everConnected ? "Reconnecting…" : "Connecting…"}</span>}
            </span>
            {multi && <span className="host-count">+{m.machines.length - 1}</span>}
          </button>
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
          key={`${newMachine ?? "any"}:${newFolder ?? "any"}`}
          machines={m.machines.filter((x) => sockets.has(x.id))}
          sessions={m.sessions}
          initialMachine={newMachine}
          initialFolder={newFolder}
          sockets={sockets}
          onMenu={toggleMenu}
          onStarted={(id, machine) => {
            setNewOpen(false);
            setSelected(id);
            setSelectedMachine(machine);
            refresh(machine);
          }}
          onCancel={() => setNewOpen(false)}
        />
      ) : machinesOpen ? (
        <MachinesView machines={m.machines} onChanged={m.reloadMachines} onMenu={toggleMenu} />
      ) : routinesOpen ? (
        <RoutinesView socket={sockets.get(LOCAL)!} sessions={localSessions} folders={localFolders} onOpen={(id) => open(id, null, LOCAL)} onMenu={toggleMenu} />
      ) : usageOpen ? (
        <UsageView
          sessions={sessions}
          machines={[...sockets.keys()].filter((id) => shownMachine === "all" || id === shownMachine)}
          onOpen={(id) => open(id)}
          onMenu={toggleMenu}
        />
      ) : selected && !sockets.get(selectedMachine) ? (
        <section className="convo">
          <MenuButton onClick={toggleMenu} floating />
          <div className="empty">
            <div>
              <Server size={28} strokeWidth={1.5} aria-hidden="true" />
              <h2>{names.get(selectedMachine) ?? "That machine"} isn't reachable</h2>
              <p>{m.machines.find((x) => x.id === selectedMachine)?.error ?? "It may be switched off, or no longer paired."} Clod keeps checking every 30 seconds.</p>
            </div>
          </div>
        </section>
      ) : selected ? (
        <SessionView
          key={`${selectedMachine}/${selected}`}
          sessionId={selected}
          summary={current}
          socket={sockets.get(selectedMachine)!}
          connected={Boolean(m.connected[selectedMachine])}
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
  machineName,
}: {
  s: Row;
  active: boolean;
  onOpen: (id: string) => void;
  onSettle: (s: Row) => void;
  inFolder?: boolean;
  /** Shown when the list mixes machines. */
  machineName?: string;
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
          {machineName && <span className="machine-tag">{machineName}</span>}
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

function NewSession(props: {
  /** The machines a session can start on: this one and the paired ones that are online. */
  machines: MachineInfo[];
  sessions: Row[];
  initialMachine: string | null;
  initialFolder: string | null;
  sockets: ReadonlyMap<string, Socket>;
  onStarted: (id: string, machine: string) => void;
  onCancel: () => void;
  onMenu: () => void;
}) {
  const [machine, setMachine] = useState(() => props.machines.find((x) => x.id === props.initialMachine)?.id ?? LOCAL);
  // Folders already used on that machine, newest first.
  const folders = useMemo(
    () => [...new Set(props.sessions.filter((s) => s.machine === machine && s.cwd).sort((a, b) => b.lastModified - a.lastModified).map((s) => s.cwd!))],
    [props.sessions, machine],
  );
  const [cwd, setCwd] = useState(props.initialFolder ?? folders[0] ?? "");
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const ref = useRef(`new-${Math.random().toString(36).slice(2)}`);
  const { onStarted } = props;
  const socket = props.sockets.get(machine);
  const here = props.machines.find((x) => x.id === machine);
  const windows = here?.platform ? here.platform === "win32" : machine === LOCAL && /Win/.test(navigator.platform);

  useEffect(
    () =>
      socket?.on((msg) => {
        if (msg.type === "session_started" && msg.clientRef === ref.current) onStarted(msg.sessionId, machine);
        if (msg.type === "error" && msg.clientRef === ref.current) {
          setError(msg.message);
          setBusy(false);
        }
      }),
    [socket, onStarted, machine],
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
            socket?.send({ type: "start", clientRef: ref.current, cwd: cwd.trim(), text });
          }}
        >
          <h2>New session</h2>
          {props.machines.length > 1 && (
            <label>
              Machine
              <select
                className="field"
                value={machine}
                disabled={busy}
                onChange={(e) => {
                  setMachine(e.target.value);
                  setCwd("");
                }}
              >
                {props.machines.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name || "This computer"}
                    {x.local ? " (this one)" : ""}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            {props.machines.length > 1 ? `Folder on ${here?.name || "this computer"}` : "Folder on this computer"}
            <input className="field" list="folders" value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder={windows ? "C:\\path\\to\\project" : "/home/you/project"} />
            <datalist id="folders">
              {folders.map((f) => (
                <option key={f} value={f} />
              ))}
            </datalist>
          </label>
          <label>
            First message
            <textarea className="field" rows={6} value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          <div className="actions">
            <button className="btn primary" disabled={busy || !socket || !cwd.trim() || !text.trim()}>{busy ? "Starting…" : "Start"}</button>
            <button type="button" className="btn" onClick={props.onCancel}>Cancel</button>
          </div>
          {error && <p className="error">{error}</p>}
        </form>
      </div>
    </section>
  );
}
