import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { Express, Request, Response } from "express";
import { WebSocket, WebSocketServer } from "ws";
import { requireAuth } from "./auth.js";
import { peerOf } from "./peers.js";
import { isSessionId, sessionInfo } from "./sessions.js";
import { sessionEnv } from "./runner.js";
import type { TerminalInfo, TerminalState } from "./protocol.js";
import { setTerminalSettings, terminalSettings } from "./clod-settings.js";

// A real terminal: shells in a session's folder, run by node-pty (ConPTY on Windows) and drawn
// by xterm.js in the side panel's Terminal tab. They live here, on the machine, not in the
// page, so a reload or a phone going to sleep picks up where it was, with the scrollback.
//
//   GET    /api/terminals?session=<id>   whether shells can open here, which shells, and the open ones
//   POST   /api/terminals                { sessionId, cwd? } open a shell in the session's folder
//   DELETE /api/terminals/:id            close one
//   WS     /ws/terminal?id=<id>          its screen: {t:"in"|"resize"} up, {t:"out"|"exit"|"reset"} down
//
// Who can open one: someone signed in here, unless Settings › Terminal is off. Another machine
// that paired with this one (its peer key) only once "Open from other machines" is on, and only
// someone signed in here can switch that on. A new password closes every shell.

/** The parts of node-pty Resonant uses. Typed here so Resonant still builds where it didn't install. */
interface Pty {
  pid: number;
  cols: number;
  rows: number;
  onData(fn: (data: string) => void): { dispose(): void };
  onExit(fn: (e: { exitCode: number; signal?: number }) => void): { dispose(): void };
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
}
interface PtyModule {
  spawn(
    file: string,
    args: string[],
    options: { name: string; cols: number; rows: number; cwd: string; env: Record<string, string>; useConpty?: boolean },
  ): Pty;
}

let ptyModule: Promise<PtyModule | string> | null = null;
/** node-pty, or why it isn't here (it's an optional dependency with a native part). */
function loadPty(): Promise<PtyModule | string> {
  // A variable, so TypeScript doesn't look for the package's types where it didn't install.
  const name = "node-pty";
  ptyModule ??= import(name).then(
    (m: { default?: PtyModule } & PtyModule) => (typeof m.spawn === "function" ? m : m.default!),
    (err: Error) => `node-pty didn't load: ${err.message.split("\n")[0]}`,
  );
  return ptyModule;
}

export interface ShellChoice {
  /** What Settings stores: a short name, not a path, so a request can't name any program. */
  id: string;
  label: string;
  file: string;
  args: string[];
}

const exists = (p: string) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

/** A program on PATH, like `where` or `which`. */
function onPath(name: string): string | null {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    const p = dir && path.join(dir, name);
    if (p && exists(p)) return p;
  }
  return null;
}

let shellCache: ShellChoice[] | null = null;
/** The shells this machine has, the usual one first. */
export function shellChoices(): ShellChoice[] {
  if (shellCache) return shellCache;
  const out: ShellChoice[] = [];
  if (process.platform === "win32") {
    const pwsh = onPath("pwsh.exe");
    if (pwsh) out.push({ id: "pwsh", label: "PowerShell 7", file: pwsh, args: ["-NoLogo"] });
    const sys = path.join(process.env.SystemRoot || "C:\\Windows", "System32");
    out.push({ id: "powershell", label: "Windows PowerShell", file: path.join(sys, "WindowsPowerShell", "v1.0", "powershell.exe"), args: ["-NoLogo"] });
    out.push({ id: "cmd", label: "Command Prompt", file: process.env.ComSpec || path.join(sys, "cmd.exe"), args: [] });
    const gitBash = [process.env.CLAUDE_CODE_GIT_BASH_PATH, "C:\\Program Files\\Git\\bin\\bash.exe", "C:\\Program Files (x86)\\Git\\bin\\bash.exe"].find(
      (p): p is string => Boolean(p && exists(p)),
    );
    if (gitBash) out.push({ id: "git-bash", label: "Git Bash", file: gitBash, args: ["--login", "-i"] });
    const wsl = path.join(sys, "wsl.exe");
    if (exists(wsl)) out.push({ id: "wsl", label: "WSL", file: wsl, args: [] });
  } else {
    const login = process.env.SHELL && exists(process.env.SHELL) ? process.env.SHELL : null;
    const seen = new Set<string>();
    const add = (file: string) => {
      const name = path.basename(file);
      if (seen.has(name) || !exists(file)) return;
      seen.add(name);
      out.push({ id: name, label: name, file, args: ["-l"] });
    };
    if (login) add(login);
    for (const p of ["/bin/bash", "/usr/bin/bash", "/bin/zsh", "/usr/bin/zsh", "/usr/bin/fish", "/bin/sh"]) add(p);
  }
  shellCache = out;
  return out;
}

/** The shell Settings picked, or the first this machine has. */
function chosenShell(): ShellChoice | null {
  const all = shellChoices();
  return all.find((s) => s.id === terminalSettings().shell) ?? all[0] ?? null;
}

// ---- The shells ----

/** Scrollback kept for a page that comes back: about T3 Code's 5,000 lines. */
const MAX_BUFFER = 1024 * 1024;
const MAX_SHELLS = 12;
/** A shell nobody has looked at for this long closes. */
const UNWATCHED_MS = 12 * 60 * 60_000;

interface Shell extends TerminalInfo {
  pty: Pty;
  chunks: string[];
  size: number;
  viewers: Set<WebSocket>;
  lastSeen: number;
}

const shells = new Map<string, Shell>();

export const listTerminals = (sessionId?: string): TerminalInfo[] => [...shells.values()].filter((s) => !sessionId || s.sessionId === sessionId).map(info);

const info = (s: Shell): TerminalInfo => ({
  id: s.id,
  sessionId: s.sessionId,
  cwd: s.cwd,
  shell: s.shell,
  title: s.title,
  createdAt: s.createdAt,
  exitCode: s.exitCode,
});

/** The environment a shell gets: Resonant's own, without its password or a parent Claude Code's markers. */
function shellEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(sessionEnv())) if (v !== undefined && k !== "APP_PASSWORD" && !k.startsWith("npm_")) env[k] = v;
  env.TERM = "xterm-256color";
  env.COLORTERM = "truecolor";
  env.TERM_PROGRAM = "Resonant";
  return env;
}

export async function openTerminal(sessionId: string, cwd: string, size?: { cols?: number; rows?: number }): Promise<TerminalInfo> {
  const pty = await loadPty();
  if (typeof pty === "string") throw Object.assign(new Error(pty), { status: 503 });
  const live = [...shells.values()].filter((s) => s.exitCode === null).length;
  if (live >= MAX_SHELLS) throw Object.assign(new Error(`${MAX_SHELLS} shells are open on this machine. Close one first.`), { status: 429 });
  const shell = chosenShell();
  if (!shell) throw Object.assign(new Error("No shell found on this machine."), { status: 503 });
  const cols = clamp(size?.cols, 80, 20, 500);
  const rows = clamp(size?.rows, 24, 5, 200);
  const proc = pty.spawn(shell.file, shell.args, { name: "xterm-256color", cols, rows, cwd, env: shellEnv() });
  const n = Math.max(0, ...[...shells.values()].filter((s) => s.sessionId === sessionId).map((s) => Number(s.title.split(" ").pop()) || 0)) + 1;
  const s: Shell = {
    id: crypto.randomUUID(),
    sessionId,
    cwd,
    shell: shell.id,
    title: `${path.basename(shell.file).replace(/\.exe$/i, "")} ${n}`,
    createdAt: Date.now(),
    exitCode: null,
    pty: proc,
    chunks: [],
    size: 0,
    viewers: new Set(),
    lastSeen: Date.now(),
  };
  shells.set(s.id, s);
  // Output goes out in small batches, so a busy command doesn't send a frame per byte.
  let pending = "";
  let timer: NodeJS.Timeout | null = null;
  const flush = () => {
    timer = null;
    const data = pending;
    pending = "";
    if (data) broadcast(s, { t: "out", d: data });
  };
  proc.onData((data) => {
    keep(s, data);
    pending += data;
    timer ??= setTimeout(flush, 8);
  });
  proc.onExit(({ exitCode }) => {
    if (timer) clearTimeout(timer);
    flush();
    s.exitCode = exitCode ?? 0;
    broadcast(s, { t: "exit", code: s.exitCode });
  });
  console.log(`[terminal] opened ${s.title} (${shell.file}) in ${cwd}`);
  return info(s);
}

export function closeTerminal(id: string): boolean {
  const s = shells.get(id);
  if (!s) return false;
  shells.delete(id);
  if (s.exitCode === null) {
    try {
      s.pty.kill();
    } catch {
      // already gone
    }
  }
  for (const ws of s.viewers) ws.close(4404, "Closed");
  console.log(`[terminal] closed ${s.title}`);
  return true;
}

/** Close every shell (a new password, Resonant stopping). */
export function closeAllTerminals(): void {
  for (const id of [...shells.keys()]) closeTerminal(id);
}

function keep(s: Shell, data: string): void {
  s.chunks.push(data);
  s.size += data.length;
  while (s.size > MAX_BUFFER && s.chunks.length > 1) s.size -= s.chunks.shift()!.length;
}

/** The scrollback to replay, starting on a line of its own so a cut escape code doesn't show. */
export function scrollback(id: string): string {
  const s = shells.get(id);
  if (!s) return "";
  const all = s.chunks.join("");
  if (s.size <= MAX_BUFFER || all.length <= MAX_BUFFER) return all;
  const cut = all.indexOf("\n", all.length - MAX_BUFFER);
  return cut < 0 ? all.slice(-MAX_BUFFER) : all.slice(cut + 1);
}

function broadcast(s: Shell, msg: object): void {
  const text = JSON.stringify(msg);
  for (const ws of s.viewers) if (ws.readyState === WebSocket.OPEN) ws.send(text);
}

const clamp = (v: unknown, fallback: number, min: number, max: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

setInterval(() => {
  const now = Date.now();
  for (const s of shells.values()) if (s.viewers.size === 0 && now - s.lastSeen > UNWATCHED_MS) closeTerminal(s.id);
}, 10 * 60_000).unref();

// ---- Who may ----

/** Why this request can't use a terminal here, or null if it can. */
export function refusal(req: IncomingMessage): string | null {
  const t = terminalSettings();
  if (!t.enabled) return "The terminal is switched off on this machine (Settings › Terminal).";
  if (peerOf(req) && !t.peers)
    return "This machine doesn't open shells for other machines. Someone signed in to its own Resonant can switch that on in Settings › Terminal.";
  return null;
}

// ---- Routes ----

export function registerTerminal(app: Express): void {
  app.get("/api/terminals", requireAuth, async (req, res) => {
    const pty = await loadPty();
    const why = refusal(req);
    const t = terminalSettings();
    const session = typeof req.query.session === "string" ? req.query.session : undefined;
    const state: TerminalState = {
      available: typeof pty !== "string",
      unavailable: typeof pty === "string" ? pty : undefined,
      allowed: !why,
      refused: why ?? undefined,
      viaPeer: Boolean(peerOf(req)),
      enabled: t.enabled,
      peers: t.peers,
      shell: chosenShell()?.id ?? null,
      shells: shellChoices().map(({ id, label }) => ({ id, label })),
      platform: process.platform,
      terminals: why ? [] : listTerminals(session),
    };
    res.json(state);
  });

  app.post("/api/terminals", requireAuth, async (req, res) => {
    const why = refusal(req);
    if (why) {
      res.status(403).json({ error: why });
      return;
    }
    const sessionId = String(req.body?.sessionId ?? "");
    if (!isSessionId(sessionId)) {
      res.status(400).json({ error: "Open a shell from a session." });
      return;
    }
    try {
      const terminal = await openTerminal(sessionId, await folderFor(sessionId, req.body?.cwd), req.body);
      res.json({ terminal });
    } catch (err) {
      res.status((err as { status?: number }).status ?? 500).json({ error: (err as Error).message });
    }
  });

  app.delete("/api/terminals/:id", requireAuth, (req, res) => {
    const why = refusal(req);
    if (why) {
      res.status(403).json({ error: why });
      return;
    }
    res.json({ ok: closeTerminal(String(req.params.id)) });
  });

  // On or off, from Settings. Peers may switch it off; only someone signed in here switches it on.
  app.patch("/api/terminals/settings", requireAuth, (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { enabled?: unknown; peers?: unknown; shell?: unknown };
    if (peerOf(req) && (body.enabled === true || body.peers === true)) {
      res.status(403).json({ error: "Only someone signed in to this machine's own Resonant can switch its terminal on." });
      return;
    }
    if (typeof body.shell === "string" && !shellChoices().some((s) => s.id === body.shell)) {
      res.status(400).json({ error: "That shell isn't on this machine." });
      return;
    }
    setTerminalSettings({
      enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
      peers: typeof body.peers === "boolean" ? body.peers : undefined,
      shell: typeof body.shell === "string" || body.shell === null ? body.shell : undefined,
    });
    // Switched off: what's open closes now, not at the next restart.
    const t = terminalSettings();
    if (!t.enabled) closeAllTerminals();
    if (!t.peers) for (const ws of peerViewers) ws.close(4403, "Switched off for other machines");
    res.json({ enabled: t.enabled, peers: t.peers, shell: chosenShell()?.id ?? null });
  });
}

/** The session's folder, or the one the page names if Claude Code hasn't written it down yet. */
async function folderFor(sessionId: string, hint: unknown): Promise<string> {
  const isDir = (p: unknown): p is string => {
    try {
      return typeof p === "string" && path.isAbsolute(p) && fs.statSync(p).isDirectory();
    } catch {
      return false;
    }
  };
  const known = (await sessionInfo(sessionId).catch(() => undefined))?.cwd;
  if (isDir(known)) return known;
  if (isDir(hint)) return hint;
  return os.homedir();
}

// ---- The screen, over a WebSocket ----

const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
const peerViewers = new Set<WebSocket>();

/** Every terminal socket, for closing them all when the password changes. */
export const terminalSockets = () => wss.clients;

/** /ws/terminal?id=<id>, after index.ts has checked the sign-in and the origin. */
export function attachTerminalSocket(req: IncomingMessage, socket: Duplex, head: Buffer): void {
  const why = refusal(req);
  const id = new URL(req.url ?? "/", "http://localhost").searchParams.get("id") ?? "";
  const s = shells.get(id);
  if (why || !s) {
    socket.write(`HTTP/1.1 ${why ? "403 Forbidden" : "404 Not Found"}\r\nConnection: close\r\n\r\n`);
    socket.destroy();
    return;
  }
  const byPeer = Boolean(peerOf(req));
  wss.handleUpgrade(req, socket, head, (ws) => {
    s.viewers.add(ws);
    if (byPeer) peerViewers.add(ws);
    s.lastSeen = Date.now();
    ws.send(JSON.stringify({ t: "reset", d: scrollback(id), exitCode: s.exitCode, title: s.title }));
    ws.on("message", (raw) => {
      let msg: { t?: string; d?: unknown; cols?: unknown; rows?: unknown };
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (s.exitCode !== null) return;
      if (msg.t === "in" && typeof msg.d === "string") s.pty.write(msg.d);
      else if (msg.t === "resize") {
        const cols = clamp(msg.cols, s.pty.cols, 20, 500);
        const rows = clamp(msg.rows, s.pty.rows, 5, 200);
        if (cols !== s.pty.cols || rows !== s.pty.rows) {
          try {
            s.pty.resize(cols, rows);
          } catch {
            // exited between the check and the resize
          }
        }
      }
    });
    ws.on("close", () => {
      s.viewers.delete(ws);
      peerViewers.delete(ws);
      s.lastSeen = Date.now();
    });
  });
}
