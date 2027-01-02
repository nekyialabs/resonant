import fs from "node:fs";
import path from "node:path";
import type { Express } from "express";
import { config, ROOT } from "./config.js";
import { deviceIdOf, passwordMatches, requireAuth, requireOwner, setSessionCookie, signOutEverywhere } from "./auth.js";
import { revokeAllDevices } from "./devices.js";
import { cleanSettings, defaultSettings } from "./models.js";
import { HUD_SWITCHES, type ClodSettings, type ContextNoteMode, type HudSwitches, type SessionSettings, type VoiceListening } from "./protocol.js";
import { recommendedSpeech, SPEECH_MODELS, speechModelInstalled } from "./listen/speech.js";

// Settings this machine's Resonant keeps for itself, changed from Settings on the page.
//
//   GET   /api/settings           what's set now
//   PATCH /api/settings           { defaults?, idleCloseMinutes?, liveWindowMinutes?, modPanes?, agentName?, tellAgent?, contextNote?, homeNote?, hud?, claudeArtifacts?, noResume?, voiceListening?, tellVoicesApart?, speechModel?, carryOn? }
//   POST  /api/settings/password  { current, next }  (signed-in owner only, never a peer key)
//
// They live in data/settings.json and win over the matching lines in .env. Defaults are
// Resonant's own: a session Resonant opens uses them when the page doesn't pick, ahead of the
// model and effort in Claude Code's settings.json, which the terminal keeps using.

type Stored = {
  defaults?: SessionSettings;
  idleCloseMinutes?: number;
  liveWindowMinutes?: number;
  modPanes?: boolean;
  agentName?: string;
  /** false: sessions don't get Resonant's "your space" orientation (agent-guide.ts). On unless turned off. */
  tellAgent?: boolean;
  /** When the agent hears how full its context is. "half" unless set. */
  contextNote?: ContextNoteMode;
  /** false: no "You, Home" line in the HUD (hud.ts). On unless turned off. */
  homeNote?: boolean;
  /** The HUD's other lines that are turned off (hud.ts). */
  hud?: Partial<HudSwitches>;
  /** true: sessions get Claude Code's own Artifact tool, for pages on claude.ai (claude-artifacts.ts). Off unless turned on. */
  claudeArtifacts?: boolean;
  noResume?: string[];
  /** false: a restart doesn't pick up the turns it cut off (turns.ts). On unless turned off. */
  carryOn?: boolean;
  /** false: no terminal on this machine. On unless switched off. */
  terminal?: boolean;
  /** true: paired machines may open shells here too. Off unless switched on here. */
  terminalPeers?: boolean;
  /** A shell id from terminal.ts shellChoices(); the machine's usual shell when unset. */
  terminalShell?: string;
  /** "full": voice messages are listened to in full. Just the words unless turned on. */
  voiceListening?: VoiceListening;
  /** true: recordings with more than one person talking say who says what, as "voice 1", "voice 2" (listen/voices.ts). Off unless turned on. */
  tellVoicesApart?: boolean;
  /** The speech model this machine picked (listen/speech.ts SPEECH_MODELS). "auto" unless set. */
  speechModel?: string;
  /** Keep on this machine (keep-routes.ts): off unless turned on, and which shelves it shows. */
  keep?: { on: boolean; shelves: string[]; note?: false };
};

/**
 * Home sessions: sessions an agent lives in, run by another app (the Desktop app, a terminal).
 * Resonant lists them and shows them, but never starts Claude Code on them: no sending, no
 * regenerating, no forking. Each machine keeps its own list in data/settings.json (Settings ›
 * General); there are none until one is added.
 */
const MAX_NO_RESUME = 200;
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

/** Whether sessions here get Claude Code's Artifact tool, to publish and read pages on claude.ai. */
export const claudeArtifacts = (): boolean => stored.claudeArtifacts === true;
/** How voice messages sent to this machine are heard: just the words, or in full. */
export const voiceListening = (): VoiceListening => (stored.voiceListening === "full" ? "full" : "words");

/** Whether more than one voice in a recording is told apart. */
export const tellVoicesApart = (): boolean => stored.tellVoicesApart === true;

/** The speech model this machine picked: "auto", or one of SPEECH_MODELS. */
export const speechModel = (): string => (stored.speechModel && SPEECH_MODELS[stored.speechModel] ? stored.speechModel : "auto");

let speechStatus: () => string | null = () => null;
/** Where Settings reads what writes the words down right now (hearing.ts). */
export function setSpeechStatus(fn: () => string | null): void {
  speechStatus = fn;
}

/** Whether sessions here start with Resonant's orientation at the end of the system prompt. */
export const tellAgent = (): boolean => stored.tellAgent !== false;

/** Whether a restart picks up the turns it cut off. */
export const carryOnAfterRestart = (): boolean => stored.carryOn !== false;

/** What a machine does when it hasn't chosen: tell the agent once its window is past half full. */
export const DEFAULT_CONTEXT_NOTE: ContextNoteMode = "half";
const CONTEXT_NOTES: ContextNoteMode[] = ["always", "half", "off"];

/** When sessions here hear how full their context window is, with each message. */
export const contextNote = (): ContextNoteMode => stored.contextNote ?? DEFAULT_CONTEXT_NOTE;

/** Whether the HUD shows the agent how it looks on Home (hud.ts). */
export const homeNoteSetting = (): boolean => stored.homeNote !== false;

/** The HUD's lines with a switch of their own (hud.ts): on unless turned off. */
export const hudSwitches = (): HudSwitches => Object.fromEntries(HUD_SWITCHES.map((p) => [p, stored.hud?.[p] !== false])) as HudSwitches;

const listeners = new Set<(changed: string[]) => void>();
/** Hear about a change to the settings, such as a new agent name, with the names of the parts sent. */
export function onSettingsChange(fn: (changed: string[]) => void): () => void {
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

/** Sessions Resonant shows but never opens (home sessions run by another app). */
export const noResume = (): string[] => stored.noResume ?? [];
export const isNoResume = (sessionId: string): boolean => noResume().some((id) => id.toLowerCase() === sessionId.toLowerCase());

/** Make one session a home session, or let Resonant open it again. Other ids stay as they are. */
export function setHomeSession(sessionId: unknown, home: unknown): ClodSettings {
  const [id] = cleanNoResume([sessionId]);
  const rest = noResume().filter((x) => x !== id);
  return updateSettings({ noResume: home === false ? rest : [...rest, id!] });
}

/** What Resonant says when asked to open a home session. */
export const NO_RESUME_MESSAGE = "This is a home session that runs in another app. Resonant shows it but won't open it.";

function cleanNoResume(v: unknown): string[] {
  if (!Array.isArray(v)) throw new Error("noResume must be a list of session ids.");
  const ids = [...new Set(v.map((x) => (typeof x === "string" ? x.trim().toLowerCase() : "")))];
  const bad = ids.find((id) => !SESSION_ID.test(id));
  if (bad !== undefined) throw new Error(`Not a session id: ${bad || "(empty)"}`);
  if (ids.length > MAX_NO_RESUME) throw new Error(`Keep the list to ${MAX_NO_RESUME} sessions.`);
  return ids;
}

/** Resonant's own defaults for sessions it opens. */
export const clodDefaults = (): SessionSettings => stored.defaults ?? {};

/** What a new session gets when the page doesn't choose: Resonant's defaults, then Claude Code's. */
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
    timeZone: process.env.RESONANT_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone,
    pluginDirs: config.pluginDirs,
    agentName: agentName(),
    tellAgent: tellAgent(),
    contextNote: contextNote(),
    homeNote: homeNoteSetting(),
    hud: hudSwitches(),
    claudeArtifacts: claudeArtifacts(),
    noResume: noResume(),
    carryOn: carryOnAfterRestart(),
    voiceListening: voiceListening(),
    tellVoicesApart: tellVoicesApart(),
    speechModel: speechModel(),
    speechModels: Object.entries(SPEECH_MODELS).map(([id, m]) => ({
      id,
      label: m.label,
      mb: m.mb,
      english: Boolean(m.english),
      installed: speechModelInstalled(config.dataDir, id),
      recommended: id === recommendedSpeech(),
    })),
    speechStatus: speechStatus(),
  };
}

/** The side panel's terminal on this machine (terminal.ts). */
export const terminalSettings = () => ({ enabled: stored.terminal !== false, peers: stored.terminalPeers === true, shell: stored.terminalShell ?? null });

/**
 * Change the terminal settings. Not part of PATCH /api/settings: terminal.ts's own route checks
 * who's asking, because only someone signed in here may switch shells on.
 */
export function setTerminalSettings(t: { enabled?: boolean; peers?: boolean; shell?: string | null }): void {
  const next: Stored = { ...stored };
  if (t.enabled === true) delete next.terminal;
  else if (t.enabled === false) next.terminal = false;
  if (t.peers === true) next.terminalPeers = true;
  else if (t.peers === false) delete next.terminalPeers;
  if (t.shell === null) delete next.terminalShell;
  else if (t.shell !== undefined) next.terminalShell = t.shell;
  stored = next;
  fs.writeFileSync(file(), JSON.stringify(stored, null, 2));
}

/** Keep's shelves, in the order they're built. */
export const KEEP_SHELVES = ["ledger", "shelf", "stickers"] as const;

/** Keep on this machine: off unless turned on here. Never synced to another machine. */
export const keepSettings = (): KeepSettings => ({
  on: stored.keep?.on === true,
  shelves: (stored.keep?.shelves ?? [...KEEP_SHELVES]).filter((s) => (KEEP_SHELVES as readonly string[]).includes(s)),
  // The day in the HUD (hud.ts): on with the Ledger unless turned off.
  note: stored.keep?.note !== false,
});

export interface KeepSettings {
  on: boolean;
  shelves: string[];
  /** The agent's HUD says how the day stands in the Ledger. */
  note: boolean;
}

/** Turn Keep on or off here, or pick its shelves. Its own route (keep-routes.ts), owner only. */
export function setKeepSettings(k: { on?: unknown; shelves?: unknown; note?: unknown }): KeepSettings {
  const cur = keepSettings();
  if (k.on !== undefined && typeof k.on !== "boolean") throw new Error("on is true or false.");
  if (k.note !== undefined && typeof k.note !== "boolean") throw new Error("note is true or false.");
  let shelves = cur.shelves;
  if (k.shelves !== undefined) {
    if (!Array.isArray(k.shelves) || k.shelves.some((s) => !(KEEP_SHELVES as readonly string[]).includes(s as string))) throw new Error(`Shelves are some of: ${KEEP_SHELVES.join(", ")}.`);
    shelves = KEEP_SHELVES.filter((s) => (k.shelves as string[]).includes(s));
  }
  const note = (k.note as boolean | undefined) ?? cur.note;
  stored = { ...stored, keep: { on: (k.on as boolean | undefined) ?? cur.on, shelves, ...(note ? {} : { note: false }) } };
  fs.writeFileSync(file(), JSON.stringify(stored, null, 2));
  for (const fn of listeners) fn(["keep"]);
  return keepSettings();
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
  if (typeof body.tellAgent === "boolean") {
    if (body.tellAgent) delete next.tellAgent;
    else next.tellAgent = false;
  }
  if (typeof body.carryOn === "boolean") {
    if (body.carryOn) delete next.carryOn;
    else next.carryOn = false;
  }
  if ("contextNote" in body) {
    const v = body.contextNote;
    if (v !== null && !CONTEXT_NOTES.includes(v as ContextNoteMode)) throw new Error('contextNote is "always", "half" or "off".');
    if (v === null || v === DEFAULT_CONTEXT_NOTE) delete next.contextNote;
    else next.contextNote = v as ContextNoteMode;
  }
  if (typeof body.homeNote === "boolean") {
    if (body.homeNote) delete next.homeNote;
    else next.homeNote = false;
  }
  if (body.hud && typeof body.hud === "object") {
    // Only the lines given change; only those turned off are kept.
    const off = { ...stored.hud };
    for (const part of HUD_SWITCHES) {
      const on = (body.hud as Record<string, unknown>)[part];
      if (on === true) delete off[part];
      else if (on === false) off[part] = false;
    }
    if (Object.keys(off).length) next.hud = off;
    else delete next.hud;
  }
  if (typeof body.claudeArtifacts === "boolean") {
    if (body.claudeArtifacts) next.claudeArtifacts = true;
    else delete next.claudeArtifacts;
  }
  if (body.voiceListening === "full") next.voiceListening = "full";
  else if (body.voiceListening === "words") delete next.voiceListening;
  if (typeof body.tellVoicesApart === "boolean") {
    if (body.tellVoicesApart) next.tellVoicesApart = true;
    else delete next.tellVoicesApart;
  }
  if ("speechModel" in body) {
    const v = body.speechModel;
    if (v === null || v === "auto") delete next.speechModel;
    else if (typeof v === "string" && SPEECH_MODELS[v]) next.speechModel = v;
    else throw new Error(`speechModel is "auto" or one of ${Object.keys(SPEECH_MODELS).join(", ")}.`);
  }
  if ("agentName" in body) {
    const name = cleanAgentName(body.agentName);
    if (name) next.agentName = name;
    else delete next.agentName;
  }
  if ("noResume" in body) next.noResume = cleanNoResume(body.noResume);
  stored = next;
  fs.writeFileSync(file(), JSON.stringify(stored, null, 2));
  apply();
  for (const fn of listeners) fn(Object.keys(body));
  return currentSettings();
}

/** Change APP_PASSWORD in .env and in the running server. The route then signs other devices out. */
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
  // One session on or off the home list, from its row or the palette: no read-modify-write in the page.
  app.put("/api/settings/home-sessions/:id", requireAuth, (req, res) => {
    try {
      res.json(setHomeSession(String(req.params.id), (req.body as { home?: unknown } | undefined)?.home !== false));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });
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
      // Every other device signs in again with the new password (or a passkey); this one stays in.
      // iPhone apps are disconnected too: whoever had the old password could have added one.
      const device = deviceIdOf(req);
      revokeAllDevices(device ?? undefined);
      signOutEverywhere();
      if (!device) setSessionCookie(req, res);
      res.json({ ok: true });
    } catch (err) {
      res.status((err as { status?: number }).status ?? 400).json({ error: (err as Error).message });
    }
  });
}
