import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronLeft, CornerDownLeft, Folder, FolderOpen, FolderPlus, GitBranch, Link2, LoaderCircle, Monitor, ShieldAlert, X } from "lucide-react";
import { LOCAL, apiFor, type FolderListing, type MachineInfo, type Socket } from "../api";
import type { AgentTypeInfo, SlashCommandInfo } from "../../../server/protocol";
import type { Row } from "../machines";
import { folderName } from "../folders";
import { MenuButton } from "./MenuButton";
import { saveSettings, useModels, useSessionSettings } from "./ModelPicker";
import { Composer, readDraft, type SendRequest } from "./Composer";
import { forgetPromptLink, peekPromptLink } from "../promptLink";
import { FolderIcon } from "./FolderIcon";
import { Select } from "./ui/Select";
import { deviceKind } from "../mobile";
import { AgentNameContext, agentNameOf } from "../agent";
import { HERE, WorkspaceOptions, WorkspaceSelect, startLabel, worktreeAsk, type Workspace } from "./Worktrees";

interface Props {
  /** The machines a session can start on: this one and the paired ones that are online. */
  machines: MachineInfo[];
  sessions: Row[];
  initialMachine: string | null;
  initialFolder: string | null;
  sockets: ReadonlyMap<string, Socket>;
  connected: Record<string, boolean>;
  /** With tryGroup when several tries started: the page shows them side by side. */
  onStarted: (id: string, machine: string, tryGroup?: string) => void;
  onMenu: () => void;
}

/**
 * A blank conversation: the question and the composer sit in the middle of the pane, and the
 * folder is picked inside the question. Sending starts the session and opens it.
 */
export function NewSession({ machines, sessions, initialMachine, initialFolder, sockets, connected: online, onStarted, onMenu }: Props) {
  // A prompt link the page opened with: its words go in the box, for you to read and send.
  const [linked, setLinked] = useState(() => peekPromptLink());
  const link = linked?.ok ? linked.prompt : null;
  const [earlier] = useState(() => (link ? readDraft("new") : ""));
  const [replace, setReplace] = useState(() => (link ? { text: link.text, at: Date.now() } : null));
  useEffect(() => forgetPromptLink(), []);
  const [machine, setMachine] = useState(() => machines.find((x) => x.id === (link?.machine ?? initialMachine))?.id ?? LOCAL);
  // Folders already used on that machine, newest first. A worktree counts as its repository: its
  // folder is short-lived (and may be gone), and a new session there would need "New worktree" anyway.
  const folders = useMemo(
    () => [...new Set(sessions.filter((s) => s.machine === machine && s.cwd).sort((a, b) => b.lastModified - a.lastModified).map((s) => s.worktree?.main ?? s.cwd!))],
    [sessions, machine],
  );
  const socket = sockets.get(machine);
  const connected = Boolean(socket && online[machine]);
  const [cwd, setCwd] = useState(link?.folder ?? initialFolder ?? folders[0] ?? "");
  // Opened straight from an address (a prompt link, or #new after a reload), the session list
  // may come in after this page: take the latest folder then.
  useEffect(() => {
    if (!cwd && folders[0]) setCwd(folders[0]);
    // Only when the list arrives; picking a folder never empties it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folders[0]]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const ref = useRef(`new-${Math.random().toString(36).slice(2)}`);
  // The last pick for a new session, carried over to the session it starts.
  const [settings, setSettings] = useSessionSettings("new");
  // The mode a new session gets when none is picked here: Settings › Defaults on that machine.
  const models = useModels(machine);
  const defaultMode = models?.defaults.mode ?? "default";
  // In this folder as it is, or in a new git worktree (one, or one per try).
  const [workspace, setWorkspace] = useState<Workspace>(HERE);
  const focusBox = () => document.querySelector<HTMLTextAreaElement>(".hero .composer textarea")?.focus();

  // The chosen folder's git branch, from the machine it's on.
  const [branch, setBranch] = useState<string | null>(null);
  useEffect(() => {
    setBranch(null);
    setWorkspace((w) => (w.kind === "here" ? w : HERE));
    const folder = cwd.trim();
    if (!folder) return;
    let cancelled = false;
    apiFor(machine)
      .folder(folder)
      .then((f) => !cancelled && setBranch(f.branch))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [cwd, machine]);

  useEffect(
    () =>
      socket?.on((msg) => {
        if (msg.type === "session_started" && msg.clientRef === ref.current) {
          saveSettings(msg.sessionId, settings);
          onStarted(msg.sessionId, machine, msg.tryGroup);
        }
        if (msg.type === "error" && msg.clientRef === ref.current) {
          setError(msg.message);
          setBusy(false);
        }
      }),
    [socket, onStarted, settings, machine],
  );

  // A folder with its own hooks or MCP servers that nobody trusted yet: ask before they run.
  const [untrusted, setUntrusted] = useState<{ cwd: string; found: string[] } | null>(null);
  const [trusting, setTrusting] = useState(false);
  useEffect(() => {
    setUntrusted(null);
    const folder = cwd.trim();
    if (!folder) return;
    let cancelled = false;
    apiFor(machine)
      .folderTrust(folder)
      .then((t) => !cancelled && setUntrusted(t.trusted ? null : { cwd: folder, found: t.found }))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [cwd, machine]);
  const trust = () => {
    if (!untrusted) return;
    setTrusting(true);
    apiFor(machine)
      .trustFolder(untrusted.cwd)
      .then(() => {
        setUntrusted(null);
        setCommands(null);
        commandsFor.current = null;
        focusBox();
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setTrusting(false));
  };

  // "/" commands for the chosen folder, fetched when the menu first opens.
  const [commands, setCommands] = useState<SlashCommandInfo[] | null>(null);
  const [agents, setAgents] = useState<AgentTypeInfo[]>([]);
  const commandsFor = useRef<string | null>(null);
  useEffect(() => {
    setCommands(null);
    setAgents([]);
    commandsFor.current = null;
  }, [cwd, machine]);
  const wantCommands = () => {
    const folder = cwd.trim();
    if (!folder || commandsFor.current === folder) return;
    commandsFor.current = folder;
    apiFor(machine)
      .folderCommands(folder)
      .then((r) => {
        if (commandsFor.current !== folder) return;
        setCommands(r.commands);
        setAgents(r.agents ?? []);
      })
      .catch(() => commandsFor.current === folder && setCommands([]));
  };

  const start = (req: SendRequest) => {
    if (!socket || !cwd.trim() || !connected || busy) return false;
    setBusy(true);
    setError("");
    socket.send({
      type: "start",
      clientRef: ref.current,
      cwd: cwd.trim(),
      text: req.text,
      settings,
      attachments: req.attachments.length ? req.attachments : undefined,
      worktree: branch ? worktreeAsk(workspace, models) : undefined,
      device: deviceKind(),
    });
    return true;
  };

  return (
    <main className="convo">
      <MenuButton onClick={onMenu} floating />
      <div className="hero">
        <div className="hero-stack">
          <h1 className="hero-title">
            {cwd ? (
              <>
                What should we build in{" "}
                <FolderPicker folders={folders} value={cwd} machine={machine} onChange={(f) => (setCwd(f), focusBox())} />?
              </>
            ) : (
              <>
                <FolderPicker folders={folders} value="" machine={machine} onChange={(f) => (setCwd(f), focusBox())} /> to start
              </>
            )}
          </h1>
          {linked && (
            <div className={`linked-prompt ${linked.ok ? "" : "failed"}`} role="status">
              <Link2 size={16} strokeWidth={1.75} aria-hidden="true" />
              <div className="linked-body">
                {linked.ok ? (
                  <>
                    <b>Prompt from a link.</b> Read it before you start: nothing is sent until you do.
                    {linked.prompt.hidden > 0 && (
                      <span className="linked-warn">
                        Resonant took out {linked.prompt.hidden} hidden {linked.prompt.hidden === 1 ? "character" : "characters"}. Hidden characters can carry
                        instructions you can't see, so read it closely.
                      </span>
                    )}
                    {(earlier.trim() || linked.prompt.text) && (
                      <div className="linked-actions">
                        {earlier.trim() && earlier.trim() !== linked.prompt.text && (
                          <button type="button" className="btn xs" onClick={() => (setReplace({ text: earlier, at: Date.now() }), setLinked(null))}>
                            Bring back my earlier draft
                          </button>
                        )}
                        <button type="button" className="btn xs muted" onClick={() => (setReplace({ text: "", at: Date.now() }), setLinked(null))}>
                          Clear it
                        </button>
                      </div>
                    )}
                  </>
                ) : (
                  <span className="linked-warn">{linked.error}</span>
                )}
              </div>
              <button type="button" className="btn icon xs muted" aria-label="Dismiss" title="Dismiss" onClick={() => setLinked(null)}>
                <X size={14} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </div>
          )}
          <AgentNameContext.Provider value={agentNameOf(machines, machine)}>
            <Composer
              replace={replace}
              draftKey="new"
              machine={machine}
              cwd={cwd.trim() || null}
              label="First message"
              placeholder={`Describe what you want ${agentNameOf(machines, machine)} to do`}
              rows={3}
              autoFocus
              connected={connected}
              blocked={!cwd.trim() ? "Pick a folder first" : untrusted ? "Trust this folder first" : null}
              starting={busy}
              commands={commands}
              agents={agents}
              onWantCommands={wantCommands}
              settings={settings}
              onSettings={setSettings}
              mode={settings.mode ?? defaultMode}
              onMode={(m) => setSettings({ ...settings, mode: m === defaultMode ? undefined : m })}
              onSend={start}
              sendLabel={branch ? startLabel(workspace) : "Start session"}
            />
            {branch && <WorkspaceOptions value={workspace} onChange={setWorkspace} settings={settings} machine={machine} base={branch} />}
          </AgentNameContext.Provider>
          {(cwd || machines.length > 1) && (
            <p className="hero-path">
              {machines.length > 1 && (
                <Select
                  variant="bare"
                  className="hero-machine-select"
                  label="Machine"
                  icon={<Monitor size={12} strokeWidth={1.75} aria-hidden="true" />}
                  value={machine}
                  disabled={busy}
                  onChange={(v) => {
                    setMachine(v);
                    setCwd("");
                  }}
                  options={machines.map((x) => ({ value: x.id, label: x.name || "This computer", sub: x.local ? "this one" : undefined }))}
                />
              )}
              {cwd && (
                <span className="heading-dir" title={cwd}>
                  {`\u200e${cwd}\u200e`}
                </span>
              )}
              {cwd && branch && (
                <span className="heading-branch hero-branch" title="Git branch">
                  <GitBranch size={11} strokeWidth={1.75} aria-hidden="true" />
                  {branch}
                </span>
              )}
              {cwd && branch && <WorkspaceSelect value={workspace} onChange={setWorkspace} disabled={busy} />}
            </p>
          )}
          {untrusted && <TrustCard cwd={untrusted.cwd} found={untrusted.found} busy={trusting} onTrust={trust} />}
          {error && <p className="banner error hero-error">{error}</p>}
        </div>
      </div>
    </main>
  );
}

/** Before a session opens in a folder that brings its own hooks or MCP servers, the way a terminal asks. */
function TrustCard({ cwd, found, busy, onTrust }: { cwd: string; found: string[]; busy: boolean; onTrust: () => void }) {
  const shown = found.map((f) => (f.startsWith(cwd) ? f.slice(cwd.length).replace(/^[\\/]/, "") : f));
  return (
    <div className="trust-card" role="alert">
      <ShieldAlert className="trust-ic" size={18} strokeWidth={1.75} aria-hidden="true" />
      <div className="trust-body">
        <p className="trust-title">Do you trust the files in {folderName(cwd)}?</p>
        <p className="trust-text">
          Its Claude Code setup (hooks and MCP servers) can start programs on this computer as soon as a session opens. Only start here if you
          know where these files came from.
        </p>
        <ul className="trust-files">
          {shown.map((f) => (
            <li key={f}>
              <code>{f}</code>
            </li>
          ))}
        </ul>
        <div className="trust-actions">
          <button type="button" className="btn sm primary" disabled={busy} onClick={onTrust}>
            {busy && <LoaderCircle className="spin" size={14} strokeWidth={1.75} aria-hidden="true" />}
            Trust this folder
          </button>
          <span className="trust-hint">Or pick another folder above.</span>
        </div>
      </div>
    </div>
  );
}

/**
 * The folder name inside the question: click to pick a known folder, paste a path, or
 * browse the machine's folders one level at a time.
 */
function FolderPicker({ folders, value, machine, onChange }: { folders: string[]; value: string; machine: string; onChange: (folder: string) => void }) {
  const [open, setOpen] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const wrap = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const ids = useId();

  const q = query.trim();
  const looksLikePath = /[\\/]/.test(q) || /^[a-z]:/i.test(q);
  const options = useMemo(() => {
    const needle = q.toLowerCase();
    const list = folders.filter((f) => !needle || f.toLowerCase().includes(needle));
    const rows: { value: string; kind: "known" | "typed" | "browse" }[] = list.map((f) => ({ value: f, kind: "known" }));
    if (looksLikePath && !folders.includes(q)) rows.push({ value: q, kind: "typed" });
    rows.push({ value: "", kind: "browse" });
    return rows;
  }, [folders, q, looksLikePath]);

  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    if (!open) return setBrowsing(false);
    const away = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  const pick = (folder: string) => {
    onChange(folder);
    setOpen(false);
    setQuery("");
  };
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };

  return (
    <span className="folder-pick" ref={wrap}>
      <button
        ref={button}
        type="button"
        className="folder-pick-btn"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={value || undefined}
        onClick={() => setOpen(!open)}
      >
        {value ? folderName(value) : "Choose a folder"}
      </button>
      {open && browsing && (
        <FolderBrowser machine={machine} start={value || null} onPick={pick} onBack={() => setBrowsing(false)} onClose={close} />
      )}
      {open && !browsing && (
        <span className="folder-pop" role="dialog" aria-label="Choose a folder">
          <input
            className="folder-search"
            autoFocus
            value={query}
            placeholder="Search folders, or paste a path"
            role="combobox"
            aria-expanded="true"
            aria-controls={`${ids}-list`}
            aria-activedescendant={options[active] ? `${ids}-${active}` : undefined}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((i) => Math.min(i + 1, options.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((i) => Math.max(i - 1, 0));
              } else if (e.key === "Enter") {
                e.preventDefault();
                const o = options[active];
                if (o?.kind === "browse") setBrowsing(true);
                else if (o) pick(o.value);
              } else if (e.key === "Escape") {
                e.preventDefault();
                close();
              }
            }}
          />
          <span className="folder-list" role="listbox" id={`${ids}-list`} aria-label="Folders">
            {options.map((o, i) => (
              <span
                key={o.kind + o.value}
                id={`${ids}-${i}`}
                role="option"
                aria-selected={i === active}
                className={`folder-opt ${o.kind} ${o.kind === "known" && o.value === value ? "current" : ""}`}
                onPointerMove={() => setActive(i)}
                onClick={() => (o.kind === "browse" ? setBrowsing(true) : pick(o.value))}
              >
                {o.kind === "typed" ? (
                  <FolderPlus className="folder-opt-ic" size={16} strokeWidth={1.75} aria-hidden="true" />
                ) : o.kind === "browse" ? (
                  <FolderOpen className="folder-opt-ic" size={16} strokeWidth={1.75} aria-hidden="true" />
                ) : (
                  <FolderIcon cwd={o.value} machine={machine} />
                )}
                <span className="folder-opt-name">{o.kind === "typed" ? "Use this folder" : o.kind === "browse" ? "Browse folders…" : folderName(o.value)}</span>
                {o.kind !== "browse" && <span className="folder-opt-path">{o.value}</span>}
              </span>
            ))}
          </span>
        </span>
      )}
    </span>
  );
}

/** One folder's subfolders: open one to go in, go up, or use the folder shown. */
function FolderBrowser({
  machine,
  start,
  onPick,
  onBack,
  onClose,
}: {
  machine: string;
  start: string | null;
  onPick: (folder: string) => void;
  onBack: () => void;
  onClose: () => void;
}) {
  // Open on the chosen folder's parent, so its neighbours show.
  const [at, setAt] = useState<string | null>(() => (start ? parentOf(start) : null));
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("");
  const [active, setActive] = useState(0);
  const ids = useId();

  useEffect(() => {
    let cancelled = false;
    setError("");
    apiFor(machine)
      .folder(at ?? undefined)
      .then((l) => {
        if (cancelled) return;
        setListing(l);
        setFilter("");
        setActive(0);
      })
      .catch((err) => {
        if (cancelled) return;
        // A folder that's gone: start from home instead.
        if (at) setAt(null);
        else setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [at, machine]);

  const shown = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    const dirs = listing?.dirs ?? [];
    return needle ? dirs.filter((d) => d.toLowerCase().includes(needle)) : dirs.filter((d) => !d.startsWith("."));
  }, [listing, filter]);
  const join = (name: string) => (listing ? listing.path.replace(/[\\/]+$/, "") + listing.sep + name : name);

  return (
    <span className="folder-pop folder-browser" role="dialog" aria-label="Browse folders">
      <span className="fb-head">
        <button
          type="button"
          className="btn icon xs muted"
          aria-label={listing?.parent ? "Up one folder" : "Back to the folder list"}
          title={listing?.parent ? "Up one folder" : "Back"}
          onClick={() => (listing?.parent ? setAt(listing.parent) : onBack())}
        >
          <ChevronLeft size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <span className="fb-path" title={listing?.path}>
          {listing ? `‎${listing.path}‎` : "Loading…"}
        </span>
        {listing?.branch && (
          <span className="heading-branch" title="Git branch">
            <GitBranch size={11} strokeWidth={1.75} aria-hidden="true" />
            {listing.branch}
          </span>
        )}
      </span>
      <input
        className="folder-search"
        autoFocus
        value={filter}
        placeholder="Filter, or type a folder name"
        role="combobox"
        aria-expanded="true"
        aria-controls={`${ids}-list`}
        aria-activedescendant={shown[active] ? `${ids}-${active}` : undefined}
        onChange={(e) => {
          setFilter(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((i) => Math.min(i + 1, shown.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((i) => Math.max(i - 1, 0));
          } else if (e.key === "Enter") {
            e.preventDefault();
            if (e.ctrlKey || e.metaKey) {
              if (listing) onPick(listing.path);
            } else if (shown[active]) setAt(join(shown[active]));
          } else if (e.key === "Backspace" && !filter && listing?.parent) {
            e.preventDefault();
            setAt(listing.parent);
          } else if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          }
        }}
      />
      <span className="folder-list" role="listbox" id={`${ids}-list`} aria-label="Folders inside">
        {!listing && !error && (
          <span className="folder-none">
            <LoaderCircle className="spin" size={14} strokeWidth={1.75} aria-hidden="true" /> Loading…
          </span>
        )}
        {error && <span className="folder-none">{error}</span>}
        {listing &&
          shown.map((d, i) => (
            <span
              key={d}
              id={`${ids}-${i}`}
              role="option"
              aria-selected={i === active}
              className="folder-opt fb-row"
              onPointerMove={() => setActive(i)}
              onClick={() => setAt(join(d))}
            >
              <Folder className="folder-ic" size={16} strokeWidth={1.75} aria-hidden="true" />
              <span className="folder-opt-name">{d}</span>
            </span>
          ))}
        {listing && !shown.length && <span className="folder-none">{filter ? "No folder matches." : "No folders inside."}</span>}
        {listing && listing.more > 0 && !filter && <span className="folder-none">{listing.more} more: type to filter.</span>}
      </span>
      <span className="fb-foot">
        <span className="fb-hint">
          <kbd>Enter</kbd> open · <kbd>Ctrl</kbd>
          <kbd>Enter</kbd> use
        </span>
        <button type="button" className="btn sm primary" disabled={!listing} onClick={() => listing && onPick(listing.path)}>
          <CornerDownLeft size={14} strokeWidth={1.75} aria-hidden="true" />
          Use {listing ? folderName(listing.path) : "this folder"}
        </button>
      </span>
    </span>
  );
}

/** The folder above a path: "C:\\AI" for "C:\\AI\\clod", "/" for "/home". */
function parentOf(p: string): string {
  const up = p.replace(/[\\/]+$/, "").replace(/[\\/][^\\/]*$/, "");
  if (/^[a-z]:$/i.test(up)) return `${up}\\`;
  return up || "/";
}
