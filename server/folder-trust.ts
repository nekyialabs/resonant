import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Express } from "express";
import type { SettingSource } from "@anthropic-ai/claude-agent-sdk";
import { config } from "./config.js";
import { requireAuth } from "./auth.js";
import { listSessions } from "./sdk.js";

// A folder can bring its own Claude Code setup: hooks and MCP servers in .claude/settings.json,
// .claude/settings.local.json or .mcp.json. Those start programs on this computer the moment a
// session opens there, before anyone reads a word. A terminal asks "Do you trust the files in
// this folder?" first; Resonant asks too, the first time a session starts in such a folder.
//
// The answer is kept in Resonant's own data (data/trusted-folders.json), never under ~/.claude.
// A folder counts as trusted when it, or a folder it is inside, was trusted here, or when the
// Claude Code terminal already trusted it (read from ~/.claude.json, never written).
// The first time this runs, every folder that already has sessions is trusted, so the folders
// in use keep working as they did.

const file = () => path.join(config.dataDir, "trusted-folders.json");
let cache: string[] | null = null;

const SETUP_FILES = [".mcp.json", path.join(".claude", "settings.json"), path.join(".claude", "settings.local.json")];

/** One spelling per folder: resolved, no trailing slash, and on Windows one case and one slash. */
export function folderKey(p: string, platform: NodeJS.Platform = process.platform): string {
  const k = platform === "win32" ? path.win32.resolve(p).replace(/\\/g, "/").toLowerCase() : path.posix.resolve(p);
  return k.replace(/(.)\/+$/, "$1");
}

/** The folder and every folder above it, nearest first. */
function upwards(dir: string): string[] {
  const out: string[] = [];
  let at = path.resolve(dir);
  for (;;) {
    out.push(at);
    const up = path.dirname(at);
    if (up === at) return out;
    at = up;
  }
}

/**
 * The setup files a session in this folder would load: the folder's own and the ones above it,
 * up to (not into) the home folder's .claude, which is the person's own setup.
 */
export function projectSetup(cwd: string, home = os.homedir()): string[] {
  const found: string[] = [];
  const homeKey = folderKey(home);
  for (const dir of upwards(cwd)) {
    const atHome = folderKey(dir) === homeKey;
    for (const name of SETUP_FILES) {
      if (atHome && name !== ".mcp.json") continue;
      const p = path.join(dir, name);
      try {
        if (fs.statSync(p).isFile()) found.push(p);
      } catch {
        // not there
      }
    }
    if (atHome) break;
  }
  return found;
}

async function trustedList(): Promise<string[]> {
  if (cache) return cache;
  try {
    const raw = JSON.parse(fs.readFileSync(file(), "utf8")) as { folders?: unknown };
    cache = Array.isArray(raw.folders) ? raw.folders.filter((f): f is string => typeof f === "string") : [];
    return cache;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      cache = [];
      return cache;
    }
  }
  // First run: the folders already in use stay as they were.
  let seeded: string[] = [];
  try {
    const sessions = await listSessions({ limit: 2000, includeProgrammatic: true });
    seeded = [...new Set(sessions.map((s) => s.cwd).filter((c): c is string => Boolean(c)).map((c) => folderKey(c)))];
  } catch {
    // no sessions to read: start empty
  }
  save(seeded);
  return seeded;
}

function save(folders: string[]): void {
  const tmp = `${file()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ folders }, null, 2));
  fs.renameSync(tmp, file());
  cache = folders;
}

/** Folders the Claude Code terminal was told to trust, from ~/.claude.json (read only). */
function terminalTrusted(): Set<string> {
  // Claude Code keeps it next to its config folder when CLAUDE_CONFIG_DIR moves that.
  const where = process.env.CLAUDE_CONFIG_DIR ? path.resolve(process.env.CLAUDE_CONFIG_DIR, ".claude.json") : path.join(os.homedir(), ".claude.json");
  try {
    const raw = JSON.parse(fs.readFileSync(where, "utf8")) as { projects?: Record<string, { hasTrustDialogAccepted?: boolean }> };
    return new Set(
      Object.entries(raw.projects ?? {})
        .filter(([, p]) => p?.hasTrustDialogAccepted === true)
        .map(([dir]) => folderKey(dir)),
    );
  } catch {
    return new Set();
  }
}

export async function isTrusted(cwd: string): Promise<boolean> {
  const mine = new Set(await trustedList());
  const terminal = terminalTrusted();
  return upwards(cwd).some((dir) => {
    const k = folderKey(dir);
    return mine.has(k) || terminal.has(k);
  });
}

/** The setup files that still need a yes before a session starts in this folder, or null. */
export async function needsTrust(cwd: string): Promise<string[] | null> {
  const found = projectSetup(cwd);
  if (!found.length) return null;
  return (await isTrusted(cwd)) ? null : found;
}

const changed: (() => void)[] = [];
/** Run when a folder is trusted, so lists made without its setup are made again. */
export function onTrustChange(fn: () => void): void {
  changed.push(fn);
}

export async function trustFolder(cwd: string): Promise<void> {
  const k = folderKey(cwd);
  const list = await trustedList();
  if (!list.includes(k)) save([...list, k]);
  for (const fn of changed) fn();
}

/** What Claude Code may load in a folder: its own setup only once the folder is trusted. */
export async function settingSourcesFor(cwd: string): Promise<SettingSource[]> {
  return (await needsTrust(cwd)) ? ["user"] : ["user", "project", "local"];
}

export function untrustedMessage(found: string[]): string {
  return `This folder has its own Claude Code setup (${found.map((f) => path.basename(f)).join(", ")}), which can run programs when a session opens. Trust the folder on the New session page first.`;
}

/** For tests: forget what was read from disk. */
export function forgetTrust(): void {
  cache = null;
}

//   GET  /api/folder/trust?cwd=dir   { trusted, found }: the setup files that need a yes, if any
//   POST /api/folder/trust {cwd}      trust the folder (and the folders inside it)
export function registerFolderTrust(app: Express): void {
  app.get("/api/folder/trust", requireAuth, async (req, res, next) => {
    try {
      const cwd = typeof req.query.cwd === "string" ? req.query.cwd : "";
      if (!cwd || !path.isAbsolute(cwd)) return void res.status(400).json({ error: "Give the whole path of the folder." });
      const found = (await needsTrust(cwd)) ?? [];
      res.json({ trusted: found.length === 0, found });
    } catch (err) {
      next(err);
    }
  });
  // A paired machine can ask too: it can already start sessions here (see docs/machines.md).
  app.post("/api/folder/trust", requireAuth, async (req, res, next) => {
    try {
      const cwd = typeof req.body?.cwd === "string" ? req.body.cwd : "";
      if (!cwd || !path.isAbsolute(cwd)) return void res.status(400).json({ error: "Give the whole path of the folder." });
      if (!fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) return void res.status(400).json({ error: "That folder doesn't exist." });
      await trustFolder(cwd);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });
}
