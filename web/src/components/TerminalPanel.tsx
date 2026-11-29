import { useCallback, useEffect, useRef, useState } from "react";
import { Plus, RotateCcw, SquareTerminal, X } from "lucide-react";
import { Terminal as XTerm, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import { apiFor, LOCAL, terminalSocketUrl, type TerminalInfo, type TerminalState } from "../api";
import { isTouch } from "../mobile";
import { Empty } from "./ui/Empty";

// The side panel's Terminal tab: real shells in the session's folder, on the machine the session
// runs on. The shells live in that machine's Resonant (server/terminal.ts), so closing the tab, a
// reload or a phone going to sleep leaves them running; coming back replays the scrollback.
// Loaded on its own, so xterm.js only downloads when the tab is opened.

interface Props {
  sessionId: string;
  machine: string;
  /** "desk-pc", "VPS": for the messages that name where the shell runs. */
  machineName: string;
  cwd: string | null;
  /** The tab was just picked, so open a shell if the session has none. */
  startNow: boolean;
}

type Load = { state: TerminalState } | { error: string; old?: boolean } | null;

export default function TerminalPanel({ sessionId, machine, machineName, cwd, startNow }: Props) {
  const api = apiFor(machine);
  // For the start of a sentence: "This machine doesn't…".
  const MachineName = machineName.charAt(0).toUpperCase() + machineName.slice(1);
  const [load, setLoad] = useState<Load>(null);
  const [active, setActive] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState("");
  const started = useRef(false);
  const host = useRef<HTMLDivElement | null>(null);

  const refresh = useCallback(async () => {
    try {
      const state = await api.terminals(sessionId);
      setLoad({ state });
      setActive((a) => (a && state.terminals.some((t) => t.id === a) ? a : (state.terminals[state.terminals.length - 1]?.id ?? null)));
      return state;
    } catch (err) {
      const message = (err as Error).message;
      setLoad({ error: message, old: /\(404\)|Not found/i.test(message) });
      return null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [machine, sessionId]);

  const open = useCallback(async () => {
    setOpening(true);
    setOpenError("");
    try {
      const size = guessSize(host.current);
      const { terminal } = await api.openTerminal(sessionId, size, cwd);
      setLoad((l) => (l && "state" in l ? { state: { ...l.state, terminals: [...l.state.terminals, terminal] } } : l));
      setActive(terminal.id);
    } catch (err) {
      setOpenError((err as Error).message);
    } finally {
      setOpening(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [machine, sessionId, cwd]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Picked just now (the tab, Ctrl+`, the palette) and nothing open yet: open a shell.
  useEffect(() => {
    if (!startNow || started.current || !load || !("state" in load)) return;
    const { state } = load;
    if (state.available && state.allowed && state.terminals.length === 0) {
      started.current = true;
      void open();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startNow, load]);

  const close = async (t: TerminalInfo) => {
    await api.closeTerminal(t.id).catch(() => {});
    setLoad((l) => (l && "state" in l ? { state: { ...l.state, terminals: l.state.terminals.filter((x) => x.id !== t.id) } } : l));
    setActive((a) => (a === t.id ? null : a));
  };

  const onExit = useCallback((id: string, code: number) => {
    setLoad((l) => (l && "state" in l ? { state: { ...l.state, terminals: l.state.terminals.map((t) => (t.id === id ? { ...t, exitCode: code } : t)) } } : l));
  }, []);

  if (!load) return <div className="term-panel" ref={host} />;
  if ("error" in load) {
    return load.old ? (
      <Empty compact Icon={SquareTerminal} title="Update Resonant for a terminal">
        {MachineName}'s Resonant is older than the terminal. Update Resonant there to open shells on it from here.
      </Empty>
    ) : (
      <Empty compact Icon={SquareTerminal} title="Couldn't reach the terminal">
        {load.error}
      </Empty>
    );
  }
  const { state } = load;
  const settings = () => window.dispatchEvent(new CustomEvent("clod:settings", { detail: { section: "terminal", machine } }));
  if (!state.available) {
    return (
      <Empty compact Icon={SquareTerminal} title={`No terminal on ${machineName}`}>
        The part that runs shells (node-pty) didn't install there. Run <code>npm install</code> in Resonant's folder on {machineName}, then restart Resonant.
        <span className="term-why">{state.unavailable}</span>
      </Empty>
    );
  }
  if (!state.enabled) {
    return (
      <Empty
        compact
        Icon={SquareTerminal}
        title="The terminal is switched off"
        action={
          !state.viaPeer && (
            <button className="btn sm" onClick={settings}>
              Open Settings
            </button>
          )
        }
      >
        {state.viaPeer
          ? `Shells are switched off on ${machineName}. Someone signed in to ${machineName}'s own Resonant can switch them on in Settings › Terminal.`
          : `Shells are switched off on ${machineName}. Switch them on in Settings › Terminal.`}
      </Empty>
    );
  }
  if (!state.allowed) {
    return (
      <Empty compact Icon={SquareTerminal} title="Off for other machines">
        {MachineName} doesn't open shells for the Resonant you're signed in to. To allow it, sign in to {machineName}'s own Resonant and switch on Settings › Terminal ›
        Open from other machines.
      </Empty>
    );
  }

  const shells = state.terminals;
  const current = shells.find((t) => t.id === active) ?? null;
  return (
    <div className="term-panel" ref={host}>
      {/* A toolbar of toggle buttons, like the side panel's tabs: a tablist may hold only tabs,
          and each shell has its own Close button beside it. */}
      <div className="term-bar" role="toolbar" aria-label="Shells">
        {shells.map((t) => (
          <span key={t.id} className={`term-chip ${t.id === current?.id ? "on" : ""} ${t.exitCode !== null ? "ended" : ""}`}>
            <button aria-pressed={t.id === current?.id} className="term-chip-main" title={`${t.title} in ${t.cwd}`} onClick={() => setActive(t.id)}>
              <span className="term-dot" aria-hidden="true" />
              {t.title}
            </button>
            <button className="term-chip-x" aria-label={`Close ${t.title}`} title="Close this shell" onClick={() => void close(t)}>
              <X size={11} strokeWidth={2} aria-hidden="true" />
            </button>
          </span>
        ))}
        <button className="btn icon xs muted" aria-label="New shell" title="New shell" disabled={opening} onClick={() => void open()}>
          <Plus size={13} strokeWidth={2} aria-hidden="true" />
        </button>
        <span className="term-where" title={current?.cwd ?? cwd ?? undefined}>
          {folderOf(current?.cwd ?? cwd)}
          {machine !== LOCAL && <> · {machineName}</>}
        </span>
      </div>
      {current ? (
        <TermScreen key={current.id} machine={machine} terminal={current} onExit={onExit} onRestart={() => void close(current).then(open)} />
      ) : (
        <Empty
          compact
          Icon={SquareTerminal}
          title="No shell open"
          action={
            <button className="btn sm" data-busy={opening || undefined} onClick={() => void open()}>
              Open a shell
            </button>
          }
        >
          A shell in {folderOf(cwd) || "your home folder"}, on {machineName}. It keeps running when you close the page.
        </Empty>
      )}
      {openError && (
        <p className="term-error" role="alert">
          {openError}
        </p>
      )}
    </div>
  );
}

const folderOf = (p: string | null | undefined) =>
  p
    ? (p
        .replace(/[\\/]+$/, "")
        .split(/[\\/]/)
        .pop() ?? p)
    : "";

/** Columns and rows that should fit, before xterm has measured: about 8 by 17 pixels a cell. */
function guessSize(el: HTMLElement | null): { cols: number; rows: number } {
  const w = el?.clientWidth || 480;
  const h = (el?.clientHeight || 500) - 40;
  return { cols: Math.max(20, Math.floor((w - 16) / 7.8)), rows: Math.max(5, Math.floor(h / 17)) };
}

// ---- One shell's screen ----

function TermScreen({
  machine,
  terminal,
  onExit,
  onRestart,
}: {
  machine: string;
  terminal: TerminalInfo;
  onExit: (id: string, code: number) => void;
  onRestart: () => void;
}) {
  const box = useRef<HTMLDivElement | null>(null);
  const term = useRef<XTerm | null>(null);
  const ws = useRef<WebSocket | null>(null);
  const [connected, setConnected] = useState(true);
  const [exitCode, setExitCode] = useState<number | null>(terminal.exitCode);
  const [ctrl, setCtrl] = useState(false);
  const ctrlRef = useRef(false);
  ctrlRef.current = ctrl;
  const touch = isTouch();

  const send = useCallback((d: string) => {
    if (ws.current?.readyState === WebSocket.OPEN) ws.current.send(JSON.stringify({ t: "in", d }));
  }, []);

  useEffect(() => {
    const el = box.current!;
    const t = new XTerm({
      allowProposedApi: false,
      cursorBlink: true,
      fontFamily: cssVar("--mono") || "monospace",
      fontSize: touch ? 12 : 13,
      lineHeight: 1.2,
      scrollback: 5000,
      theme: xtermTheme(),
      macOptionIsMeta: true,
    });
    const fit = new FitAddon();
    t.loadAddon(fit);
    t.loadAddon(new WebLinksAddon((_e, uri) => window.open(uri, "_blank", "noopener,noreferrer")));
    t.open(el);
    term.current = t;
    const sendSize = () => {
      if (ws.current?.readyState === WebSocket.OPEN) ws.current.send(JSON.stringify({ t: "resize", cols: t.cols, rows: t.rows }));
    };
    const refit = () => {
      try {
        fit.fit();
      } catch {
        // hidden: nothing to measure
      }
    };
    refit();
    t.onResize(sendSize);

    // Typed keys go to the shell; with the key row's Ctrl armed, the next letter becomes Ctrl+letter.
    t.onData((d) => {
      if (ctrlRef.current && d.length === 1 && /[a-z@[\\\]^_ ]/i.test(d)) {
        d = String.fromCharCode(d.toUpperCase().charCodeAt(0) & 0x1f);
        setCtrl(false);
      }
      send(d);
    });

    // The socket, coming back after a drop with the scrollback replayed.
    let stopped = false;
    let retry = 0;
    let timer: number | undefined;
    const connect = () => {
      const sock = new WebSocket(terminalSocketUrl(machine, terminal.id));
      ws.current = sock;
      sock.onopen = () => {
        retry = 0;
        setConnected(true);
        refit();
        sendSize();
      };
      sock.onmessage = (ev) => {
        const msg = JSON.parse(String(ev.data)) as { t: string; d?: string; code?: number; exitCode?: number | null };
        if (msg.t === "out") t.write(msg.d ?? "");
        else if (msg.t === "reset") {
          t.reset();
          t.write(msg.d ?? "");
          setExitCode(msg.exitCode ?? null);
        } else if (msg.t === "exit") {
          setExitCode(msg.code ?? 0);
          onExit(terminal.id, msg.code ?? 0);
        }
      };
      sock.onclose = (ev) => {
        if (stopped) return;
        setConnected(false);
        // Closed on purpose (the shell went, or it was switched off): don't knock again.
        if (ev.code === 4404 || ev.code === 4403 || ev.code === 4401) return;
        timer = window.setTimeout(connect, Math.min(10_000, 500 * 2 ** retry++));
      };
    };
    connect();

    const ro = new ResizeObserver(() => refit());
    ro.observe(el);
    // Follow the page's theme.
    const mo = new MutationObserver(() => {
      t.options.theme = xtermTheme();
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    if (!touch) t.focus();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      ro.disconnect();
      mo.disconnect();
      ws.current?.close();
      t.dispose();
      term.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [machine, terminal.id]);

  const key = (d: string) => {
    send(d);
    term.current?.focus();
  };

  return (
    <>
      <div className="term-screen" ref={box} onClick={() => term.current?.focus()} />
      {!connected && exitCode === null && (
        <p className="term-status" role="status">
          Reconnecting…
        </p>
      )}
      {exitCode !== null && (
        <div className="term-ended" role="status">
          <span>The shell ended{exitCode ? ` (exit code ${exitCode})` : ""}.</span>
          <button className="btn xs" onClick={onRestart}>
            <RotateCcw size={12} strokeWidth={2} aria-hidden="true" />
            Start again
          </button>
        </div>
      )}
      {touch && exitCode === null && (
        // Keys a phone keyboard doesn't have. Pressing one keeps the keyboard up.
        <div className="term-keys" role="toolbar" aria-label="Terminal keys" onPointerDown={(e) => e.preventDefault()}>
          <button onClick={() => key("\x1b")}>Esc</button>
          <button onClick={() => key("\t")}>Tab</button>
          <button aria-pressed={ctrl} onClick={() => (setCtrl((c) => !c), term.current?.focus())}>
            Ctrl
          </button>
          <button aria-label="Left" onClick={() => key("\x1b[D")}>
            ←
          </button>
          <button aria-label="Up" onClick={() => key("\x1b[A")}>
            ↑
          </button>
          <button aria-label="Down" onClick={() => key("\x1b[B")}>
            ↓
          </button>
          <button aria-label="Right" onClick={() => key("\x1b[C")}>
            →
          </button>
          {["|", "~", "/", "-"].map((c) => (
            <button key={c} onClick={() => key(c)}>
              {c}
            </button>
          ))}
          <button
            onClick={() =>
              void navigator.clipboard
                ?.readText()
                .then((text) => text && term.current?.paste(text))
                .catch(() => {})
            }
          >
            Paste
          </button>
        </div>
      )}
    </>
  );
}

const cssVar = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** xterm's colours, from the page's own: the panel's background, Hearth's amber cursor, softened ANSI colours. */
function xtermTheme(): ITheme {
  const light = document.documentElement.dataset.theme === "light";
  const base = {
    background: cssVar("--bg-2") || (light ? "#efe8dd" : "#131210"),
    foreground: cssVar("--text") || (light ? "#2b241c" : "#e2dbd0"),
    cursor: cssVar("--amber") || "#c9a87c",
    cursorAccent: cssVar("--bg-2") || "#131210",
    selectionBackground: light ? "rgba(160, 120, 60, 0.25)" : "rgba(201, 168, 124, 0.28)",
  };
  return light
    ? {
        ...base,
        black: "#2b241c",
        red: "#b0473f",
        green: "#3d7a4e",
        yellow: "#8a6420",
        blue: "#3b5f9e",
        magenta: "#7d5a9e",
        cyan: "#2c7676",
        white: "#d9cfbf",
        brightBlack: "#6c6053",
        brightRed: "#c4554c",
        brightGreen: "#4b8c5d",
        brightYellow: "#9c7429",
        brightBlue: "#4a6fb0",
        brightMagenta: "#8f6ab0",
        brightCyan: "#378a8a",
        brightWhite: "#fffcf6",
      }
    : {
        ...base,
        black: "#1a1815",
        red: "#df8a86",
        green: "#8fc79e",
        yellow: "#d7b689",
        blue: "#8ea8d8",
        magenta: "#b9a6d6",
        cyan: "#86c3c0",
        white: "#d6cfc4",
        brightBlack: "#8a8175",
        brightRed: "#eba29e",
        brightGreen: "#a7d8b3",
        brightYellow: "#e3c49a",
        brightBlue: "#a9bfe6",
        brightMagenta: "#cfc0e6",
        brightCyan: "#a2d6d3",
        brightWhite: "#f3ede4",
      };
}
