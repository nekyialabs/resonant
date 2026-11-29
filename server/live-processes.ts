import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import { promisify } from "node:util";
import type { OutsideProcess } from "./protocol.js";

// Is a session already running somewhere else on this computer?
//
// Two Claude Code processes on one session id each read the transcript once, then keep their
// own context. Both append to the same .jsonl and neither sees the other's turns, so the
// conversation splits in two. A session can sit idle for hours in the Desktop app or a
// terminal, so how recently its file changed says nothing about whether it is still open.
//
// Claude Code carries the session it runs on its command line (--resume <id>, --resume=<id>,
// or --session-id <id>), so Resonant looks for that. Processes Resonant started itself (its own
// session runners, which descend from this server's process) never count.
//
// Resonant only looks here. It ends one of these processes only in takeOver(), which runs when
// the person has pressed "Take over" in the page and confirmed it.

const run = promisify(execFile);

export type { OutsideProcess };

/** One running process, as the system lists it. */
export interface ProcessRow {
  pid: number;
  ppid: number;
  name: string;
  commandLine: string;
  since: number | null;
}

/** What a lookup finds: the processes naming the session, and every process's parent. */
export interface ProcessTable {
  hits: ProcessRow[];
  parents: Map<number, number>;
}

/** Lists the processes whose command line mentions a session id. Swapped out in tests. */
export type ProcessLister = (sessionId: string) => Promise<ProcessTable>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Claude Code started on this session: the id right after a flag that names the session. */
export function holdsSession(commandLine: string, sessionId: string): boolean {
  if (!UUID.test(sessionId)) return false;
  return new RegExp(`(?:^|\\s)(?:--resume|--session-id|-r)(?:=|\\s+)["']?${sessionId}(?![0-9a-f-])`, "i").test(commandLine);
}

/** Started by this server, directly or further down (through a shell or a shim). */
export function startedBy(pid: number, ancestor: number, parents: Map<number, number>): boolean {
  let at = pid;
  // Windows reuses process ids, so a chain can loop: stop after a sensible depth.
  for (let i = 0; i < 32; i++) {
    if (at === ancestor) return true;
    const up = parents.get(at);
    if (up === undefined || up === at || up <= 0) return false;
    at = up;
  }
  return false;
}

// Windows: ask WMI. The id goes in through an environment variable and the script through
// -EncodedCommand, so this PowerShell's own command line never contains the id it looks for.
const WINDOWS_SCRIPT = `
$ErrorActionPreference = 'Stop'
$id = $env:RESONANT_FIND_SESSION
if ($id -notmatch '^[0-9a-fA-F-]{36}$') { throw 'not a session id' }
$hits = @(Get-CimInstance Win32_Process -Filter "CommandLine LIKE '%$id%'" | ForEach-Object {
  $since = $null
  if ($_.CreationDate) { $since = ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() }
  [pscustomobject]@{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId; name = [string]$_.Name; commandLine = [string]$_.CommandLine; since = $since }
})
$parents = (@(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId) | ForEach-Object { "$($_.ProcessId):$($_.ParentProcessId)" }) -join ','
ConvertTo-Json -Compress -Depth 3 -InputObject ([pscustomobject]@{ hits = $hits; parents = $parents })
`;

async function windowsLister(sessionId: string): Promise<ProcessTable> {
  const encoded = Buffer.from(WINDOWS_SCRIPT, "utf16le").toString("base64");
  const { stdout } = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], {
    windowsHide: true,
    timeout: 20_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, RESONANT_FIND_SESSION: sessionId },
  });
  const out = JSON.parse(stdout.trim() || "{}") as { hits?: unknown; parents?: string };
  // PowerShell 5 writes a one-item array as the item alone.
  const hits = (Array.isArray(out.hits) ? out.hits : out.hits ? [out.hits] : []) as ProcessRow[];
  const parents = new Map<number, number>();
  for (const pair of (out.parents ?? "").split(",")) {
    const [p, pp] = pair.split(":").map(Number);
    if (Number.isFinite(p) && Number.isFinite(pp)) parents.set(p, pp);
  }
  return { hits: hits.map((h) => ({ ...h, since: typeof h.since === "number" ? h.since : null })), parents };
}

/** "[[dd-]hh:]mm:ss" from ps, as milliseconds. */
export function elapsedMs(etime: string): number | null {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(etime.trim());
  if (!m) return null;
  const [, d, h, min, s] = m;
  return (((Number(d ?? 0) * 24 + Number(h ?? 0)) * 60 + Number(min)) * 60 + Number(s)) * 1000;
}

// Linux and macOS: ps lists every process with its arguments.
async function posixLister(sessionId: string): Promise<ProcessTable> {
  const { stdout } = await run("ps", ["-A", "-o", "pid=,ppid=,etime=,args="], { timeout: 20_000, maxBuffer: 16 * 1024 * 1024 });
  const now = Date.now();
  const hits: ProcessRow[] = [];
  const parents = new Map<number, number>();
  for (const line of stdout.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    const ppid = Number(m[2]);
    parents.set(pid, ppid);
    const commandLine = m[4];
    if (!commandLine.toLowerCase().includes(sessionId.toLowerCase())) continue;
    const age = elapsedMs(m[3]);
    const name = (commandLine.split(/\s+/)[0] ?? "").split("/").pop() ?? "";
    hits.push({ pid, ppid, name, commandLine, since: age === null ? null : now - age });
  }
  return { hits, parents };
}

export const systemLister: ProcessLister = (sessionId) => (process.platform === "win32" ? windowsLister(sessionId) : posixLister(sessionId));

// The page tests (test/e2e) can't fake a process from outside the server, so they name a file
// with made-up rows. Nothing real is looked at or closed then: closing drops the row.
const fakeFile = process.env.RESONANT_FAKE_PROCESSES?.trim() || null;
const readFake = (): ProcessRow[] => {
  try {
    return JSON.parse(fs.readFileSync(fakeFile!, "utf8")) as ProcessRow[];
  } catch {
    return [];
  }
};
const fakeLister: ProcessLister = async (sessionId) => {
  const rows = readFake();
  return { hits: rows.filter((r) => r.commandLine.includes(sessionId)), parents: new Map(rows.map((r) => [r.pid, r.ppid])) };
};

let lister: ProcessLister = fakeFile ? fakeLister : systemLister;
/** Tests put a made-up process list in place of the system's. Pass nothing to go back. */
export function setProcessLister(next?: ProcessLister): void {
  lister = next ?? (fakeFile ? fakeLister : systemLister);
  cache.clear();
}

/** Lookups are slow on Windows (a second or so): one answer serves a few seconds of asking. */
const cache = new Map<string, { at: number; found: Promise<OutsideProcess[]> }>();
const CACHE_MS = 3_000;

/**
 * Processes outside this server running a session now. A lookup that fails counts as none:
 * the five-minute file check still stands behind it.
 */
export function outsideProcesses(sessionId: string, opts: { fresh?: boolean; ownPid?: number; list?: ProcessLister } = {}): Promise<OutsideProcess[]> {
  const ownPid = opts.ownPid ?? process.pid;
  const key = `${sessionId}:${ownPid}`;
  const cached = cache.get(key);
  if (!opts.fresh && !opts.list && cached && Date.now() - cached.at < CACHE_MS) return cached.found;
  const found = (opts.list ?? lister)(sessionId)
    .then(({ hits, parents }) =>
      hits
        .filter((h) => h.pid !== ownPid && holdsSession(h.commandLine, sessionId) && !startedBy(h.pid, ownPid, parents))
        .map((h) => ({ pid: h.pid, name: h.name, since: h.since }))
        .sort((a, b) => a.pid - b.pid),
    )
    .catch((err) => {
      console.error(`[processes] couldn't look for ${sessionId}:`, err instanceof Error ? err.message : err);
      return [] as OutsideProcess[];
    });
  if (!opts.list) cache.set(key, { at: Date.now(), found });
  return found;
}

/** Forget what a lookup found, so the next one asks the system again. */
export function forgetLookup(sessionId: string): void {
  for (const key of cache.keys()) if (key.startsWith(`${sessionId}:`)) cache.delete(key);
}

/** Ends a process and what it started. Swapped out in tests. */
export type ProcessEnder = (pid: number) => Promise<void>;

export const systemEnder: ProcessEnder = async (pid) => {
  if (process.platform === "win32") {
    // /T: its MCP servers and shells go with it. /F: Claude Code has no window to close.
    await new Promise<void>((resolve, reject) => {
      const child = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      child.on("error", reject);
      child.on("exit", (code) => (code === 0 || code === 128 ? resolve() : reject(new Error(`taskkill ended with ${code}`))));
    });
  } else {
    process.kill(pid, "SIGTERM");
  }
};

const fakeEnder: ProcessEnder = async (pid) => {
  fs.writeFileSync(fakeFile!, JSON.stringify(readFake().filter((r) => r.pid !== pid)));
};

let ender: ProcessEnder = fakeFile ? fakeEnder : systemEnder;
export function setProcessEnder(next?: ProcessEnder): void {
  ender = next ?? (fakeFile ? fakeEnder : systemEnder);
}

/**
 * Take a session over from the processes the person agreed to close (their pids, as the page
 * showed them). Looks again first: a process that isn't on the list, or a list that no longer
 * matches, means the person hasn't seen what would be closed, so nothing is closed.
 * Resolves once nothing outside holds the session.
 */
export async function takeOver(sessionId: string, confirmed: number[]): Promise<OutsideProcess[]> {
  forgetLookup(sessionId);
  const now = await outsideProcesses(sessionId, { fresh: true });
  if (!now.length) return [];
  const agreed = new Set(confirmed);
  const unseen = now.filter((p) => !agreed.has(p.pid));
  if (unseen.length) throw new ChangedError(now);
  for (const p of now) await ender(p.pid);
  // Wait for them to be gone, for up to ten seconds.
  for (let i = 0; i < 20; i++) {
    forgetLookup(sessionId);
    const left = await outsideProcesses(sessionId, { fresh: true });
    if (!left.length) return now;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("The other app's process didn't close. Nothing was opened here.");
}

/** What's running changed since the person looked; they need to see it again. */
export class ChangedError extends Error {
  constructor(readonly processes: OutsideProcess[]) {
    super("Something else opened this session since you looked. Check what's running and confirm again.");
  }
}
