import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { config } from "./config.js";

// Where Resonant's built-in Claude Code comes from.
//
// Resonant runs Claude Code through the Agent SDK, which carries its own copy. The repository names
// one SDK version in package.json ("the repository's version"). Settings › Claude Code › Update
// installs a newer SDK beside it, under data/claude-code/<version>/, instead of into the
// repository's node_modules, so:
//
//   - package.json and package-lock.json never change, and `git pull && npm ci` deploys keep working
//   - the newer version survives those deploys, until the repository names one at least as new
//   - one press of "Use the repository's version" goes back
//
// data/claude-code/state.json says which update is in use. A version that crashes Resonant on its
// first start is set aside: the next start uses the repository's version and Settings says why.

export const SDK = "@anthropic-ai/claude-agent-sdk";
export const UPDATES_DIR = path.join(config.dataDir, "claude-code");
const STATE_FILE = path.join(UPDATES_DIR, "state.json");
/** A start that lasts this long counts as working. */
export const HEALTHY_AFTER_MS = 60_000;

export interface UpdateState {
  /** The SDK version in use from data/claude-code, or null for the repository's own. */
  active: string | null;
  /** Starts since it was switched on, and whether one lasted long enough to count. */
  starts: number;
  healthy: boolean;
  /** Something Settings should say, like why Resonant went back to the repository's version. */
  note: string | null;
}

const EMPTY: UpdateState = { active: null, starts: 0, healthy: false, note: null };

export function readState(): UpdateState {
  try {
    return { ...EMPTY, ...(JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) as Partial<UpdateState>) };
  } catch {
    return { ...EMPTY };
  }
}

export function writeState(state: UpdateState): void {
  fs.mkdirSync(UPDATES_DIR, { recursive: true });
  const tmp = `${STATE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n");
  fs.renameSync(tmp, STATE_FILE);
}

/** Compare "0.3.332" and "0.3.340": negative when a is older. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  const pb = b.split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** The folder an update's SDK is installed in (its own small npm project). */
export const updateDir = (version: string) => path.join(UPDATES_DIR, version);
/** The SDK package folder inside an update. */
export const updatePackageDir = (version: string) => path.join(updateDir(version), "node_modules", ...SDK.split("/"));

/** The SDK package folder the repository installed. */
export function repoPackageDir(): string {
  // The package's main file sits at its top level (sdk.mjs).
  return path.dirname(createRequire(import.meta.url).resolve(SDK));
}

export function packageVersion(dir: string): { version: string; claudeCodeVersion?: string } | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  } catch {
    return null;
  }
}

export interface SdkChoice {
  /** The SDK package folder to load. */
  dir: string;
  source: "repo" | "update";
  /** For "update": the state to save once this start is under way. */
  state: UpdateState;
}

/**
 * Pick the SDK for this start, and note it in the state. Pure apart from reading the disk, so
 * tests can call it with made-up folders.
 */
export function chooseSdk(repoDir: string, state: UpdateState = readState()): SdkChoice {
  const repo = packageVersion(repoDir)?.version ?? "0";
  const active = state.active;
  if (!active) return { dir: repoDir, source: "repo", state };
  const dir = updatePackageDir(active);
  const installed = packageVersion(dir)?.version;
  if (!installed) {
    return { dir: repoDir, source: "repo", state: { ...EMPTY, note: `The update to SDK ${active} is missing from data/claude-code, so Resonant uses the repository's version.` } };
  }
  if (compareVersions(installed, repo) <= 0) {
    // The repository caught up: its own copy is as new, so the update isn't needed any more.
    return { dir: repoDir, source: "repo", state: { ...EMPTY } };
  }
  if (!state.healthy && state.starts >= 1) {
    // It was switched on, and the start that used it ended within a minute: likely a crash.
    return {
      dir: repoDir,
      source: "repo",
      state: { ...EMPTY, note: `Resonant stopped soon after starting with SDK ${installed}, so it went back to the repository's version (${repo}).` },
    };
  }
  return { dir, source: "update", state: { ...state, starts: state.healthy ? state.starts : state.starts + 1 } };
}

/** Remove installed updates other than the one in use. Best effort: a folder in use stays. */
export function pruneUpdates(keep: string | null): void {
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(UPDATES_DIR);
  } catch {
    return;
  }
  for (const name of entries) {
    if (name === keep || name === "state.json" || !/^\d+\.\d+\.\d+/.test(name)) continue;
    fs.rm(path.join(UPDATES_DIR, name), { recursive: true, force: true }, () => {});
  }
}

// What Claude Code must still understand for mod panes to work (see surface.ts). An update
// whose Claude Code lacks any of these would leave mods without their panes.
export const SURFACE_REQUESTS = [
  "ui_attach",
  "ui_render",
  "ui_press",
  "ui_input",
  "ui_select",
  "ui_pane_show",
  "ui_pane_focus",
  "ui_close",
  "ui_client_module",
  "ui_client_press",
  "ui_panes",
  "ui_placed",
  "ui_invalidate",
];

/** The Claude Code program inside an SDK install: the platform package's `claude` binary. */
export function findClaudeBinary(sdkDir: string): string | null {
  const scope = path.dirname(sdkDir);
  const exe = process.platform === "win32" ? "claude.exe" : "claude";
  let names: string[] = [];
  try {
    names = fs.readdirSync(scope);
  } catch {
    return null;
  }
  const own = `claude-agent-sdk-${process.platform}-${process.arch}`;
  // This machine's own build first (glibc before musl on Linux), then anything that has one.
  const ordered = [own, ...names.filter((n) => n.startsWith(`${own}-`)), ...names.filter((n) => n.startsWith("claude-agent-sdk-"))];
  for (const name of ordered) {
    const file = path.join(scope, name, exe);
    if (fs.existsSync(file)) return file;
  }
  // Older SDKs carried a JavaScript Claude Code instead.
  const cli = path.join(sdkDir, "cli.js");
  return fs.existsSync(cli) ? cli : null;
}

/** Which of `words` (as quoted strings) never appear in the file. Reads it in pieces. */
export async function missingStrings(file: string, words: string[]): Promise<string[]> {
  const wanted = new Map(words.map((w) => [w, Buffer.from(JSON.stringify(w))]));
  const longest = Math.max(...[...wanted.values()].map((b) => b.length));
  let carry: Buffer = Buffer.alloc(0);
  const stream = fs.createReadStream(file, { highWaterMark: 4 * 1024 * 1024 });
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    const buf: Buffer = carry.length ? Buffer.concat([carry, chunk]) : chunk;
    for (const [word, needle] of wanted) if (buf.includes(needle)) wanted.delete(word);
    if (!wanted.size) {
      stream.destroy();
      break;
    }
    carry = buf.subarray(Math.max(0, buf.length - longest));
  }
  return [...wanted.keys()];
}
