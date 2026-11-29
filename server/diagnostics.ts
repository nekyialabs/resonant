import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";

// What Resonant has been saying, and how it last stopped: for Settings › Diagnostics.
//
// Everything the server writes to stdout and stderr (its own lines and each Claude Code's
// stderr) also goes to a ring of the last 500 lines and to data/logs/server.log, which rolls
// over to server.1.log at 2 MB. After a restart, the last lines from before it are read back,
// so a crash's last words are still on the page.
//
// A crash (an exception nothing caught) is written to data/logs/last-crash.json before Resonant
// exits; PM2 starts it again. A promise that failed with nobody listening is logged and Resonant
// carries on, since stopping would cut off every running turn for one stray error.

export interface LogLine {
  at: number;
  stream: "out" | "err";
  text: string;
  /** Written by the Resonant that ran before this one. */
  before?: boolean;
}

export interface CrashRecord {
  at: number;
  message: string;
  stack?: string;
}

/** How the Resonant before this one stopped. */
export interface LastStop {
  at: number | null;
  /** clean: asked to stop (a deploy, an update, PM2). crash: an exception. unknown: it just went (power, kill). */
  how: "clean" | "crash" | "unknown" | "first";
  detail?: string;
}

const MAX_LINES = 500;
const MAX_LINE = 2000;
const ROLL_AT = 2 * 1024 * 1024;

const logDir = () => path.join(config.dataDir, "logs");
const logFile = () => path.join(logDir(), "server.log");
const crashFile = () => path.join(logDir(), "last-crash.json");
const runFile = () => path.join(logDir(), "run.json");

const lines: LogLine[] = [];
const partial: Record<"out" | "err", string> = { out: "", err: "" };
let fd: number | null = null;
let written = 0;
let installed = false;
export const startedAt = Date.now();
let lastStop: LastStop = { at: null, how: "first" };
let lastCrash: CrashRecord | null = null;

function push(line: LogLine): void {
  lines.push(line);
  if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES);
}

function openLog(): void {
  try {
    fs.mkdirSync(logDir(), { recursive: true });
    try {
      written = fs.statSync(logFile()).size;
    } catch {
      written = 0;
    }
    fd = fs.openSync(logFile(), "a");
  } catch {
    fd = null;
  }
}

function toFile(text: string): void {
  if (fd === null) return;
  try {
    if (written > ROLL_AT) {
      fs.closeSync(fd);
      fs.renameSync(logFile(), path.join(logDir(), "server.1.log"));
      written = 0;
      fd = fs.openSync(logFile(), "a");
    }
    const buf = Buffer.from(text);
    fs.writeSync(fd, buf);
    written += buf.length;
  } catch {
    // A full disk or a locked file: the ring in memory still has it.
  }
}

function take(stream: "out" | "err", chunk: unknown): void {
  const text = typeof chunk === "string" ? chunk : Buffer.isBuffer(chunk) || chunk instanceof Uint8Array ? Buffer.from(chunk).toString("utf8") : "";
  if (!text) return;
  const all = partial[stream] + text;
  const parts = all.split(/\r?\n/);
  partial[stream] = parts.pop() ?? "";
  // A line that never ends (a progress bar) still shows, in pieces.
  if (partial[stream].length > MAX_LINE) {
    parts.push(partial[stream]);
    partial[stream] = "";
  }
  const at = Date.now();
  let out = "";
  for (const p of parts) {
    const clipped = p.length > MAX_LINE ? `${p.slice(0, MAX_LINE)}…` : p;
    push({ at, stream, text: clipped });
    out += `${new Date(at).toISOString()} ${stream === "err" ? "!" : " "} ${clipped}\n`;
  }
  if (out) toFile(out);
}

/** The last lines of the log the Resonant before this one wrote. */
function readPrevious(max = 200): LogLine[] {
  try {
    const size = fs.statSync(logFile()).size;
    const start = Math.max(0, size - 256 * 1024);
    const f = fs.openSync(logFile(), "r");
    const buf = Buffer.alloc(size - start);
    fs.readSync(f, buf, 0, buf.length, start);
    fs.closeSync(f);
    const rows = buf.toString("utf8").split("\n").filter(Boolean);
    if (start > 0) rows.shift(); // most likely cut in half
    return rows.slice(-max).map((row) => {
      const m = /^(\S+) ([ !]) (.*)$/.exec(row);
      const at = m ? Date.parse(m[1]) : NaN;
      return { at: Number.isFinite(at) ? at : 0, stream: m?.[2] === "!" ? "err" : "out", text: m ? m[3] : row, before: true } as LogLine;
    });
  } catch {
    return [];
  }
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

function writeRun(state: { pid: number; startedAt: number; stoppedAt?: number; how?: LastStop["how"]; detail?: string }): void {
  try {
    fs.writeFileSync(runFile(), JSON.stringify(state));
  } catch {
    // Diagnostics only: never stop Resonant over it.
  }
}

/**
 * Start keeping the log, and work out how the last Resonant stopped. Call it first thing, before
 * anything else writes. Safe to call twice.
 */
export function startLogCapture(): void {
  if (installed) return;
  installed = true;
  const previous = readPrevious();
  for (const l of previous) push(l);
  lastCrash = readJson<CrashRecord>(crashFile());
  const run = readJson<{ pid: number; startedAt: number; stoppedAt?: number; how?: LastStop["how"]; detail?: string }>(runFile());
  if (run) {
    if (run.how === "clean" || run.how === "crash") lastStop = { at: run.stoppedAt ?? null, how: run.how, detail: run.detail };
    else lastStop = { at: previous.length ? previous[previous.length - 1].at || null : null, how: "unknown" };
  }
  openLog();
  writeRun({ pid: process.pid, startedAt });
  for (const stream of ["out", "err"] as const) {
    const target = stream === "out" ? process.stdout : process.stderr;
    const original = target.write.bind(target) as (...args: unknown[]) => boolean;
    target.write = ((chunk: unknown, ...rest: unknown[]) => {
      try {
        take(stream, chunk);
      } catch {
        // Never let keeping the log break writing it.
      }
      return original(chunk, ...rest);
    }) as typeof target.write;
  }
  const how =
    lastStop.how === "first"
      ? ""
      : lastStop.how === "clean"
        ? " after a clean stop"
        : lastStop.how === "crash"
          ? " after a crash"
          : " after an unexpected stop";
  console.log(`Resonant started (pid ${process.pid})${how}`);
}

/** Resonant was asked to stop (SIGINT, SIGTERM): the next start knows it wasn't a crash. */
export function noteCleanStop(signal: string): void {
  writeRun({ pid: process.pid, startedAt, stoppedAt: Date.now(), how: "clean", detail: signal });
}

/** An exception nobody caught: write it down, then let the caller exit. */
export function noteCrash(err: unknown): void {
  const e = err instanceof Error ? err : new Error(String(err));
  const record: CrashRecord = { at: Date.now(), message: e.message, stack: e.stack?.slice(0, 8000) };
  try {
    fs.mkdirSync(logDir(), { recursive: true });
    fs.writeFileSync(crashFile(), JSON.stringify(record, null, 2));
  } catch {
    // nothing more to do
  }
  writeRun({ pid: process.pid, startedAt, stoppedAt: record.at, how: "crash", detail: e.message.slice(0, 300) });
}

/**
 * Catch what nothing else did. An uncaught exception is written down and Resonant exits so PM2
 * starts a clean one (running turns carry on, see turns.ts). A rejected promise nobody
 * waited for is only logged.
 */
export function installCrashHandlers(beforeExit: () => void = () => {}): void {
  process.on("uncaughtException", (err) => {
    console.error("Resonant hit an error it couldn't handle and is restarting:", err);
    noteCrash(err);
    try {
      beforeExit();
    } catch {
      // exiting anyway
    }
    process.exit(1);
  });
  process.on("unhandledRejection", (reason) => {
    console.error("A promise failed and nothing handled it (Resonant carries on):", reason);
  });
}

export const logLines = (): LogLine[] => [...lines];
export const lastStopInfo = (): LastStop => lastStop;
export const lastCrashInfo = (): CrashRecord | null => lastCrash;

// ---- Errors from the page ----

export interface ClientError {
  at: number;
  where: string;
  message: string;
  stack?: string;
  url?: string;
  agent?: string;
}

const clientErrors: ClientError[] = [];
let windowStart = 0;
let inWindow = 0;

const str = (v: unknown, max: number): string | undefined => (typeof v === "string" && v.trim() ? v.slice(0, max) : undefined);

/**
 * A page hit an error (a part that crashed, or one nothing caught): log it with the rest. At
 * most 30 a minute, so a page stuck in a loop can't fill the log. Returns whether it was kept.
 */
export function recordClientError(body: unknown): boolean {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const message = str(b.message, 1000);
  if (!message) return false;
  const now = Date.now();
  if (now - windowStart > 60_000) {
    windowStart = now;
    inWindow = 0;
  }
  if (++inWindow > 30) return false;
  const e: ClientError = {
    at: now,
    where: str(b.where, 80) ?? "the page",
    message,
    stack: str(b.stack, 4000),
    url: str(b.url, 300),
    agent: str(b.agent, 300),
  };
  clientErrors.push(e);
  if (clientErrors.length > 50) clientErrors.splice(0, clientErrors.length - 50);
  const first = e.stack
    ?.split("\n")
    .find((l) => /\bat\b|@/.test(l))
    ?.trim();
  console.error(`[page] ${e.where}: ${e.message}${first ? ` (${first})` : ""}`);
  return true;
}

export const clientErrorList = (): ClientError[] => [...clientErrors];
