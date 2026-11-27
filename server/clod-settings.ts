import fs from "node:fs";
import path from "node:path";
import type { Express } from "express";
import { config, ROOT } from "./config.js";
import { passwordMatches, requireAuth, requireOwner } from "./auth.js";
import { cleanSettings, defaultSettings } from "./models.js";
import type { ClodSettings, SessionSettings } from "./protocol.js";

// Settings this machine's Clod keeps for itself, changed from Settings on the page.
//
//   GET   /api/settings           what's set now
//   PATCH /api/settings           { defaults?, idleCloseMinutes?, liveWindowMinutes?, modPanes?, agentName? }
//   POST  /api/settings/password  { current, next }  (signed-in owner only, never a peer key)
//
// They live in data/settings.json and win over the matching lines in .env. Defaults are
// Clod's own: a session Clod opens uses them when the page doesn't pick, ahead of the
// model and effort in Claude Code's settings.json, which the terminal keeps using.

type Stored = { defaults?: SessionSettings; idleCloseMinutes?: number; liveWindowMinutes?: number; modPanes?: boolean; agentName?: string };

/** What the page calls the agent on a machine until it's given a name of its own. */
export const DEFAULT_AGENT_NAME = "Claude";
const MAX_AGENT_NAME = 40;

const file = () => path.join(config.dataDir, "settings.json");
const fromEnv = { idleCloseMinutes: config.idleCloseMinutes, liveWindowMinutes: config.liveWindowMinutes, modPanes: config.modPanes };

function read(): Stored {
  try {
    return JSON.parse(fs.readFileSync(file(), "utf8")) as Stored;
  } catch {
    return {};
  }
}

let stored = read();
apply();

/** Put the stored values into the running config, falling back to .env's. */
function apply(): void {
  config.idleCloseMinutes = stored.idleCloseMinutes ?? fromEnv.idleCloseMinutes;
  config.liveWindowMinutes = stored.liveWindowMinutes ?? fromEnv.liveWindowMinutes;
  config.modPanes = stored.modPanes ?? fromEnv.modPanes;
}

/**
 * The agent's name on this machine ("Sage", "Wren"), shown wherever the page and its
 * notifications speak of who you're talking to. Claude Code and model names stay as they are.
 */
export const agentName = (): string => stored.agentName || DEFAULT_AGENT_NAME;

/** A line written with "Claude" in it (like Claude Code's approval titles), with the agent's name. */
export const withAgentName = (text: string): string => (agentName() === DEFAULT_AGENT_NAME ? text : text.replace(/\bClaude\b(?! Code)/g, agentName()));

const listeners = new Set<() => void>();
/** Hear about a change to the settings, such as a new agent name. */
export function onSettingsChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function cleanAgentName(v: unknown): string | null {
  if (v === null) return null;
  if (typeof v !== "string") throw new Error("The name must be text.");
  const name = v.replace(/\s+/g, " ").trim();
  if (name.length > MAX_AGENT_NAME) throw new Error(`Keep the name to ${MAX_AGENT_NAME} characters.`);
  return name && name !== DEFAULT_AGENT_NAME ? name : null;
}

/** Take a name set before it lived here (Home's own), unless one is set already. */
export function adoptAgentName(name: string): void {
  if (stored.agentName) return;
  const clean = cleanAgentName(name);
  if (clean) updateSettings({ agentName: clean });
}

/** Clod's own defaults for sessions it opens. */
export const clodDefaults = (): SessionSettings => stored.defaults ?? {};

/** What a new session gets when the page doesn't choose: Clod's defaults, then Claude Code's. */
export const sessionDefaults = (): SessionSettings => ({ ...defaultSettings(), ...clodDefaults() });

const minutes = (v: unknown, max: number): number | undefined | null => {
  if (v === null) return null; // back to .env's value
  if (v === undefined) return undefined;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 1 || n > max) throw new Error(`Pick a number of minutes from 1 to ${max}.`);
  return n;
};

export function currentSettings(): ClodSettings {
  return {
    defaults: clodDefaults(),
    claudeDefaults: defaultSettings(),
    idleCloseMinutes: config.idleCloseMinutes,
    liveWindowMinutes: config.liveWindowMinutes,
    modPanes: config.modPanes,
    timeZone: process.env.CLOD_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone,
    pluginDirs: config.pluginDirs,
    agentName: agentName(),
  };
}

export function updateSettings(body: Record<string, unknown>): ClodSettings {
  const next: Stored = { ...stored };
  if ("defaults" in body) {
    const d = cleanSettings(body.defaults);
    if (Object.keys(d).length) next.defaults = d;
    else delete next.defaults;
  }
  for (const [key, max] of [
    ["idleCloseMinutes", 24 * 60],
    ["liveWindowMinutes", 120],
  ] as const) {
    const v = minutes(body[key], max);
    if (v === null) delete next[key];
    else if (v !== undefined) next[key] = v;
  }
  if (typeof body.modPanes === "boolean") next.modPanes = body.modPanes;
  if ("agentName" in body) {
    const name = cleanAgentName(body.agentName);
    if (name) next.agentName = name;
    else delete next.agentName;
  }
  stored = next;
  fs.writeFileSync(file(), JSON.stringify(stored, null, 2));
  apply();
  for (const fn of listeners) fn();
  return currentSettings();
}

/** Change APP_PASSWORD in .env and in the running server. Sign-ins stay signed in. */
export function changePassword(current: unknown, next: unknown): void {
  if (!passwordMatches(current)) throw Object.assign(new Error("The current password isn't right."), { status: 403 });
  if (typeof next !== "string" || next.length < 8) throw Object.assign(new Error("Use at least 8 characters."), { status: 400 });
  if (/[\r\n]/.test(next)) throw Object.assign(new Error("A password can't have line breaks."), { status: 400 });
  const envFile = path.join(ROOT, ".env");
  const lines = fs.existsSync(envFile) ? fs.readFileSync(envFile, "utf8").split(/\r?\n/) : [];
  const at = lines.findIndex((l) => /^APP_PASSWORD=/.test(l));
  if (at >= 0) lines[at] = `APP_PASSWORD=${next}`;
  else lines.splice(lines.length && lines[lines.length - 1] === "" ? lines.length - 1 : lines.length, 0, `APP_PASSWORD=${next}`);
  fs.writeFileSync(envFile, lines.join("\n"), { mode: 0o600 });
  config.password = next;
  process.env.APP_PASSWORD = next;
}

export function registerSettings(app: Express): void {
  app.get("/api/settings", requireAuth, (_req, res) => res.json(currentSettings()));
  app.patch("/api/settings", requireAuth, (req, res) => {
    try {
      res.json(updateSettings((req.body ?? {}) as Record<string, unknown>));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });
  app.post("/api/settings/password", requireOwner, (req, res) => {
    try {
      changePassword(req.body?.current, req.body?.next);
      res.json({ ok: true });
    } catch (err) {
      res.status((err as { status?: number }).status ?? 400).json({ error: (err as Error).message });
    }
  });
}
