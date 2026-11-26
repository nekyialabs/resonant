import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowUp, FolderPlus, LoaderCircle, Monitor, ShieldCheck } from "lucide-react";
import { LOCAL, type MachineInfo, type Socket } from "../api";
import type { Row } from "../machines";
import { folderName, monogram } from "../folders";
import { MenuButton } from "./MenuButton";
import { ModelPicker, saveSettings, useSessionSettings } from "./ModelPicker";

interface Props {
  /** The machines a session can start on: this one and the paired ones that are online. */
  machines: MachineInfo[];
  sessions: Row[];
  initialMachine: string | null;
  initialFolder: string | null;
  sockets: ReadonlyMap<string, Socket>;
  connected: Record<string, boolean>;
  onStarted: (id: string, machine: string) => void;
  onMenu: () => void;
}

/**
 * A blank conversation: the question and the composer sit in the middle of the pane, and the
 * folder is picked inside the question. Sending starts the session and opens it.
 */
export function NewSession({ machines, sessions, initialMachine, initialFolder, sockets, connected: online, onStarted, onMenu }: Props) {
  const [machine, setMachine] = useState(() => machines.find((x) => x.id === initialMachine)?.id ?? LOCAL);
  // Folders already used on that machine, newest first.
  const folders = useMemo(
    () => [...new Set(sessions.filter((s) => s.machine === machine && s.cwd).sort((a, b) => b.lastModified - a.lastModified).map((s) => s.cwd!))],
    [sessions, machine],
  );
  const socket = sockets.get(machine);
  const connected = Boolean(socket && online[machine]);
  const [cwd, setCwd] = useState(initialFolder ?? folders[0] ?? "");
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const ref = useRef(`new-${Math.random().toString(36).slice(2)}`);
  const textarea = useRef<HTMLTextAreaElement>(null);
  // The last pick for a new session, carried over to the session it starts.
  const [settings, setSettings] = useSessionSettings("new");

  useEffect(
    () =>
      socket?.on((msg) => {
        if (msg.type === "session_started" && msg.clientRef === ref.current) {
          saveSettings(msg.sessionId, settings);
          onStarted(msg.sessionId, machine);
        }
        if (msg.type === "error" && msg.clientRef === ref.current) {
          setError(msg.message);
          setBusy(false);
        }
      }),
    [socket, onStarted, settings, machine],
  );

  const ready = Boolean(cwd.trim() && text.trim() && connected && !busy);
  const start = () => {
    if (!ready) return;
    setBusy(true);
    setError("");
    socket?.send({ type: "start", clientRef: ref.current, cwd: cwd.trim(), text, settings });
  };

  return (
    <section className="convo">
      <MenuButton onClick={onMenu} floating />
      <div className="hero">
        <div className="hero-stack">
          <h1 className="hero-title">
            {cwd ? (
              <>
                What should we build in{" "}
                <FolderPicker folders={folders} value={cwd} onChange={(f) => (setCwd(f), textarea.current?.focus())} />?
              </>
            ) : (
              <>
                <FolderPicker folders={folders} value="" onChange={(f) => (setCwd(f), textarea.current?.focus())} /> to start
              </>
            )}
          </h1>
          <form
            className="composer"
            onSubmit={(e) => {
              e.preventDefault();
              start();
            }}
          >
            <label>
              <span className="sr-only">First message</span>
              <textarea
                ref={textarea}
                rows={3}
                autoFocus
                value={text}
                placeholder="Describe what you want Claude to do"
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    start();
                  }
                }}
              />
            </label>
            <div className="bar">
              <ModelPicker settings={settings} onChange={setSettings} machine={machine} />
              <span className="chip-model" title="Claude asks before editing files or running commands">
                <ShieldCheck size={14} strokeWidth={1.75} aria-hidden="true" />
                Asks before acting
              </span>
              <span className="push">
                <button
                  className="btn send"
                  aria-label={busy ? "Starting…" : connected ? "Start session" : "Connecting…"}
                  title={busy ? "Starting…" : connected ? (cwd ? "Start session" : "Pick a folder first") : "Connecting…"}
                  disabled={!ready}
                >
                  {busy || !connected ? (
                    <LoaderCircle className="spin" size={16} strokeWidth={2} aria-hidden="true" />
                  ) : (
                    <ArrowUp size={16} strokeWidth={2} aria-hidden="true" />
                  )}
                </button>
              </span>
            </div>
          </form>
          {(cwd || machines.length > 1) && (
            <p className="hero-path">
              {machines.length > 1 && (
                <label className="hero-machine">
                  <span className="sr-only">Machine</span>
                  <Monitor size={12} strokeWidth={1.75} aria-hidden="true" />
                  <select
                    value={machine}
                    disabled={busy}
                    onChange={(e) => {
                      setMachine(e.target.value);
                      setCwd("");
                    }}
                  >
                    {machines.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name || "This computer"}
                        {x.local ? " (this one)" : ""}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {cwd && (
                <span className="heading-dir" title={cwd}>
                  {`\u200e${cwd}\u200e`}
                </span>
              )}
            </p>
          )}
          {error && <p className="banner error hero-error">{error}</p>}
        </div>
      </div>
    </section>
  );
}

/** The folder name inside the question: click to pick another known folder or paste a path. */
function FolderPicker({ folders, value, onChange }: { folders: string[]; value: string; onChange: (folder: string) => void }) {
  const [open, setOpen] = useState(false);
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
    const rows = list.map((f) => ({ value: f, typed: false }));
    if (looksLikePath && !folders.includes(q)) rows.push({ value: q, typed: true });
    return rows;
  }, [folders, q, looksLikePath]);

  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    if (!open) return;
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
      {open && (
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
                if (options[active]) pick(options[active].value);
              } else if (e.key === "Escape") {
                e.preventDefault();
                setOpen(false);
                button.current?.focus();
              }
            }}
          />
          <span className="folder-list" role="listbox" id={`${ids}-list`} aria-label="Folders">
            {options.map((o, i) => (
              <span
                key={o.value + o.typed}
                id={`${ids}-${i}`}
                role="option"
                aria-selected={i === active}
                className={`folder-opt ${o.value === value ? "current" : ""}`}
                onPointerMove={() => setActive(i)}
                onClick={() => pick(o.value)}
              >
                {o.typed ? (
                  <FolderPlus className="folder-opt-ic" size={16} strokeWidth={1.75} aria-hidden="true" />
                ) : (
                  <span className="mono-badge" aria-hidden="true">
                    {monogram(o.value)}
                  </span>
                )}
                <span className="folder-opt-name">{o.typed ? "Use this folder" : folderName(o.value)}</span>
                <span className="folder-opt-path">{o.value}</span>
              </span>
            ))}
            {!options.length && <span className="folder-none">No folder matches. Paste its full path to use it.</span>}
          </span>
        </span>
      )}
    </span>
  );
}
