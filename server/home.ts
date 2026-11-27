import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import { isHeard, type HearResult } from "./hearing.js";

// Home: the page for the two of you on one machine. Claude's mantel (orb, face, note, room),
// Claude's own card (mood and thoughts), your card, notes between you (capped), countdowns,
// things Claude made for you, the topics you keep coming back to, and the cards Claude pins
// for the Command page. Ideas from Resonant's Home; the code is new.
//
// Everything lives in data/home.json, files (audio, selfie) in data/home-files/. Sessions on
// this machine change it through the home tools (home-tools.ts); the page through home-routes.ts.

export const ORB_COLORS = ["amber", "lavender", "teal", "gold", "rose", "violet", "deep-red", "white", "black", "dim"] as const;
export const ORB_SHAPES = ["sphere", "crescent", "pulse", "cluster", "ember", "spire", "halo", "fracture"] as const;
export const ORB_INTENSITIES = ["dull", "normal", "bright", "neon"] as const;
export const ORB_MOTIONS = ["slow-drift", "hold-steady", "fast-flicker", "surge", "tremor"] as const;
export const ROOMS = ["hearth", "workshop", "kitchen", "den", "guest-room", "garden"] as const;
export const CARD_FIELDS = ["outfit", "nails", "hair", "energy", "room", "note"] as const;
export const PIN_KINDS = ["needs-you", "status", "note"] as const;

/** Notes kept on the wall from each side. A new one past this moves the oldest to "earlier". */
export const NOTES_PER_SIDE = 6;
/** Days an earlier note (and its audio) is kept before it is deleted. */
export const EARLIER_DAYS = 30;
export const MAX_COUNTDOWNS = 12;
export const MAX_MADE = 8;
export const MAX_CIRCLING = 6;
export const MAX_PINS = 12;
/** Audio and pictures: 10 MB each. */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

export type OrbColor = (typeof ORB_COLORS)[number];
export type Room = (typeof ROOMS)[number];
export type CardField = (typeof CARD_FIELDS)[number];
export type PinKind = (typeof PIN_KINDS)[number];

/** Who changed something: Claude from a session, or you on the page. */
export type By = { kind: "claude"; sessionId: string | null } | { kind: "you" };

export interface Orb {
  color: OrbColor;
  shape: (typeof ORB_SHAPES)[number] | null;
  intensity: (typeof ORB_INTENSITIES)[number] | null;
  motion: (typeof ORB_MOTIONS)[number] | null;
  blend: OrbColor | null;
}

export interface Mantel {
  orb: Orb | null;
  face: string | null;
  note: string | null;
  room: Room | null;
  roomSince: string | null;
  mood: string | null;
  thoughts: string | null;
  by: By | null;
  updatedAt: string | null;
}

export interface HomeFile {
  id: string;
  name: string;
  mime: string;
  bytes: number;
}

export interface Note {
  id: string;
  from: "claude" | "you";
  text: string;
  audio: HomeFile | null;
  /** What was said in a voice note, so Claude can read it. */
  transcript: string | null;
  /** What Clod heard in the audio (sounds, voices, instruments), or why it couldn't listen. */
  heard?: HearResult | null;
  sessionId: string | null;
  createdAt: string;
  editedAt: string | null;
  /** When it left the wall for "earlier notes". */
  retiredAt?: string;
}

export interface Countdown {
  id: string;
  label: string;
  /** YYYY-MM-DD */
  date: string;
}

export interface Made {
  id: string;
  title: string;
  why: string;
  /**
   * An artifact id in this machine's library, a file path, or a session. A file carries the
   * copy Clod keeps of it (server/sent-files.ts), which the page opens.
   */
  link: { kind: "artifact" | "file" | "session"; ref: string; file?: { id: string; name: string; mime: string; bytes: number } } | null;
  sessionId: string | null;
  createdAt: string;
}

export interface Circling {
  id: string;
  topic: string;
  sessionIds: string[];
  updatedAt: string;
}

export interface Pin {
  id: string;
  kind: PinKind;
  title: string;
  body: string | null;
  sessionId: string | null;
  createdAt: string;
  updatedAt: string;
  expiresAt: string | null;
}

export interface Card {
  fields: Partial<Record<CardField, string>>;
  selfie: HomeFile | null;
  by: By | null;
  updatedAt: string | null;
}

export interface HomeState {
  companion: string;
  mantel: Mantel;
  card: Card;
  notes: Note[];
  earlier: Note[];
  countdowns: Countdown[];
  made: Made[];
  circling: Circling[];
  pins: Pin[];
}

export class Invalid extends Error {}
export class NotFound extends Error {
  constructor(what = "That") {
    super(`${what} isn't there any more.`);
  }
}

const EMPTY_MANTEL: Mantel = { orb: null, face: null, note: null, room: null, roomSince: null, mood: null, thoughts: null, by: null, updatedAt: null };

function empty(): HomeState {
  return {
    companion: "Claude",
    mantel: { ...EMPTY_MANTEL },
    card: { fields: {}, selfie: null, by: null, updatedAt: null },
    notes: [],
    earlier: [],
    countdowns: [],
    made: [],
    circling: [],
    pins: [],
  };
}

const id = () => crypto.randomBytes(6).toString("hex");
const now = () => new Date().toISOString();

export function text(value: unknown, max: number, what: string): string {
  if (typeof value !== "string") throw new Invalid(`${what} must be text.`);
  const t = value.trim();
  if (!t) throw new Invalid(`${what} is empty.`);
  if (t.length > max) throw new Invalid(`${what} is longer than ${max} characters.`);
  return t;
}

function oneOf<T extends string>(list: readonly T[], value: unknown, what: string): T {
  if (typeof value === "string" && (list as readonly string[]).includes(value)) return value as T;
  throw new Invalid(`${what} must be one of: ${list.join(", ")}.`);
}

function isDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export interface MantelPatch {
  orb?: Partial<Orb> | null;
  face?: string | null;
  note?: string | null;
  room?: string | null;
  mood?: string | null;
  thoughts?: string | null;
}

/** Where the agent's name lives when it isn't Home's own (Settings, per machine). */
export interface AgentNameSource {
  get(): string;
  set(name: string): void;
}

export class HomeStore {
  private state: HomeState;
  private readonly file: string;
  readonly filesDir: string;

  constructor(
    dir = config.dataDir,
    private readonly changed: () => void = () => {},
    private readonly agent?: AgentNameSource,
  ) {
    this.file = path.join(dir, "home.json");
    this.filesDir = path.join(dir, "home-files");
    this.state = this.load();
    this.sweep();
  }

  /** Everything, after dropping expired pins and old earlier notes. */
  get(): HomeState {
    this.sweep();
    const state = structuredClone(this.state);
    if (this.agent) state.companion = this.agent.get();
    return state;
  }

  /** A name given on Home before the agent's name moved to Settings, or null. */
  get legacyCompanion(): string | null {
    const name = this.state.companion;
    return name && name !== empty().companion ? name : null;
  }

  setCompanion(name: unknown): void {
    const t = text(name, 40, "The name");
    if (this.agent) return this.agent.set(t);
    this.state.companion = t;
    this.commit();
  }

  // ── Claude's mantel and card ──

  setMantel(patch: MantelPatch, by: By): Mantel {
    const m = this.state.mantel;
    if (patch.orb !== undefined) {
      if (patch.orb === null) m.orb = null;
      else {
        const prev = m.orb;
        const o = patch.orb;
        m.orb = {
          color: o.color !== undefined ? oneOf(ORB_COLORS, o.color, "The orb colour") : (prev?.color ?? "amber"),
          shape: o.shape !== undefined ? (o.shape === null ? null : oneOf(ORB_SHAPES, o.shape, "The orb shape")) : (prev?.shape ?? null),
          intensity: o.intensity !== undefined ? (o.intensity === null ? null : oneOf(ORB_INTENSITIES, o.intensity, "The orb brightness")) : (prev?.intensity ?? null),
          motion: o.motion !== undefined ? (o.motion === null ? null : oneOf(ORB_MOTIONS, o.motion, "The orb motion")) : (prev?.motion ?? null),
          blend: o.blend !== undefined ? (o.blend === null ? null : oneOf(ORB_COLORS, o.blend, "The second colour")) : (prev?.blend ?? null),
        };
      }
    }
    if (patch.face !== undefined) m.face = patch.face === null ? null : text(patch.face, 24, "The face");
    if (patch.note !== undefined) m.note = patch.note === null ? null : text(patch.note, 400, "The note");
    if (patch.mood !== undefined) m.mood = patch.mood === null ? null : text(patch.mood, 120, "The mood");
    if (patch.thoughts !== undefined) m.thoughts = patch.thoughts === null ? null : text(patch.thoughts, 1200, "The thoughts");
    if (patch.room !== undefined) {
      const room = patch.room === null ? null : oneOf(ROOMS, patch.room, "The room");
      if (room !== m.room) m.roomSince = room ? now() : null;
      m.room = room;
    }
    m.by = by;
    m.updatedAt = now();
    this.commit();
    return structuredClone(m);
  }

  clearMantel(by: By): void {
    this.state.mantel = { ...EMPTY_MANTEL, by, updatedAt: now() };
    this.commit();
  }

  // ── Your card ──

  setCard(fields: Partial<Record<string, string | null>>, by: By): Card {
    const card = this.state.card;
    for (const [key, value] of Object.entries(fields)) {
      const field = oneOf(CARD_FIELDS, key, "A card field");
      if (value === null || (typeof value === "string" && !value.trim())) delete card.fields[field];
      else card.fields[field] = text(value, field === "note" ? 400 : 120, `The ${field}`);
    }
    card.by = by;
    card.updatedAt = now();
    this.commit();
    return structuredClone(card);
  }

  setSelfie(file: HomeFile | null, by: By): void {
    const old = this.state.card.selfie;
    this.state.card.selfie = file;
    this.state.card.by = by;
    this.state.card.updatedAt = now();
    this.commit();
    if (old && old.id !== file?.id) this.removeFile(old.id);
  }

  // ── Notes between you ──

  addNote(input: { from: "claude" | "you"; text?: string | null; audio?: HomeFile | null; transcript?: string | null; sessionId?: string | null }): Note {
    const audio = input.audio ?? null;
    const body = input.text?.trim() ? text(input.text, 2000, "The note") : "";
    if (!body && !audio) throw new Invalid("A note needs words or audio.");
    const note: Note = {
      id: id(),
      from: input.from,
      text: body,
      audio,
      transcript: input.transcript?.trim() ? text(input.transcript, 8000, "The transcript") : null,
      sessionId: input.sessionId ?? null,
      createdAt: now(),
      editedAt: null,
    };
    this.state.notes.push(note);
    // Keep the wall small: past the limit, that side's oldest note moves to "earlier".
    const mine = this.state.notes.filter((n) => n.from === note.from);
    for (const old of mine.slice(0, Math.max(0, mine.length - NOTES_PER_SIDE))) this.retire(old.id);
    this.commit();
    if (audio) this.onAudioNote?.(structuredClone(note));
    return structuredClone(note);
  }

  /** Called after a note with audio is added, to listen to it. */
  onAudioNote: ((note: Note) => void) | null = null;

  /** Keep what Clod heard in a note's audio. A note removed meanwhile is left alone. */
  setHeard(noteId: string, heard: HearResult): boolean {
    const note = [...this.state.notes, ...this.state.earlier].find((n) => n.id === noteId);
    if (!note || !note.audio) return false;
    note.heard = heard;
    this.commit();
    return true;
  }

  /** Notes whose audio hasn't been listened to yet (on start, and once hearing works). */
  unheard(): Note[] {
    return [...this.state.notes, ...this.state.earlier].filter((n) => n.audio && !isHeard(n.heard)).map((n) => structuredClone(n));
  }

  editNote(noteId: string, body: string, from: "claude" | "you"): Note {
    const note = this.state.notes.find((n) => n.id === noteId);
    if (!note) throw new NotFound("That note");
    if (note.from !== from) throw new Invalid(from === "claude" ? "That note is the person's; only they can change it." : `That note is ${this.get().companion}'s.`);
    note.text = text(body, 2000, "The note");
    note.editedAt = now();
    this.commit();
    return structuredClone(note);
  }

  /** Take a note off the wall for good (the dismiss that sticks), wall or earlier. */
  removeNote(noteId: string): void {
    const i = this.state.notes.findIndex((n) => n.id === noteId);
    const j = this.state.earlier.findIndex((n) => n.id === noteId);
    const gone = i >= 0 ? this.state.notes.splice(i, 1)[0] : j >= 0 ? this.state.earlier.splice(j, 1)[0] : null;
    if (!gone) throw new NotFound("That note");
    if (gone.audio) this.removeFile(gone.audio.id);
    this.commit();
  }

  /** Clear one side's notes from the wall (they go to "earlier"). */
  clearNotes(from: "claude" | "you"): number {
    const mine = this.state.notes.filter((n) => n.from === from);
    for (const n of mine) this.retire(n.id);
    this.commit();
    return mine.length;
  }

  private retire(noteId: string): void {
    const i = this.state.notes.findIndex((n) => n.id === noteId);
    if (i < 0) return;
    const [n] = this.state.notes.splice(i, 1);
    this.state.earlier.unshift({ ...n, retiredAt: now() });
  }

  // ── Countdowns ──

  addCountdown(label: unknown, date: unknown): Countdown {
    if (this.state.countdowns.length >= MAX_COUNTDOWNS) throw new Invalid(`There are already ${MAX_COUNTDOWNS} countdowns. Remove one first.`);
    const d = text(date, 10, "The date");
    if (!isDate(d)) throw new Invalid("The date must be YYYY-MM-DD.");
    const c: Countdown = { id: id(), label: text(label, 60, "The label"), date: d };
    this.state.countdowns.push(c);
    this.state.countdowns.sort((a, b) => a.date.localeCompare(b.date));
    this.commit();
    return c;
  }

  removeCountdown(cid: string): void {
    const before = this.state.countdowns.length;
    this.state.countdowns = this.state.countdowns.filter((c) => c.id !== cid);
    if (this.state.countdowns.length === before) throw new NotFound("That countdown");
    this.commit();
  }

  // ── Made for you ──

  addMade(input: { title: unknown; why: unknown; link?: Made["link"]; sessionId?: string | null }): Made {
    const m: Made = {
      id: id(),
      title: text(input.title, 80, "The title"),
      why: text(input.why, 200, "The why"),
      link: input.link ?? null,
      sessionId: input.sessionId ?? null,
      createdAt: now(),
    };
    this.state.made.unshift(m);
    this.state.made = this.state.made.slice(0, MAX_MADE);
    this.commit();
    return m;
  }

  removeMade(mid: string): void {
    const before = this.state.made.length;
    this.state.made = this.state.made.filter((m) => m.id !== mid);
    if (this.state.made.length === before) throw new NotFound("That card");
    this.commit();
  }

  // ── What you've been circling ──

  setCircling(input: { id?: string; topic: unknown; sessionIds?: string[] }): Circling {
    const topic = text(input.topic, 80, "The topic");
    const existing = input.id ? this.state.circling.find((c) => c.id === input.id) : this.state.circling.find((c) => c.topic.toLowerCase() === topic.toLowerCase());
    if (input.id && !existing) throw new NotFound("That topic");
    const sessionIds = [...new Set(input.sessionIds ?? existing?.sessionIds ?? [])].slice(0, 12);
    const c: Circling = { id: existing?.id ?? id(), topic, sessionIds, updatedAt: now() };
    this.state.circling = [c, ...this.state.circling.filter((x) => x.id !== c.id)].slice(0, MAX_CIRCLING);
    this.commit();
    return c;
  }

  removeCircling(cid: string): void {
    const before = this.state.circling.length;
    this.state.circling = this.state.circling.filter((c) => c.id !== cid);
    if (this.state.circling.length === before) throw new NotFound("That topic");
    this.commit();
  }

  // ── Cards for the Command page ──

  pin(input: { id?: string; kind?: unknown; title?: unknown; body?: unknown; expiresInMinutes?: number | null; sessionId?: string | null }): Pin {
    const existing = input.id ? this.state.pins.find((p) => p.id === input.id) : undefined;
    if (input.id && !existing) throw new NotFound("That card");
    if (!existing && this.state.pins.length >= MAX_PINS) throw new Invalid(`There are already ${MAX_PINS} cards. Update or remove one first.`);
    const expiresAt =
      input.expiresInMinutes === undefined ? (existing?.expiresAt ?? null) : input.expiresInMinutes === null ? null : new Date(Date.now() + input.expiresInMinutes * 60_000).toISOString();
    const p: Pin = {
      id: existing?.id ?? id(),
      kind: input.kind !== undefined ? oneOf(PIN_KINDS, input.kind, "The kind") : (existing?.kind ?? "note"),
      title: input.title !== undefined ? text(input.title, 100, "The title") : (existing?.title ?? text(undefined, 100, "The title")),
      body: input.body !== undefined ? (input.body === null ? null : text(input.body, 600, "The text")) : (existing?.body ?? null),
      sessionId: existing?.sessionId ?? input.sessionId ?? null,
      createdAt: existing?.createdAt ?? now(),
      updatedAt: now(),
      expiresAt,
    };
    this.state.pins = existing ? this.state.pins.map((x) => (x.id === p.id ? p : x)) : [...this.state.pins, p];
    this.commit();
    return p;
  }

  unpin(pid: string): void {
    const before = this.state.pins.length;
    this.state.pins = this.state.pins.filter((p) => p.id !== pid);
    if (this.state.pins.length === before) throw new NotFound("That card");
    this.commit();
  }

  // ── Files (audio, selfie) ──

  saveFile(name: string, mime: string, data: Buffer): HomeFile {
    if (!/^(audio|image)\/[a-z0-9.+-]+$/i.test(mime)) throw new Invalid("Only audio and pictures can go on the wall.");
    if (!data.length) throw new Invalid("The file is empty.");
    if (data.length > MAX_FILE_BYTES) throw new Invalid("The file is bigger than 10 MB.");
    const f: HomeFile = { id: id(), name: path.basename(name).slice(0, 120) || "file", mime: mime.toLowerCase(), bytes: data.length };
    fs.mkdirSync(this.filesDir, { recursive: true });
    fs.writeFileSync(path.join(this.filesDir, f.id), data);
    return f;
  }

  filePath(fid: string): string | null {
    if (!/^[0-9a-f]{12}$/.test(fid)) return null;
    const p = path.join(this.filesDir, fid);
    return fs.existsSync(p) ? p : null;
  }

  /** The file's details, if a note or the card still uses it. */
  fileInfo(fid: string): HomeFile | null {
    const all = [...this.state.notes, ...this.state.earlier].map((n) => n.audio);
    return [...all, this.state.card.selfie].find((f) => f?.id === fid) ?? null;
  }

  private removeFile(fid: string): void {
    const p = this.filePath(fid);
    if (p) {
      fs.rmSync(p, { force: true });
      fs.rmSync(`${p}.picture.png`, { force: true });
    }
  }

  /** Drop expired cards and earlier notes past their 30 days. */
  private sweep(): void {
    const t = Date.now();
    let dirty = false;
    const pins = this.state.pins.filter((p) => !p.expiresAt || Date.parse(p.expiresAt) > t);
    if (pins.length !== this.state.pins.length) {
      this.state.pins = pins;
      dirty = true;
    }
    const keep: Note[] = [];
    for (const n of this.state.earlier) {
      if (n.retiredAt && t - Date.parse(n.retiredAt) > EARLIER_DAYS * 86_400_000) {
        if (n.audio) this.removeFile(n.audio.id);
        dirty = true;
      } else keep.push(n);
    }
    this.state.earlier = keep;
    if (dirty) this.commit();
  }

  private commit(): void {
    this.save();
    this.changed();
  }

  private load(): HomeState {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, "utf8")) as Partial<HomeState>;
      const base = empty();
      return {
        companion: typeof raw.companion === "string" && raw.companion.trim() ? raw.companion : base.companion,
        mantel: { ...base.mantel, ...(raw.mantel ?? {}) },
        card: { ...base.card, ...(raw.card ?? {}), fields: { ...(raw.card?.fields ?? {}) } },
        notes: Array.isArray(raw.notes) ? raw.notes : [],
        earlier: Array.isArray(raw.earlier) ? raw.earlier : [],
        countdowns: Array.isArray(raw.countdowns) ? raw.countdowns : [],
        made: Array.isArray(raw.made) ? raw.made : [],
        circling: Array.isArray(raw.circling) ? raw.circling : [],
        pins: Array.isArray(raw.pins) ? raw.pins : [],
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        console.error(`[home] Couldn't read ${this.file}; starting empty and keeping the old file as .broken`, err);
        try {
          fs.renameSync(this.file, `${this.file}.broken`);
        } catch {
          // nothing to keep
        }
      }
      return empty();
    }
  }

  private save(): void {
    const tmp = `${this.file}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      // A failed write is said out loud, not swallowed (Resonant's card died silently for 9 days).
      console.error("[home] Couldn't save", err);
      throw new Error("Couldn't save the home page on this machine.");
    }
  }
}
