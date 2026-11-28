import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, apiFor, isUnreachable, LOCAL, Socket, type ClientMessage, type SearchResult, type SessionSummary } from "./api";
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ArrowRight,
  Bell,
  BellOff,
  Bot,
  CalendarClock,
  ChartColumn,
  ChevronRight,
  CloudOff,
  Download,
  Eye,
  EyeOff,
  FileDiff,
  FolderPlus,
  Folders,
  GitBranch,
  Keyboard,
  KeyRound,
  LogOut,
  Menu,
  MoreHorizontal,
  Monitor,
  Moon,
  PanelLeft,
  Pencil,
  PanelRight,
  Pin,
  Plug,
  Power,
  Puzzle,
  RotateCw,
  WandSparkles,
  PinOff,
  MessagesSquare,
  Search,
  SearchX,
  Server,
  Settings as SettingsIcon,
  Sparkles,
  SquarePen,
  Sun,
  type LucideIcon,
  BookMarked,
  House,
  Columns3,
} from "lucide-react";
import { readTheme, setTheme, type ThemePref } from "./theme";
import { ago } from "./time";
import { addPasskey, cancelled, passkeyAutofill, passkeysPossible, signInWithPasskey, stopPasskeyAutofill } from "./passkeys";
import { SessionView, folderName } from "./SessionView";
import { PANELS, pickShell } from "./components/SidePanel";
import { sessionActions } from "./sessionActions";
import { MenuButton } from "./components/MenuButton";
import { TooltipLayer } from "./components/ui/Tooltip";
import { Toaster, toast } from "./components/ui/toast";
import { Boundary } from "./components/ui/Boundary";
import { Empty } from "./components/ui/Empty";
import { useFocusTrap } from "./components/ui/focusTrap";
import { UsageView } from "./components/Usage";
import { NewSession } from "./components/NewSession";
import { FolderIcon } from "./components/FolderIcon";
import { MachineSwitch } from "./components/Machines";
import { readHash, useMachines, writeHash, type Row } from "./machines";
import { groupByMachine, OTHER, type FolderGroup, type MachineGroup } from "./sidebarGroups";
import { RoutinesView, Settings } from "./lazyPages";
import { HomeView, needsCount, useCommandData, type HomePage } from "./components/Home";
import { useKeepMachines } from "./keepOn";
import { RoutinesApiContext, routinesFor } from "./routines-api";
import { needsAttention } from "./settings/attention";
import { usePresence } from "./presence";
import { STATE_LABEL, StatusLabel, stateOf, type State } from "./components/Status";
import { CommandPalette, ShortcutsDialog, type PaletteAction } from "./components/CommandPalette";
import { SHORTCUTS, comboKeys, focusNextRegion, useShortcuts } from "./shortcuts";
import { disablePush, enablePush, onOpenSession, promptInstall, setBadge, testPush, useInstallState, usePushState } from "./pwa";
import { Offline } from "./components/Offline";
import { AgentNameContext, agentNameOf, agentNamesOf } from "./agent";
import { ActionSheet, type SheetAction } from "./components/ui/ActionSheet";
import { RowMenu } from "./components/ui/RowMenu";
import { Tips } from "./components/Tips";
import { TriesView, WorktreeRowTag } from "./components/Worktrees";
import { openTries } from "./worktreeApi";
import { isTouch, useDrawerSwipe, useInertBehind, useLongPress, watchKeyboard } from "./mobile";

/** Extra words the palette matches for each side panel tab. */
const PANEL_WORDS: Record<string, string> = {
  shell: "side panel terminal shell console prompt bash powershell",
  commands: "side panel commands claude ran bash output log",
  files: "side panel tree browse explorer",
  preview: "side panel browser localhost dev server",
  library: "side panel artifacts pins kept",
};

export function App() {
  const [auth, setAuth] = useState<"checking" | "in" | "out" | "offline">("checking");
  const [hasPasskey, setHasPasskey] = useState(false);
  const check = useCallback(
    () =>
      // No answer at all, or Tailscale saying the server behind it is down, is not a sign-out.
      api.me().then(
        (r) => {
          setHasPasskey(Boolean(r.passkeys));
          setAuth(r.authenticated ? "in" : "out");
        },
        (err: Error) => setAuth(isUnreachable(err) ? "offline" : "out"),
      ),
    [],
  );
  useEffect(() => {
    void check();
  }, [check]);
  useEffect(() => watchKeyboard(), []);
  if (auth === "checking") return <div className="splash"><span className="orb big live" /></div>;
  if (auth === "offline") return <Offline onRetry={check} />;
  if (auth === "out") return <Login passkey={hasPasskey} onDone={() => setAuth("in")} />;
  return <Shell onLogout={() => setAuth("out")} />;
}

function Login({ onDone, passkey }: { onDone: () => void; passkey: boolean }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState(false);
  // A passkey made at this address: a button, and the passkey offered in the field's suggestions.
  const offerPasskey = passkey && passkeysPossible();
  const [keyBusy, setKeyBusy] = useState(false);
  const [offer, setOffer] = useState(false);
  useEffect(() => {
    if (!offerPasskey) return;
    // The quiet kind: if the browser can't do it, the button still works, so say nothing.
    passkeyAutofill().then(
      (used) => used && onDone(),
      () => {},
    );
    return () => stopPasskeyAutofill();
  }, [offerPasskey, onDone]);
  const passkeySignIn = async () => {
    setKeyBusy(true);
    setError("");
    try {
      await signInWithPasskey();
      onDone();
    } catch (err) {
      if (!cancelled(err)) setError((err as Error).message);
    } finally {
      setKeyBusy(false);
    }
  };
  if (offer) return <PasskeyOffer onDone={onDone} />;
  // A prettier front door (polish, phase 3): a card on a warm glow, the orb, and a
  // password field you can reveal.
  return (
    <main className="login-page">
      <form
        className={`login ${error ? "failed" : ""}`}
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          try {
            await api.login(password);
            // No passkey at this address yet: offer one before going in (once per sign-in).
            if (!passkey && passkeysPossible() && readPref(NO_PASSKEY_OFFER, "") !== "1") setOffer(true);
            else onDone();
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <span className="orb big live login-orb" aria-hidden="true" />
        <h1>Clod</h1>
        <p className="login-sub">Welcome back.</p>
        <label className="login-field">
          <span className="sr-only">Password</span>
          <input
            className="field"
            type={show ? "text" : "password"}
            autoFocus
            autoComplete={offerPasskey ? "current-password webauthn" : "current-password"}
            placeholder="Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <button type="button" className="login-eye" aria-label={show ? "Hide password" : "Show password"} aria-pressed={show} onClick={() => setShow(!show)}>
            {show ? <EyeOff size={16} strokeWidth={1.75} aria-hidden="true" /> : <Eye size={16} strokeWidth={1.75} aria-hidden="true" />}
          </button>
        </label>
        <button className="btn primary" disabled={!password} data-busy={busy || undefined}>
          Sign in
        </button>
        {offerPasskey && (
          <>
            <span className="login-or">or</span>
            <button type="button" className="btn passkey" onClick={() => void passkeySignIn()} data-busy={keyBusy || undefined}>
              <KeyRound size={16} strokeWidth={1.75} aria-hidden="true" />
              Sign in with a passkey
            </button>
          </>
        )}
        {error && (
          <p className="login-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </main>
  );
}

/** Set on this device when the person says not to offer a passkey after the password again. */
const NO_PASSKEY_OFFER = "clod.passkeyOffer.off";

/** After a password sign-in at an address with no passkey yet: offer to make one, so next time is one tap. */
function PasskeyOffer({ onDone }: { onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const make = async () => {
    // A second tap while the browser asks would start a second request, which it refuses with an error.
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await addPasskey();
      onDone();
    } catch (err) {
      if (!cancelled(err)) setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="login-page">
      <section className="login passkey-offer" aria-labelledby="passkey-offer-title">
        <span className="passkey-offer-icon" aria-hidden="true">
          <KeyRound size={22} strokeWidth={1.75} />
        </span>
        <h1 id="passkey-offer-title">Skip the password next time?</h1>
        <p className="login-sub">
          Sign in with Face ID, Windows Hello or your phone instead. Your password still works.
        </p>
        <button type="button" className="btn primary" autoFocus onClick={() => void make()} data-busy={busy || undefined}>
          <KeyRound size={16} strokeWidth={1.75} aria-hidden="true" />
          Make a passkey
        </button>
        <button type="button" className="btn muted" onClick={onDone} disabled={busy}>
          Not now
        </button>
        {error && (
          <p className="login-error" role="alert">
            {error}
          </p>
        )}
        <button
          type="button"
          className="passkey-offer-never"
          disabled={busy}
          onClick={() => {
            writePref(NO_PASSKEY_OFFER, "1");
            onDone();
          }}
        >
          Don't ask again on this device
        </button>
      </section>
    </main>
  );
}

export { ago };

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
  const listError = actionError || Object.entries(m.errors).map(([id, e]) => { const n = names.get(id) ?? id; return multi && !e.startsWith(n) ? `${n}: ${e}` : e; })[0] || "";
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<string | null>(() => (location.hash === "#new" ? null : readHash().id));
  const [selectedMachine, setSelectedMachine] = useState(() => readHash().machine);
  // Settings is a dialog over the page: the section it shows, or null while it's closed.
  const [settingsSection, setSettingsSection] = useState<string | null>(null);
  const [newOpen, setNewOpen] = useState(() => location.hash === "#new");
  const [menuOpen, setMenuOpen] = useState(false);
  useFocusTrap();
  // Phone drawer: it follows your finger, shut from anywhere on it, open from the left edge.
  const sidebarRef = useRef<HTMLElement>(null);
  const scrimRef = useRef<HTMLDivElement>(null);
  // A session row's actions, as a sheet on touch screens (long press or its ⋯ button).
  // A row's actions: a sheet on a phone, a menu at the pointer for right-click or Shift+F10.
  const [rowActs, setRowActs] = useState<{ row: Row; at?: { x: number; y: number } } | null>(null);
  const openRowActions = useCallback((row: Row, at?: { x: number; y: number }) => setRowActs({ row, at }), []);
  const closeRowSheet = useCallback(() => setRowActs(null), []);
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
  // Home (the two of you) and Command (the machine), one of each per machine.
  const [homePage, setHomePage] = useState<HomePage | null>(() => (location.hash === "#home" ? "home" : location.hash === "#command" ? "command" : location.hash === "#keep" ? "keep" : null));
  const keepMachines = useKeepMachines(sockets);
  const keepOn = keepMachines.length > 0;
  const [homePick, setHomePick] = useState(LOCAL);
  // Every machine's watchers want to know you're here, not just this one's.
  const everywhere = useMemo(() => ({ send: (msg: ClientMessage) => sockets.forEach((x) => x.send(msg)) }) as Socket, [sockets]);
  usePresence(everywhere);
  // Rename from the palette, F2 or a row's sheet: the header title turns into a box.
  const [renameAsk, setRenameAsk] = useState<{ id: string; at: number } | null>(null);
  const askRename = (s: Row) => {
    if (s.sessionId !== selected || newOpen || usageOpen || routinesOpen || homePage) open(s.sessionId, null, s.machine);
    setRenameAsk({ id: s.sessionId, at: Date.now() });
  };
  // A message to scroll to after opening a session from a search hit.
  const [focus, setFocus] = useState<{ uuid: string; at: number } | null>(null);

  // The tries started from one message, side by side (components/Worktrees.tsx).
  const [tries, setTries] = useState<{ machine: string; group: string } | null>(null);
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ machine: string; group: string }>).detail;
      if (!d?.group) return;
      setTries({ machine: d.machine, group: d.group });
      setNewOpen(false);
      setUsageOpen(false);
      setRoutinesOpen(false);
      setHomePage(null);
      setMenuOpen(false);
    };
    window.addEventListener("clod:tries", on);
    return () => window.removeEventListener("clod:tries", on);
  }, []);
  const open = (id: string, uuid?: string | null, machine?: string) => {
    setTries(null);
    setSelected(id);
    setSelectedMachine(machine ?? m.sessions.find((s) => s.sessionId === id)?.machine ?? selectedMachine);
    setFocus(uuid ? { uuid, at: Date.now() } : null);
    setNewOpen(false);
    setUsageOpen(false);
    setRoutinesOpen(false);
    setHomePage(null);
    setMenuOpen(false);
  };
  const openUsage = () => {
    setTries(null);
    setUsageOpen(true);
    setRoutinesOpen(false);
    setNewOpen(false);
    setHomePage(null);
    setMenuOpen(false);
  };
  const openRoutines = () => {
    setTries(null);
    setRoutinesOpen(true);
    setUsageOpen(false);
    setNewOpen(false);
    setHomePage(null);
    setMenuOpen(false);
  };
  const openHome = (page: HomePage, machine?: string) => {
    setTries(null);
    setHomePage(page);
    if (machine) setHomePick(machine);
    // Keep opens on a machine that has one: the one already picked, else this page's own first.
    else if (page === "keep" && !keepMachines.includes(homePick) && keepMachines[0]) setHomePick(keepMachines[0]);
    setRoutinesOpen(false);
    setUsageOpen(false);
    setNewOpen(false);
    setMenuOpen(false);
  };
  // No section: the menu of sections on a phone, the first section on a wider screen.
  const openSettings = useCallback((section = "") => {
    setSettingsSection(section);
    setMenuOpen(false);
  }, []);
  const closeSettings = useCallback(() => (setSettingsSection(null), setSettingsMachine(null)), []);
  // A session asks for a section on its own machine ("Manage servers and skills").
  const [settingsMachine, setSettingsMachine] = useState<string | null>(null);
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ section?: string; machine?: string }>).detail ?? {};
      setSettingsMachine(d.machine ?? null);
      openSettings(d.section ?? "");
    };
    window.addEventListener("clod:settings", on);
    return () => window.removeEventListener("clod:settings", on);
  }, [openSettings]);
  const signOut = useCallback(() => void api.logout().then(onLogout), [onLogout]);

  const choosePanel = (p: string | null) => {
    setPanel(p);
    writePref("clod.panel", p ?? "");
  };

  const startNew = (folder: string | null, machine?: string | null) => {
    setTries(null);
    setNewFolder(folder);
    // A folder named without a machine is on whichever machine has sessions there.
    setNewMachine(machine ?? (folder ? (m.sessions.find((s) => s.cwd === folder)?.machine ?? null) : null));
    setNewOpen(true);
    setUsageOpen(false);
    setRoutinesOpen(false);
    setHomePage(null);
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
  useEffect(() => onOpenSession((id, machine) => open(id, null, machine)));
  // A worktree list asks to open one of its sessions.
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ machine: string; sessionId: string }>).detail;
      if (d?.sessionId) open(d.sessionId, null, d.machine);
    };
    window.addEventListener("clod:open-session", on);
    return () => window.removeEventListener("clod:open-session", on);
  });

  const lists = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const shown = sessions
      .filter((s) => !q || `${s.title} ${s.cwd ?? ""} ${s.gitBranch ?? ""}`.toLowerCase().includes(q))
      .sort((a, b) => b.lastModified - a.lastModified);
    const busy = (s: SessionSummary) => s.status === "running" || s.status === "waiting";
    // Pinned sessions sit at the top, in the order they were pinned, and leave their folder.
    const pinned = shown.filter((s) => s.pinnedAt && !s.archived).sort((a, b) => (a.pinnedAt ?? 0) - (b.pinnedAt ?? 0));
    const open = shown.filter((s) => (busy(s) || !s.archived) && !(s.pinnedAt && !s.archived));
    // One section per machine, each with its home sessions first and its one-off folders
    // gathered at the bottom (sidebarGroups.ts). The same path on two machines is two folders.
    const ids = shownMachine === "all" ? m.machines.map((x) => x.id) : [shownMachine];
    return {
      pinned,
      groups: groupByMachine(open, ids, LOCAL),
      openCount: open.length,
      settled: shown.filter((s) => !busy(s) && s.archived),
    };
  }, [sessions, filter, m.machines, shownMachine]);
  const [closedFolders, setClosedFolders] = useState<Set<string>>(() => new Set(readPref("clod.closedFolders", "").split("\n").filter(Boolean)));
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set());
  const toggleFolder = (cwd: string) => {
    const next = new Set(closedFolders);
    if (next.has(cwd)) next.delete(cwd);
    else next.add(cwd);
    setClosedFolders(next);
    writePref("clod.closedFolders", [...next].join("\n"));
  };

  // Several machines, all in view: each gets its own section. One machine (or one picked in the
  // switcher): the same contents without the heading.
  const sectioned = multi && shownMachine === "all";
  const isActive = (s: SessionSummary) => s.sessionId === selected && !newOpen && !usageOpen && !routinesOpen;
  // A closed or shortened group still shows the open session and anything that needs you.
  const keepShown = (s: SessionSummary) => isActive(s) || s.status === "waiting";
  const busyDot = (n: number, className: string) =>
    n > 0 && (
      <span className={`status s-working pulse ${className}`} title={`${n} working`}>
        <span className="dot" aria-hidden="true" />
        <span className="sr-only">{n} working</span>
      </span>
    );

  const renderFolder = ({ key, cwd, machine, list }: FolderGroup<Row>) => {
    const other = key.endsWith(OTHER);
    const closed = closedFolders.has(key) && !filter;
    const limit = expandedFolders.has(key) || filter ? list.length : 5;
    const visible = closed ? list.filter(keepShown) : list.filter((s, i) => i < limit || keepShown(s));
    const extra = closed ? 0 : list.length - visible.length;
    const hiddenWorking = closed ? list.filter((s) => s.status === "running" && !keepShown(s)).length : 0;
    const online = sockets.has(machine);
    const label = other ? "Other folders" : folderName(cwd || null);
    return (
      <section className={`folder ${other ? "folder-other" : ""} ${online ? "" : "is-offline"}`} key={key || "none"}>
        <div className="folder-head">
          <button
            className="folder-toggle"
            aria-expanded={!closed}
            title={other ? "Folders with one session, and sessions with no folder" : cwd || undefined}
            onClick={() => toggleFolder(key)}
          >
            <ChevronRight className="folder-chev" size={14} strokeWidth={1.75} aria-hidden="true" />
            {other ? <Folders className="folder-ic" size={16} strokeWidth={1.75} aria-hidden="true" /> : <FolderIcon cwd={cwd || null} machine={machine} />}
            <span className="folder-name">{label}</span>
            {!online && <span className="sr-only">(offline)</span>}
            {busyDot(hiddenWorking, "folder-busy")}
            <span className="folder-count">{list.length}</span>
          </button>
          {cwd && online && (
            <button className="folder-new" aria-label={`New session in ${label}`} title={`New session in ${label}`} onClick={() => startNew(cwd, machine)}>
              <SquarePen size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>
          )}
        </div>
        {visible.map((s) => (
          <SessionRow
            key={s.sessionId}
            s={s}
            active={isActive(s)}
            onOpen={open}
            onSettle={settle}
            onPin={pin}
            onMore={openRowActions}
            inFolder
            folderLabel={other ? folderName(s.worktree?.main ?? s.cwd ?? null) : undefined}
          />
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
  };

  // Home sessions sit first, on their own, with the house in the chevron's place.
  const renderMachineBody = (g: MachineGroup<Row>) => (
    <>
      {g.home.map((s) => (
        <SessionRow key={s.sessionId} s={s} active={isActive(s)} onOpen={open} onSettle={settle} onPin={pin} onMore={openRowActions} inFolder homeRow />
      ))}
      {g.folders.map(renderFolder)}
      {g.other && renderFolder(g.other)}
    </>
  );

  const renderMachine = (g: MachineGroup<Row>) => {
    const info = m.machines.find((x) => x.id === g.machine);
    const online = sockets.has(g.machine);
    const key = `@${g.machine}`;
    const closed = closedFolders.has(key) && !filter;
    const name = names.get(g.machine) || info?.hostname || "This computer";
    const agent = info?.agentName;
    const Icon = info?.platform === "linux" ? Server : Monitor;
    const all = [...g.home, ...g.folders.flatMap((f) => f.list), ...(g.other?.list ?? [])];
    const stillShown = all.filter(keepShown);
    const hiddenWorking = closed ? all.filter((s) => s.status === "running" && !keepShown(s)).length : 0;
    return (
      <section className={`machine ${online ? "" : "is-offline"}`} key={g.machine} aria-label={agent ? `${agent} on ${name}` : name}>
        <div className="folder-head machine-head">
          <button className="folder-toggle machine-toggle" aria-expanded={!closed} title={online ? `${name}: ${info?.local ? "this computer" : "paired"}` : `${name} is offline`} onClick={() => toggleFolder(key)}>
            <ChevronRight className="folder-chev" size={14} strokeWidth={1.75} aria-hidden="true" />
            <Icon className="machine-ic" size={15} strokeWidth={1.75} aria-hidden="true" />
            {agent ? (
              <>
                <span className="machine-agent">{agent}</span>
                <span className="machine-host">{name}</span>
              </>
            ) : (
              <span className="machine-agent">{name}</span>
            )}
            {online ? (
              <span className="conn on machine-conn" aria-hidden="true" />
            ) : (
              <span className="machine-off">
                <CloudOff size={11} strokeWidth={1.75} aria-hidden="true" />
                offline
              </span>
            )}
            {busyDot(hiddenWorking, "folder-busy")}
            <span className="folder-count">{g.count}</span>
          </button>
          {online && (
            <button className="folder-new" aria-label={`New session on ${name}`} title={`New session on ${name}`} onClick={() => startNew(null, g.machine)}>
              <SquarePen size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="machine-body">
          {closed ? (
            stillShown.map((s) => (
              <SessionRow key={s.sessionId} s={s} active={isActive(s)} onOpen={open} onSettle={settle} onPin={pin} onMore={openRowActions} inFolder folderLabel={folderName(s.worktree?.main ?? s.cwd ?? null)} />
            ))
          ) : g.count === 0 ? (
            <p className="machine-empty">Nothing open here</p>
          ) : (
            renderMachineBody(g)
          )}
        </div>
      </section>
    );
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

  // Settle or bring back, with a toast that can undo it (polish #10).
  const settle = (s: Row) =>
    apiFor(s.machine)
      .setArchived(s.sessionId, !s.archived)
      .then(() => {
        refresh(s.machine);
        toast({
          text: s.archived ? "Brought back" : "Settled",
          action: {
            label: "Undo",
            run: () =>
              void apiFor(s.machine)
                .setArchived(s.sessionId, Boolean(s.archived))
                .then(() => refresh(s.machine))
                .catch((err) => setListError(err.message)),
          },
        });
      })
      .catch((err) => {
        setListError(err.message);
        throw err;
      });
  const pin = (s: Row) =>
    apiFor(s.machine)
      .setPinned(s.sessionId, !s.pinnedAt)
      .then(() => refresh(s.machine))
      .catch((err) => setListError(err.message));
  // A home session runs in another app: Clod shows it but never opens it (Settings › General).
  const markHome = (s: Row) =>
    apiFor(s.machine)
      .setHomeSession(s.sessionId, !s.home)
      .then(() => {
        refresh(s.machine);
        toast({
          text: s.home ? "No longer a home session" : "Marked as a home session",
          action: {
            label: "Undo",
            run: () =>
              void apiFor(s.machine)
                .setHomeSession(s.sessionId, Boolean(s.home))
                .then(() => refresh(s.machine))
                .catch((err) => setListError(err.message)),
          },
        });
      })
      .catch((err) => setListError(err.message));

  const current = byId.get(selected ?? "") ?? null;
  // Each machine runs its own routines, which pick from that machine's sessions and folders.
  const [routinesPick, setRoutinesPick] = useState(LOCAL);
  const routinesMachine = sockets.has(routinesPick) ? routinesPick : LOCAL;
  const routinesApi = useMemo(() => routinesFor(routinesMachine), [routinesMachine]);
  const routinesSessions = useMemo(() => m.sessions.filter((s) => s.machine === routinesMachine), [m.sessions, routinesMachine]);
  const routinesFolders = useMemo(() => [...new Set(routinesSessions.map((s) => s.cwd).filter(Boolean) as string[])], [routinesSessions]);
  const settingsDot = needsAttention({ machines: m.machines });
  const homeMachine = sockets.has(homePick) ? homePick : LOCAL;
  const commandData = useCommandData(sockets);
  const needsTotal = [...commandData.values()].reduce((n, c) => n + needsCount(c), 0);
  const openView = useCallback((view: "routines" | "usage", machine: string) => {
    setSettingsSection(null);
    if (view === "routines") {
      setRoutinesPick(machine);
      openRoutines();
    } else openUsage();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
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
    terminal: () => {
      if (!inSession) return;
      if (panel === "shell") return choosePanel(null);
      pickShell();
      choosePanel("shell");
    },
    back: () => step("back"),
    forward: () => step("forward"),
    cycleTheme,
    help: () => {
      setPaletteOpen(false);
      setHelpOpen((o) => !o);
    },
    nextRegion: () => focusNextRegion(),
    prevRegion: () => focusNextRegion(true),
    settings: () => (settingsSection !== null ? closeSettings() : openSettings()),
    rename: () => inSession && current && !current.offline && askRename(current),
  });
  const closePalette = useCallback(() => setPaletteOpen(false), []);
  const closeHelp = useCallback(() => setHelpOpen(false), []);
  const keys = (id: keyof typeof SHORTCUTS) => comboKeys(SHORTCUTS[id].combo);
  const inSession = Boolean(selected && !newOpen && !usageOpen && !routinesOpen);
  const paletteActions: PaletteAction[] = [
    { id: "new", label: "New session", Icon: SquarePen, keys: keys("newSession"), run: () => (startNew(null), focusComposer()) },
    ...(current?.cwd
      ? [{ id: "new-here", label: `New session in ${folderName(current.cwd)}`, Icon: FolderPlus, run: () => (startNew(current.cwd, current.machine), focusComposer()) }]
      : []),
    ...(inSession
      ? [
          { id: "panel", label: panel ? "Close the side panel" : "Open the side panel", Icon: PanelRight, keys: keys("togglePanel"), run: () => choosePanel(panel ? null : "diff") },
          { id: "diff", label: "Show changes", keywords: "diff edits files", Icon: FileDiff, run: () => choosePanel("diff") },
          ...PANELS.filter((p) => p.id !== "diff").map((p) => ({
            id: `panel-${p.id}`,
            label: `Show ${p.label}`,
            keywords: PANEL_WORDS[p.id] ?? "side panel",
            Icon: p.icon as LucideIcon,
            run: () => {
              if (p.id === "shell") pickShell();
              choosePanel(p.id);
            },
          })),
          ...sessionActions(),
        ]
      : []),
    ...(inSession && current?.live && selected
      ? [
          { id: "session-mcp", label: "MCP servers in this session", keywords: "mcp tools reconnect connectors", Icon: Plug, run: () => window.dispatchEvent(new Event("clod:session-tools")) },
          {
            id: "reload-tools",
            label: "Reload plugins, skills and MCP servers",
            keywords: "reload refresh mcp tools plugins skills",
            Icon: RotateCw,
            run: () => sockets.get(selectedMachine)?.send({ type: "reload_tools", sessionId: selected }),
          },
          ...(current.status !== "running" && current.status !== "waiting"
            ? [
                {
                  id: "restart-session",
                  label: "Restart Claude Code in this session",
                  keywords: "restart reconnect mcp tools fresh",
                  Icon: Power,
                  run: () => sockets.get(selectedMachine)?.send({ type: "restart", sessionId: selected }),
                },
              ]
            : []),
        ]
      : []),
    ...(current && current.status !== "running" && current.status !== "waiting"
      ? [
          {
            id: "settle",
            label: current.archived ? "Restore this session" : "Settle this session",
            keywords: "archive",
            Icon: current.archived ? ArchiveRestore : Archive,
            run: () => void settle(current).catch(() => {}),
          },
        ]
      : []),
    ...(current && !current.offline && (current.home || !current.live)
      ? [
          {
            id: "home-session",
            label: current.home ? "Let Clod open this session" : "Make this a home session",
            keywords: "home session desktop another app read only never open",
            Icon: House,
            run: () => void markHome(current),
          },
        ]
      : []),
    ...(inSession && current && !current.offline
      ? [{ id: "rename", label: "Rename this session", keywords: "title name", Icon: Pencil, keys: keys("rename"), run: () => askRename(current) }]
      : []),
    ...(current && !current.archived
      ? [
          {
            id: "pin",
            label: current.pinnedAt ? "Unpin this session" : "Pin this session to the top",
            keywords: "pin favourite favorite sidebar",
            Icon: current.pinnedAt ? PinOff : Pin,
            run: () => pin(current),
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
    { id: "settings", label: "Settings", keywords: "preferences options", Icon: SettingsIcon, keys: keys("settings"), run: () => openSettings() },
    { id: "machines", label: "Machines", keywords: "pair vps computer remote rename settings", Icon: Server, run: () => openSettings("machines") },
    { id: "defaults", label: "Default model, effort and permission mode", keywords: "settings new session", Icon: Sparkles, run: () => openSettings("defaults") },
    { id: "passkeys", label: "Passkeys and password", keywords: "sign in login face id touch id windows hello security", Icon: KeyRound, run: () => openSettings("general") },
    { id: "notify-devices", label: "Devices that get notifications", keywords: "push phone alerts settings", Icon: Bell, run: () => openSettings("device") },
    { id: "claude-version", label: "Claude Code version and updates", keywords: "update upgrade settings", Icon: Bot, run: () => openSettings("claude") },
    { id: "mcp-servers", label: "MCP servers", keywords: "mcp tools connectors reconnect settings", Icon: Plug, run: () => openSettings("mcp") },
    { id: "skills", label: "Skills", keywords: "skills commands slash settings", Icon: WandSparkles, run: () => openSettings("skills") },
    { id: "plugins", label: "Plugins and mods", keywords: "plugins mods marketplace install settings", Icon: Puzzle, run: () => openSettings("mods") },
    { id: "home", label: "Home", keywords: "mantel orb notes card countdown", Icon: House, run: () => openHome("home") },
    ...(keepOn ? [{ id: "keep", label: "Keep: the Ledger", keywords: "ledger care water routines doors tally rules cycle pet weekly question", Icon: BookMarked, run: () => openHome("keep") }] : []),
    { id: "command", label: "Command: what needs you on this machine", keywords: "approvals needs you status mcp usage", Icon: Server, run: () => openHome("command") },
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
    { id: "logout", label: "Sign out", Icon: LogOut, run: signOut },
  ];

  // The tab title follows the most urgent session, so a background tab still says when Claude needs you.
  useEffect(() => {
    const states = m.sessions.map((s) => stateOf(s.status, false)).filter(Boolean) as State[];
    const top = (["approval", "working"] as State[]).find((st) => states.includes(st));
    const n = top ? states.filter((st) => st === top).length : 0;
    document.title = top ? `${n > 1 ? `${n} · ` : ""}${STATE_LABEL[top]} · Clod` : "Clod";
    setBadge(states.filter((st) => st === "approval").length);
  }, [m.sessions]);
  const showPanel = Boolean(panel && selected && !newOpen && !usageOpen && !routinesOpen && !homePage);
  useDrawerSwipe({ sidebar: sidebarRef, scrim: scrimRef, open: menuOpen, onChange: setMenuOpen, blocked: showPanel || settingsSection !== null || paletteOpen || helpOpen });
  useInertBehind(menuOpen, [selected, newOpen, usageOpen, routinesOpen, homePage, showPanel]);

  const agentFor = (machine: string) => agentNameOf(m.machines, machine);
  const rowActions = (row: Row): SheetAction[] => [
    { label: "Rename", Icon: Pencil, run: () => askRename(row) },
    ...(!row.archived ? [{ label: row.pinnedAt ? "Unpin" : "Pin to the top", Icon: row.pinnedAt ? PinOff : Pin, run: () => pin(row) }] : []),
    ...(stateOf(row.status, row.live)
      ? []
      : [{ label: row.archived ? "Bring back" : "Settle", Icon: row.archived ? ArchiveRestore : Archive, run: () => void settle(row).catch(() => {}) }]),
    ...(row.worktree?.try ? [{ label: `Compare the ${row.worktree.try.of} tries`, Icon: Columns3, run: () => openTries(row.machine, row.worktree!.try!.group) }] : []),
    ...(row.cwd ? [{ label: `New session in ${folderName(row.worktree?.main ?? row.cwd)}`, Icon: FolderPlus, run: () => startNew(row.worktree?.main ?? row.cwd, row.machine) }] : []),
    ...(row.offline || (row.live && !row.home)
      ? []
      : [{ label: row.home ? "Let Clod open it" : "Make it a home session", Icon: House, run: () => void markHome(row) }]),
  ];

  return (
    <div className={`shell ${showPanel ? "with-panel" : ""} ${menuOpen ? "menu-open" : ""} ${sidebarHidden ? "sb-hidden" : ""}`}>
      <aside className="sidebar" ref={sidebarRef}>
        <div className="brand">
          <span className={`orb ${anyLive ? "live" : ""}`} aria-hidden="true" />
          <span className="brand-name">Clod</span>
          <button
            className="btn icon sm muted brand-new"
            aria-label="New session"
            title="New session"
            data-shortcut="newSession"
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
          <button type="button" className="sb-kbd" title="Command palette" aria-label={`${keys("palette").join(" ")}: command palette`} onClick={() => setPaletteOpen(true)}>
            {/* A space between the keys, so the name read out matches the keys shown. */}
            {keys("palette").map((k, i) => (
              <Fragment key={k}>
                {i > 0 && " "}
                <span className="kbd">{k}</span>
              </Fragment>
            ))}
          </button>
        </label>
        <div className="home-nav-wrap">
          <button className="home-nav" aria-current={homePage === "home" ? "page" : undefined} onClick={() => openHome("home")}>
            <House size={16} strokeWidth={1.75} aria-hidden="true" />
            Home
          </button>
          <button className="home-nav" aria-current={homePage === "command" ? "page" : undefined} onClick={() => openHome("command")}>
            <Server size={16} strokeWidth={1.75} aria-hidden="true" />
            Command
            {needsTotal > 0 && <span className="cnt">{needsTotal}</span>}
          </button>
          {keepOn && (
            <button className="home-nav" aria-current={homePage === "keep" ? "page" : undefined} onClick={() => openHome("keep")}>
              <BookMarked size={16} strokeWidth={1.75} aria-hidden="true" />
              Keep
            </button>
          )}
        </div>
        {listError && <p className="error small sb-error">{listError}</p>}
        <nav className="sessions" aria-label="Sessions" onKeyDown={arrowThroughList}>
          {lists.pinned.length > 0 && (
            <section className="pinned" aria-label="Pinned">
              <div className="sb-group">
                <span>Pinned</span>
                <span>{lists.pinned.length}</span>
              </div>
              {lists.pinned.map((s) => (
                <SessionRow
                  key={s.sessionId}
                  s={s}
                  active={s.sessionId === selected && !newOpen && !usageOpen && !routinesOpen}
                  onOpen={open}
                  onSettle={settle}
                  onPin={pin}
                  onMore={openRowActions}
                  machineName={tagFor(s)}
                />
              ))}
            </section>
          )}
          {lists.pinned.length > 0 && lists.openCount > 0 && !sectioned && (
            <div className="sb-group">
              <span>Folders</span>
            </div>
          )}
          {lists.groups.map((g) => (sectioned ? renderMachine(g) : <div key={g.machine}>{renderMachineBody(g)}</div>))}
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
              <SessionRow key={s.sessionId} s={s} active={s.sessionId === selected && !newOpen && !usageOpen && !routinesOpen} onOpen={open} onSettle={settle} onMore={openRowActions} machineName={tagFor(s)} />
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
                  onClick={() => open(r.sessionId, hit?.uuid, r.machine)}
                >
                  <span className="l1">
                    <FolderIcon cwd={r.cwd} machine={r.machine} size={14} />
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
                      <span className="who">{hit.role === "user" ? "You" : agentFor(r.machine)}:</span> {hit.snippet}
                    </span>
                  )}
                </button>
              </div>
            );
          })}
          {!sessions.length && !listError && (
            <Empty compact Icon={MessagesSquare} title="No sessions yet">
              Start one here or in a terminal.
            </Empty>
          )}
          {sessions.length > 0 && filter && !searching && !found.length && !lists.openCount && !lists.settled.length && (
            <Empty compact Icon={SearchX} title="Nothing matches">
              No session titles or messages contain “{filter}”.
            </Empty>
          )}
        </nav>
        <div className="sb-foot">
          {/* The machine you're signed in to, and how many others it reaches: opens Settings › Machines. */}
          <button
            className="host"
            title={`${connected ? `Connected to ${host}` : everConnected ? "Lost the connection. Trying again…" : "Connecting to the server…"} · Machines`}
            onClick={() => openSettings("machines")}
          >
            <span className={`conn ${connected ? "on" : ""}`} aria-hidden="true" />
            <span className="host-name" role="status">
              {connected ? host || "Connected" : <span className="conn-off">{everConnected ? "Reconnecting…" : "Connecting…"}</span>}
            </span>
            {multi && <span className="host-count">+{m.machines.length - 1}</span>}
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
            className="btn icon sm muted foot-settings"
            aria-label={settingsDot ? "Settings (something needs a look)" : "Settings"}
            aria-haspopup="dialog"
            title={`Settings (${keys("settings").join("+")})`}
            onClick={() => openSettings(settingsDot ?? undefined)}
          >
            <SettingsIcon size={16} strokeWidth={1.75} aria-hidden="true" />
            {settingsDot && <span className="st-dot" aria-hidden="true" />}
          </button>
        </div>
        {/* Inside the sidebar, so it belongs to it for screen readers and F6; it floats over the page. */}
        {rowActs?.at && <RowMenu title={`${rowActs.row.title}, actions`} at={rowActs.at} onClose={closeRowSheet} actions={rowActions(rowActs.row)} />}
      </aside>
      <div ref={scrimRef} className={`scrim ${menuOpen ? "on" : ""}`} aria-hidden="true" onClick={() => setMenuOpen(false)} />

      {/* A crash in the main view leaves the sidebar working; another view starts it afresh. */}
      <Boundary where="this view" resetKey={`${homePage}|${newOpen}|${routinesOpen}|${usageOpen}|${selectedMachine}/${selected}`}>
      {homePage && sockets.get(homeMachine) ? (
        <AgentNameContext.Provider value={agentFor(homeMachine)}>
          <HomeView
            page={homePage}
            onPage={(p) => openHome(p)}
            machines={m.machines}
            machine={homeMachine}
            onMachine={setHomePick}
            socket={sockets.get(homeMachine)!}
            sessions={m.sessions.filter((s) => s.machine === homeMachine)}
            command={commandData}
            onOpen={(id) => open(id, null, homeMachine)}
            onMenu={toggleMenu}
            onSettings={(section) => {
              setSettingsMachine(homeMachine);
              openSettings(section);
            }}
            keepOn={keepOn}
            keepMachines={keepMachines}
          />
        </AgentNameContext.Provider>
      ) : newOpen ? (
        <NewSession
          key={`${newMachine ?? "any"}:${newFolder ?? "any"}`}
          machines={m.machines.filter((x) => sockets.has(x.id))}
          sessions={m.sessions}
          initialMachine={newMachine}
          initialFolder={newFolder}
          sockets={sockets}
          connected={m.connected}
          onMenu={toggleMenu}
          onStarted={(id, machine, tryGroup) => {
            setNewOpen(false);
            setSelected(id);
            setSelectedMachine(machine);
            refresh(machine);
            if (tryGroup) setTries({ machine, group: tryGroup });
          }}
        />
      ) : tries && sockets.get(tries.machine) ? (
        <TriesView
          key={`${tries.machine}:${tries.group}`}
          machine={tries.machine}
          group={tries.group}
          sessions={m.sessions}
          onMenu={toggleMenu}
          onOpen={(id, p) => {
            if (p) choosePanel(p);
            open(id, null, tries.machine);
          }}
        />
      ) : routinesOpen ? (
        <RoutinesApiContext.Provider value={routinesApi}>
          <AgentNameContext.Provider value={agentFor(routinesMachine)}>
            <RoutinesView
              key={routinesMachine}
              socket={sockets.get(routinesMachine)!}
              sessions={routinesSessions}
              folders={routinesFolders}
              machines={m.machines.filter((x) => sockets.has(x.id))}
              machine={routinesMachine}
              onMachine={setRoutinesPick}
              onOpen={(id) => open(id, null, routinesMachine)}
              onMenu={toggleMenu}
            />
          </AgentNameContext.Provider>
        </RoutinesApiContext.Provider>
      ) : usageOpen ? (
        <UsageView
          sessions={sessions}
          machines={[...sockets.keys()].filter((id) => shownMachine === "all" || id === shownMachine)}
          onOpen={(id) => open(id)}
          onMenu={toggleMenu}
        />
      ) : selected && !sockets.get(selectedMachine) ? (
        <main className="convo">
          <MenuButton onClick={toggleMenu} floating />
          <div className="empty">
            <div>
              <Server size={28} strokeWidth={1.5} aria-hidden="true" />
              <h1>{names.get(selectedMachine) ?? "That machine"} isn't reachable</h1>
              <p>{m.machines.find((x) => x.id === selectedMachine)?.error ?? "It may be switched off, or no longer paired."} Clod keeps trying.</p>
            </div>
          </div>
        </main>
      ) : selected ? (
        <AgentNameContext.Provider value={agentFor(selectedMachine)}>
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
            machineName={multi ? names.get(selectedMachine) : undefined}
            renameRequest={renameAsk?.id === selected && Date.now() - renameAsk.at < 3000 ? renameAsk.at : 0}
            onRenamed={() => refresh(selectedMachine)}
          />
        </AgentNameContext.Provider>
      ) : (
        <main className="convo">
          <MenuButton onClick={toggleMenu} floating />
          <div className="empty">
            <div>
              <span className="orb big" aria-hidden="true" style={{ display: "inline-block" }} />
              <h1>Pick up where you left off</h1>
              <p className="home-wide">Choose a session on the left, or start a new one.</p>
              <p className="home-phone">Open one of your sessions, or start a new one.</p>
              <div className="home-acts">
                <button className="btn" onClick={() => setMenuOpen(true)}>
                  <Menu size={16} strokeWidth={1.75} aria-hidden="true" />
                  Sessions
                </button>
                <button className="btn primary" onClick={() => startNew(null, shownMachine === "all" ? null : shownMachine)}>
                  <SquarePen size={16} strokeWidth={1.75} aria-hidden="true" />
                  New session
                </button>
              </div>
              <dl className="home-keys">
                <div>
                  <dt>New session</dt>
                  <dd>{keys("newSession").map((k) => <kbd key={k}>{k}</kbd>)}</dd>
                </div>
                <div>
                  <dt>Find anything</dt>
                  <dd>{keys("palette").map((k) => <kbd key={k}>{k}</kbd>)}</dd>
                </div>
              </dl>
            </div>
          </div>
        </main>
      )}
      </Boundary>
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
          ago={ago}
        />
      )}
      {helpOpen && <ShortcutsDialog onClose={closeHelp} />}
      {rowActs && !rowActs.at && (
        <ActionSheet title={rowActs.row.title} subtitle={folderName(rowActs.row.cwd)} onClose={closeRowSheet} actions={rowActions(rowActs.row)} />
      )}
      {settingsSection !== null && (
        <Settings
          section={settingsSection}
          onSection={setSettingsSection}
          onClose={closeSettings}
          machines={m.machines}
          reloadMachines={m.reloadMachines}
          signOut={signOut}
          openView={openView}
          initialMachine={settingsMachine ?? (shownMachine === "all" ? LOCAL : shownMachine)}
        />
      )}
      <TooltipLayer />
      <Tips agent={agentNamesOf(m.machines)} quiet={settingsSection !== null || paletteOpen || helpOpen} />
      <Toaster />
    </div>
  );
}

// Up and Down move between sessions and folders in the sidebar, Home and End jump to the
// ends (polish #17). Tab still reaches the row buttons as before.
function arrowThroughList(e: React.KeyboardEvent<HTMLElement>) {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key) || e.altKey || e.ctrlKey || e.metaKey) return;
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>(".row, .folder-toggle, .sb-group.fold, .folder-more")].filter((el) => el.offsetParent);
  const at = items.indexOf(document.activeElement as HTMLElement);
  if (at < 0 && !(document.activeElement as HTMLElement | null)?.closest(".row-acts, .folder-head")) return;
  e.preventDefault();
  const from = at >= 0 ? at : items.findIndex((el) => el.closest(".row-wrap, .folder-head")?.contains(document.activeElement));
  const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : Math.min(items.length - 1, Math.max(0, from + (e.key === "ArrowDown" ? 1 : -1)));
  items[next]?.focus();
  items[next]?.scrollIntoView({ block: "nearest" });
}

function SessionRow({
  s,
  active,
  onOpen,
  onSettle,
  onPin,
  onMore,
  inFolder,
  homeRow,
  folderLabel,
  machineName,
}: {
  s: Row;
  active: boolean;
  onOpen: (id: string) => void;
  onSettle: (s: Row) => Promise<unknown>;
  onPin?: (s: Row) => void;
  /** The row's actions: a sheet on touch screens; with a point, a menu there (right-click, Shift+F10). */
  onMore?: (s: Row, at?: { x: number; y: number }) => void;
  inFolder?: boolean;
  /** A home session at the top of its machine, outside any folder. */
  homeRow?: boolean;
  /** In "Other folders" and a folded machine: which folder the session is in. */
  folderLabel?: string;
  /** Shown when the list mixes machines. */
  machineName?: string;
}) {
  const state: State | null = stateOf(s.status, s.live);
  const branch = s.gitBranch && s.gitBranch !== "HEAD" ? s.gitBranch : null;
  // An offline machine's session: still listed, dimmed, with nothing to do but open it.
  if (s.offline) {
    onPin = undefined;
    onMore = undefined;
  }
  const when = s.offline ? (
    <span className="offline-tag" title={`Its machine is offline. Last active ${ago(s.lastModified)}.`}>
      <CloudOff size={11} strokeWidth={1.75} aria-hidden="true" />
      Offline
    </span>
  ) : state ? (
    <StatusLabel state={state} />
  ) : (
    <span className="time">{ago(s.lastModified)}</span>
  );
  const SettleIcon = s.archived ? ArchiveRestore : Archive;
  // The row slides away before it moves lists (polish #10); it comes back if that fails.
  const [leaving, setLeaving] = useState(false);
  const settleRow = () => {
    setLeaving(true);
    setTimeout(() => onSettle(s).catch(() => setLeaving(false)), 160);
  };
  const pinButton = onPin && !s.archived && (
    <button className="row-act icon" aria-label={s.pinnedAt ? "Unpin" : "Pin to the top"} title={s.pinnedAt ? "Unpin" : "Pin to the top"} onClick={() => onPin(s)}>
      {s.pinnedAt ? <PinOff size={13} strokeWidth={1.75} aria-hidden="true" /> : <Pin size={13} strokeWidth={1.75} aria-hidden="true" />}
    </button>
  );
  // Touch screens have no hover, so the pin and settle buttons live in a sheet: hold the
  // row, or tap its ⋯ button.
  const hold = useLongPress(() => onMore?.(s));
  // Right-click, Shift+F10 or the Menu key: the same actions as a menu by the row.
  const menuKeys = onMore && {
    ...hold,
    onContextMenu: (e: React.MouseEvent<HTMLElement>) => {
      e.preventDefault();
      if (isTouch()) return;
      const r = e.currentTarget.getBoundingClientRect();
      const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      onMore(s, inside && (e.clientX || e.clientY) ? { x: e.clientX, y: e.clientY } : { x: r.left + 12, y: r.bottom });
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
      if (!((e.shiftKey && e.key === "F10") || e.key === "ContextMenu")) return;
      e.preventDefault();
      const r = e.currentTarget.getBoundingClientRect();
      onMore(s, { x: r.left + 12, y: r.bottom });
    },
  };
  const more = onMore && (
    <button className="row-more" aria-label={`Actions for ${s.title}`} onClick={() => onMore(s)}>
      <MoreHorizontal size={16} strokeWidth={1.75} aria-hidden="true" />
    </button>
  );
  if (inFolder) {
    return (
      <div className={`row-wrap in-folder ${homeRow ? "home-row" : ""} ${s.status === "running" && !active ? "recede" : ""} ${leaving ? "leaving" : ""} ${s.offline ? "is-offline" : ""}`}>
        <button className={`row ${active ? "active" : ""}`} aria-current={active ? "page" : undefined} onClick={() => onOpen(s.sessionId)} aria-keyshortcuts={onMore ? "Shift+F10" : undefined} {...menuKeys}>
          {homeRow && <House className="home-row-ic" size={14} strokeWidth={1.75} aria-hidden="true" />}
          <span className="title">{s.title}</span>
          <span className="l3">
            {when}
            {folderLabel && <span className="row-folder">{folderLabel}</span>}
            {s.worktree ? (
              <WorktreeRowTag tag={s.worktree} />
            ) : (
              branch && (
                <span className="branch">
                  <GitBranch size={11} strokeWidth={1.75} aria-hidden="true" />
                  {branch}
                </span>
              )
            )}
            {s.home && (
              <span className="home-tag" title="Runs in another app. Clod shows it but won't open it.">
                <House size={11} strokeWidth={1.75} aria-hidden="true" />
                home session
              </span>
            )}
          </span>
        </button>
        <span className="row-acts">
          {pinButton}
          {!state && !s.offline && (
            <button className="row-act" title="Settle: move to the Settled list" onClick={settleRow}>
              <SettleIcon size={13} strokeWidth={1.75} aria-hidden="true" />
              Settle
            </button>
          )}
        </span>
        {more}
      </div>
    );
  }
  return (
    <div className={`row-wrap ${s.status === "running" && !active ? "recede" : ""} ${leaving ? "leaving" : ""} ${s.offline ? "is-offline" : ""}`}>
      <button className={`row ${active ? "active" : ""}`} aria-current={active ? "page" : undefined} onClick={() => onOpen(s.sessionId)} aria-keyshortcuts={onMore ? "Shift+F10" : undefined} {...menuKeys}>
        <span className="l1">
          <FolderIcon cwd={s.cwd} machine={s.machine} size={14} />
          <span className="folder" title={s.cwd ?? undefined}>
            {folderName(s.cwd)}
          </span>
          {machineName && <span className="machine-tag">{machineName}</span>}
          <span className="right">{when}</span>
        </span>
        <span className="title">{s.title}</span>
        {(branch || s.worktree || s.maybeOpenElsewhere || s.home) && (
          <span className="l3">
            {s.worktree ? (
              <WorktreeRowTag tag={s.worktree} />
            ) : (
              branch && (
                <span className="branch">
                  <GitBranch size={11} strokeWidth={1.75} aria-hidden="true" />
                  {branch}
                </span>
              )
            )}
            {s.home ? (
              <span className="elsewhere home-tag" title="Runs in another app. Clod shows it but won't open it.">
                <House size={11} strokeWidth={1.75} aria-hidden="true" />
                home session
              </span>
            ) : (
              s.maybeOpenElsewhere && !s.live && <span className="elsewhere">maybe open in a terminal</span>
            )}
          </span>
        )}
      </button>
      <span className="row-acts">
        {pinButton}
        {!state && !s.pinnedAt && !s.offline && (
          <button className="row-act" title={s.archived ? "Bring back" : "Settle: move to the Settled list"} onClick={settleRow}>
            <SettleIcon size={13} strokeWidth={1.75} aria-hidden="true" />
            {s.archived ? "Restore" : "Settle"}
          </button>
        )}
      </span>
      {more}
    </div>
  );
}
