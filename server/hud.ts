import fs from "node:fs";
import path from "node:path";
import type { Express } from "express";
import { requireAuth } from "./auth.js";
import { config } from "./config.js";
import { contextNote, hudSwitches, keepSettings } from "./clod-settings.js";
import { storedContext, wantsWindow } from "./context.js";
import { gifKey } from "./gifs.js";
import { dayPart, homeNoteOn, mantelStale } from "./home-note.js";
import type { HomeState } from "./home.js";
import { homeBackend } from "./home-tools.js";
import type { LedgerDay, Sticker } from "./keep.js";
import { localParts } from "./keep-check.js";
import { keepNoteOn } from "./keep-note.js";
import { keepBackend } from "./keep-tools.js";
import { pendingNotes } from "./library.js";
import type { ContextInfo, DeviceKind, HudPart } from "./protocol.js";
import { replyRings } from "./push.js";
import { routinesNow } from "./routine-tools.js";
import { speaking } from "./speak.js";
import { comingLine, composeHud, deviceWords, fromLine, homeLine, leftForYou, modsLine, reachLine, reachOf, themLine, timeWords, todayLine, windowLine, type FromItem, type HudLine, type ReachId } from "./hud-parts.js";

// The agent's HUD: a glance around the room that comes with a message, hidden from the person.
// What each line says is in hud-parts.ts; this file decides when, and remembers what was told.
//
//   - Whole when they're back after an hour or more, in a new chat, and after the window was
//     compacted (a summary loses the room). A routine's run gets the time, where the person is and
//     whether a reply rings their phone, and the rest when it hasn't been whole for an hour.
//   - In between, only what changed: a reaction, their card, a door ticked, another device. Nothing
//     changed means nothing comes, so the HUD never becomes wallpaper.
//   - Each line has a switch: Settings › General › the HUD's group, and Settings › Keep for the day.
//
// What was told lives in data/hud.json: times, keys and the last HUD, never a count or a score.
//
//   GET /api/hud   { text, at }   the last HUD on this machine, or with no `at`, what one would say now

/** Apart this long, they're "back", and the HUD comes whole. */
const APART_MS = 3_600_000;
const MAX_SESSIONS = 500;
const MAX_TOLD = 300;

interface SessionState {
  /** When the two last talked here. */
  talked?: string;
  /** When the HUD last came whole. */
  whole?: string;
  /** What each line said last, by its key. */
  keys?: Partial<Record<HudPart, string>>;
  device?: DeviceKind;
  /** How full the window was when last told. */
  window?: number;
  /** Compacted since the last HUD. */
  squished?: boolean;
  /** The mods' status lines, for the first message after Claude Code starts again. */
  mods?: Record<string, string>;
}

interface Stored {
  sessions: Record<string, SessionState>;
  talked?: string;
  used: Partial<Record<ReachId, string>>;
  /** Keys of things they left that were told already, in any chat. */
  told: string[];
  latest?: { text: string; at: string };
}

const file = () => path.join(config.dataDir, "hud.json");
let stored: Stored | null = null;

function state(): Stored {
  if (stored) return stored;
  let raw: Partial<Stored> = {};
  try {
    raw = JSON.parse(fs.readFileSync(file(), "utf8")) as Partial<Stored>;
  } catch {
    // None yet, or unreadable: the next HUD is simply a whole one.
  }
  const obj = <T>(v: unknown): T => (v && typeof v === "object" && !Array.isArray(v) ? v : {}) as T;
  stored = { ...raw, sessions: obj(raw.sessions), used: obj(raw.used), told: Array.isArray(raw.told) ? raw.told : [] };
  return stored;
}

function save(): void {
  const s = state();
  const ids = Object.keys(s.sessions);
  for (const id of ids.slice(0, Math.max(0, ids.length - MAX_SESSIONS))) delete s.sessions[id];
  s.told = s.told.slice(-MAX_TOLD);
  try {
    fs.mkdirSync(config.dataDir, { recursive: true });
    const tmp = `${file()}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 });
    fs.renameSync(tmp, file());
  } catch (err) {
    console.warn(`[hud] couldn't keep what was told: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// ---- What the rest of Resonant knows ----

interface Sources {
  /** An open page can search for GIFs. */
  gifs: () => boolean;
  /** Another machine passes this one's notifications on. */
  passedOn: () => boolean;
}
let sources: Sources = { gifs: () => false, passedOn: () => false };
/** The hub hands over what only it knows. */
export function setHudSources(s: Sources): void {
  sources = s;
}

const VOICE_WAIT_MS = 700;
let voiceWorks = false;
/** Whether a voice note can be spoken now. A voice server that's slow to say keeps its last answer. */
async function canSpeak(): Promise<boolean> {
  const asked = speaking
    .speaker()
    .ready()
    .then((r) => (voiceWorks = r.ready))
    .catch(() => (voiceWorks = false));
  return Promise.race([asked, new Promise<boolean>((r) => setTimeout(() => r(voiceWorks), VOICE_WAIT_MS).unref())]);
}

/** The HUD lines turned on here: what the orientation says the HUD is a glance at. */
export function hudParts(): HudPart[] {
  const on = hudSwitches();
  const home = homeBackend() !== null;
  const all: [HudPart, boolean][] = [
    ["time", on.time],
    ["window", contextNote() !== "off"],
    ["them", on.them && home],
    ["from", on.from],
    ["home", homeNoteOn()],
    ["today", keepNoteOn()],
    ["coming", on.coming],
    ["mods", on.mods],
    ["reach", on.reach],
  ];
  return all.filter(([, yes]) => yes).map(([part]) => part);
}

/** Read without letting one unreadable store take the HUD, or the message, down with it. */
function attempt<T>(read: () => T): T | null {
  try {
    return read();
  } catch {
    return null;
  }
}

/** A session, as the HUD needs to know it. */
export interface HudSession {
  sessionId: string | null;
  /** Begun just now, not carried on. */
  fresh?: boolean;
  context?: ContextInfo | null;
  device?: DeviceKind | null;
  /** The mods' status lines, by plugin. */
  mods?: Map<string, string> | null;
}

export interface HudMoment {
  /** The person wrote, a routine woke the agent, or something else began the turn (a reply made again, a restart picked up). */
  who: "person" | "routine" | "other";
  device?: DeviceKind;
  /** Doors their greeting ticked just now. */
  greeted?: string[];
  /** Reactions waiting, in a few words each. */
  reactions?: string[];
}

interface Built {
  text: string;
  /** Write down that it was told. */
  mark: () => void;
}

async function build(session: HudSession, s: SessionState, m: HudMoment, now: Date, always = false): Promise<Built> {
  const all = state();
  const parts = new Set(hudParts());
  const at = now.getTime();
  const since = (iso?: string) => (iso ? at - (Date.parse(iso) || 0) : Infinity);
  const back = m.who === "person" && since(s.talked) >= APART_MS;
  const whole = always || Boolean(s.squished) || back || (m.who === "routine" && since(s.whole) >= APART_MS);

  const home = attempt(() => homeBackend()?.get() ?? null) as HomeState | null;
  const keepOn = keepSettings();
  const keep = keepOn.on ? keepBackend() : null;
  const day = keep && keepOn.shelves.includes("ledger") ? (attempt(() => keep.day(undefined, "agent")) as LedgerDay | null) : null;
  const stickers: Sticker[] = (keep && keepOn.shelves.includes("stickers") && attempt(() => keep.stickerBook().stickers)) || [];

  const lines: HudLine[] = [];
  const keys: Partial<Record<HudPart, string>> = {};
  /** Shown when whole, or when it says something new since. */
  const add = (line: HudLine | null, force = false) => {
    if (!line) return;
    keys[line.part] = line.key;
    if (whole || force || (line.key !== "" && line.key !== s.keys?.[line.part])) lines.push(line);
  };
  const near = m.who !== "other" || whole;

  const window = session.context ?? null;
  const tellWindow = parts.has("window") && wantsWindow(contextNote(), window, whole ? null : (s.window ?? null));
  if (tellWindow) lines.push(windowLine(window));

  if (near && parts.has("them") && home) add(themLine(home, now));

  let left: FromItem[] = [];
  if (parts.has("from")) {
    const told = new Set(all.told);
    if (near) left = leftForYou(home, day, stickers, now).filter((i) => !told.has(i.key) || (whole && i.waits));
    const line = fromLine(m.reactions ?? [], left);
    if (line) lines.push(line);
  }

  const part = dayPart(now).key;
  const ask = Boolean(home) && mantelStale(home!, now) && home!.checks.lineFor !== part;
  if (near && parts.has("home") && home && (whole || ask)) lines.push(homeLine(home, ask, now));

  if (near && parts.has("today") && day) add(todayLine(day, m.greeted), Boolean(m.greeted?.length));
  if (near && parts.has("coming")) add(comingLine(home, day, attempt(routinesNow), session.sessionId, now));
  if (near && parts.has("mods")) add(modsLine(session.mods?.size ? session.mods : Object.entries(s.mods ?? {})));

  if (parts.has("reach") && whole) {
    const works: ReachId[] = ["background"];
    if (await canSpeak()) works.push("voice");
    if (m.who !== "routine") {
      works.push("react");
      if (gifKey() && sources.gifs()) works.push("gif");
    }
    if (home) works.push("home");
    if (keep) works.push("keep");
    const line = reachLine(works, all.used, now);
    if (line) lines.push(line);
  }

  const moved = Boolean(m.device && s.device && m.device !== s.device);
  let top = "";
  if (parts.has("time")) {
    if (m.who === "routine") {
      const here = attempt(routinesNow)?.presence;
      top = timeWords({ now, squished: s.squished, routine: { lastSeenAt: here?.lastSeenAt ?? null, awayMinutes: here?.awayMinutes ?? 0, rings: attempt(() => replyRings(now)), passedOn: sources.passedOn() } });
    } else if (whole) {
      // A chat from before there was a HUD: how long ago they talked isn't known.
      top = timeWords({ now, squished: s.squished, talked: s.talked ?? (session.fresh ? null : undefined), talkedAnywhere: all.talked, device: m.device ?? session.device });
    } else if (lines.length || moved) {
      top = localParts(now).time + (moved ? ` · ${deviceWords(m.device!)} now` : "");
    }
  }

  const text = composeHud(top, lines);
  return {
    text,
    mark: () => {
      s.keys = { ...s.keys, ...keys };
      if (m.device) s.device = m.device;
      if (whole) {
        s.whole = now.toISOString();
        delete s.squished;
        // Less full than last told (compacted): count from here again.
        delete s.window;
      }
      if (tellWindow) s.window = window.percent;
      all.told.push(...left.map((i) => i.key).filter((k) => !all.told.includes(k)));
      if (ask && parts.has("home") && near) attempt(() => homeBackend()?.markLine(part));
      if (text) all.latest = { text, at: now.toISOString() };
    },
  };
}

/** One session's HUD: what it was told, and what to tell it next. The runner holds one. */
export class SessionHud {
  private own: SessionState = {};
  private id: string | null = null;
  /** The person began the turn that's running. */
  private talking = false;

  constructor(
    private readonly session: () => HudSession,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** This session's state, kept under its id as soon as it has one. After /clear it has another, and begins anew. */
  private mine(): SessionState {
    const { sessionId } = this.session();
    if (sessionId === this.id) return this.own;
    const { sessions } = state();
    if (this.id === null && Object.keys(this.own).length && sessionId) this.own = { ...sessions[sessionId], ...this.own };
    else this.own = sessionId ? { ...sessions[sessionId] } : {};
    this.id = sessionId;
    return this.own;
  }

  private keep(): void {
    const s = this.mine();
    if (this.id) {
      const { sessions } = state();
      // Newest last, so the oldest go first when there are too many.
      delete sessions[this.id];
      sessions[this.id] = s;
    }
    save();
  }

  /** The HUD for the message that begins a turn now, or "" when there's nothing to say. Never throws: the message comes first. */
  async next(m: HudMoment): Promise<string> {
    const s = this.mine();
    const now = this.now();
    let text = "";
    try {
      const built = await build(this.session(), s, m, now);
      built.mark();
      text = built.text;
    } catch (err) {
      console.warn(`[hud] ${err instanceof Error ? err.message : String(err)}`);
    }
    this.talking = m.who === "person";
    if (this.talking) s.talked = state().talked = now.toISOString();
    this.keep();
    return text;
  }

  /** The turn ended. */
  turnEnded(): void {
    const s = this.mine();
    if (this.talking) s.talked = state().talked = this.now().toISOString();
    this.talking = false;
    const { mods } = this.session();
    if (mods?.size) s.mods = Object.fromEntries(mods);
    else delete s.mods;
    this.keep();
  }

  /** The window was compacted: the next HUD comes whole. */
  squished(): void {
    this.mine().squished = true;
    this.keep();
  }

  /** The agent used a tool: "In reach" starts from the ones it hasn't used in a while. */
  used(tool: string): void {
    const id = reachOf(tool);
    if (id) state().used[id] = this.now().toISOString();
  }
}

/** The whole HUD for a session as it would read now. Nothing counts as told. */
export async function hudPeek(session: HudSession, now = new Date()): Promise<string> {
  const { sessionId } = session;
  const s: SessionState = { ...(sessionId ? state().sessions[sessionId] : {}) };
  const context = session.context ?? (sessionId ? await storedContext(sessionId) : null);
  const waiting = sessionId ? await pendingNotes(sessionId).catch(() => []) : [];
  const built = await build({ ...session, context, device: session.device ?? s.device }, s, { who: "person", reactions: waiting.flatMap((n) => n.hud ?? []) }, now, true);
  return built.text;
}

export function registerHud(app: Express): void {
  app.get("/api/hud", requireAuth, async (_req, res, next) => {
    try {
      res.json(state().latest ?? { text: await hudPeek({ sessionId: null }) });
    } catch (err) {
      next(err);
    }
  });
}
