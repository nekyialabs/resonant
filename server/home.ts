import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { config } from "./config.js";
import { isHeard, type HearResult } from "./hearing.js";

// Home: the page for the two of you on one machine. Claude's mantel (orb, face, note, room),
// Claude's own card (mood and thoughts), your card, notes between you (capped), countdowns,
// things Claude made for you, the topics you keep coming back to, and the cards Claude pins
// for the Command page. Ideas from Resonant 3's Home; the code is new.
//
// Everything lives in data/home.json, files (audio, pictures, selfie) in data/home-files/. Sessions on
// this machine change it through the home tools (home-tools.ts); the page through home-routes.ts.

/** The orb is a soft, flowing light: one or two colours, and an energy for how it moves. */
export const ORB_COLORS = ["amber", "lavender", "teal", "rose", "gold", "violet", "red", "white"] as const;
/** resting: almost still. calm (the default): a slow flow. lively: turns, swirls, a pulse every 4 s. bright: a quick swirl, a pulse every 2 s. */
export const ORB_ENERGIES = ["resting", "calm", "lively", "bright"] as const;
export const ROOMS = ["hearth", "workshop", "kitchen", "den", "guest-room", "garden"] as const;
export const CARD_FIELDS = ["outfit", "nails", "hair", "energy", "room", "note"] as const;
export const PIN_KINDS = ["needs-you", "status", "note"] as const;

/** Notes kept on the wall from each side. A new one past this moves the oldest to "earlier". Pinned ones don't count. */
export const NOTES_PER_SIDE = 6;
/** Pinned notes on the wall, both sides together. */
export const MAX_PINNED = 6;
/**
 * Days an earlier note is kept before it is deleted. Voice notes (any note with audio) and
 * notes kept for good stay until someone removes them.
 */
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

/** Who did something, and when. */
export interface Stamp {
  by: By;
  at: string;
}

export type OrbEnergy = (typeof ORB_ENERGIES)[number];

export interface Orb {
  /** One or two colours. With one, the light pools in a deeper shade of it. */
  colors: OrbColor[];
  /** null is calm. */
  energy: OrbEnergy | null;
  /**
   * The first and second colour again, as Resonant builds before the liquid orb stored them, so a
   * machine still on an older build shows the right colours when the card syncs to it.
   */
  color?: string;
  blend?: string | null;
}

/** What an orb patch can carry: the new fields, or the old ones (an older page or machine). */
export interface OrbPatch {
  colors?: string[] | null;
  energy?: string | null;
  color?: string;
  blend?: string | null;
  shape?: string | null;
  intensity?: string | null;
  motion?: string | null;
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
  /** What Resonant heard in the audio (sounds, voices, instruments), or why it couldn't listen. */
  heard?: HearResult | null;
  /** A picture on the note. */
  picture?: HomeFile | null;
  sessionId: string | null;
  createdAt: string;
  editedAt: string | null;
  /** Earlier wordings, oldest first, each with when it was written. Editing never loses one. */
  history?: { text: string; at: string }[];
  /** Each time it was pinned, and taken down (who and when). The last one with no down is up now. */
  pins?: { up: Stamp; down: Stamp | null }[];
  /** Kept for good: not deleted after 30 days in earlier notes. letGo records who undid it. */
  kept?: Stamp | null;
  letGo?: Stamp | null;
  /** When it left the wall for "earlier notes". */
  retiredAt?: string;
}

/** Whether a note is pinned now. */
export const isPinned = (n: Note): boolean => Boolean(n.pins?.length && !n.pins[n.pins.length - 1]!.down);
/** Whether a note stays past 30 days in earlier notes: a voice is never let go by itself. */
export const isKept = (n: Note): boolean => Boolean(n.audio || n.kept);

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
   * copy Resonant keeps of it (server/sent-files.ts), which the page opens.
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

/** The parts of your card that change on their own: each field, the selfie, your orb and face. */
export type CardPart = CardField | "selfie" | "orb" | "face";
export const CARD_PARTS: readonly CardPart[] = [...CARD_FIELDS, "selfie", "orb", "face"];

/**
 * Your card, the same on every machine (card-sync.ts). Each part keeps when it last changed,
 * clearing included, so two machines that changed different parts while apart both keep theirs.
 */
export interface Card {
  fields: Partial<Record<CardField, string>>;
  selfie: HomeFile | null;
  /** Your own orb and face beside the agent's. Only you set them (on the page). */
  orb?: Orb | null;
  face?: string | null;
  by: By | null;
  updatedAt: string | null;
  /** When each part last changed (set or cleared). Cards from before sharing have none. */
  stamps?: Partial<Record<CardPart, string>>;
  /** The machine it was last changed on, and the agent's name there when Claude changed it. */
  machine?: string | null;
  agent?: string | null;
}

/**
 * When the agent last checked on Home, for the HUD (home-note.ts). Only the agent's own
 * look counts (the page reading Home doesn't), and these never sync to another machine.
 */
export interface HomeChecks {
  /** The agent's last look at Home (the look tool). */
  lookedAt: string | null;
  /** The agent said its mantel still fits, with nothing to change. */
  stillTrueAt: string | null;
  /** The part of the day the HUD last asked about an old mantel in, as "YYYY-MM-DD morning". */
  lineFor: string | null;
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
  checks: HomeChecks;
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
    card: { fields: {}, selfie: null, by: null, updatedAt: null, stamps: {} },
    notes: [],
    earlier: [],
    countdowns: [],
    made: [],
    circling: [],
    pins: [],
    checks: { lookedAt: null, stillTrueAt: null, lineFor: null },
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

const LEGACY_COLOR: Record<string, OrbColor | undefined> = { "deep-red": "red", black: "violet", dim: "violet" };
const OLD_NAME: Partial<Record<OrbColor, string>> = { red: "deep-red" };

/** An orb from before the liquid orb (colour, shape, brightness, motion, blend), in today's terms. */
export function orbFromLegacy(o: OrbPatch): Orb {
  const pick = (c: unknown): OrbColor | null => (typeof c !== "string" ? null : (ORB_COLORS as readonly string[]).includes(c) ? (c as OrbColor) : (LEGACY_COLOR[c] ?? null));
  const first = pick(o.color) ?? "amber";
  const dark = o.color === "black" || o.color === "dim";
  const second = o.blend === "black" || o.blend === "dim" ? null : pick(o.blend);
  const colors = second && second !== first ? [first, second] : [first];
  let energy: OrbEnergy | null = null;
  if (o.motion === "hold-steady" || o.intensity === "dull" || dark) energy = "resting";
  else if (o.motion === "surge" || o.motion === "fast-flicker" || o.motion === "tremor") energy = o.intensity === "bright" || o.intensity === "neon" ? "bright" : "lively";
  else if (o.intensity === "neon") energy = "bright";
  return withMirror({ colors, energy });
}

function withMirror(o: { colors: OrbColor[]; energy: OrbEnergy | null }): Orb {
  const name = (c: OrbColor | undefined) => (c ? (OLD_NAME[c] ?? c) : null);
  return { colors: o.colors, energy: o.energy, color: name(o.colors[0]) ?? "amber", blend: name(o.colors[1]) };
}

/** An orb changed by a patch: what's given replaces, null clears to the default, the rest stays. */
export function orbFrom(prev: Orb | null | undefined, o: OrbPatch, color: OrbColor): Orb {
  if (!o || typeof o !== "object") throw new Invalid("The orb must be an object.");
  // An older page sends the old fields: read them in today's terms.
  if (o.colors === undefined && o.energy === undefined && ["color", "blend", "shape", "intensity", "motion"].some((k) => k in o)) {
    const base = prev ? { color: prev.color ?? prev.colors[0], blend: prev.blend ?? prev.colors[1] ?? null } : {};
    return orbFromLegacy({ ...base, ...o });
  }
  let colors = prev?.colors?.length ? prev.colors : [color];
  if (o.colors !== undefined) {
    if (o.colors === null) colors = [color];
    else {
      if (!Array.isArray(o.colors) || o.colors.length < 1 || o.colors.length > 2) throw new Invalid("The orb takes one or two colours.");
      colors = o.colors.map((c) => oneOf(ORB_COLORS, c, "The orb colour"));
      if (colors.length === 2 && colors[0] === colors[1]) colors = [colors[0]!];
    }
  }
  const energy = o.energy !== undefined ? (o.energy === null ? null : oneOf(ORB_ENERGIES, o.energy, "The orb energy")) : (prev?.energy ?? null);
  return withMirror({ colors, energy });
}

/** A stored orb of either age, checked, in today's terms. null when it doesn't check out. */
export function readOrb(raw: unknown, color: OrbColor): Orb | null {
  if (!raw || typeof raw !== "object") return null;
  try {
    const o = raw as OrbPatch;
    return Array.isArray(o.colors) ? orbFrom(null, { colors: o.colors, energy: o.energy ?? null }, color) : orbFromLegacy(o);
  } catch {
    return null;
  }
}

export interface MantelPatch {
  orb?: OrbPatch | null;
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
    /** This machine's name in Resonant, kept on your card with each change. */
    private readonly here: () => string = () => os.hostname(),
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
      m.orb = patch.orb === null ? null : orbFrom(m.orb, patch.orb, "amber");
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

  // ── The agent's checks on Home (home-note.ts) ──
  // Saved without telling the page: nothing it shows changes.

  /** The agent looked at Home. */
  markLooked(): void {
    this.state.checks.lookedAt = now();
    this.save();
  }

  /** The agent's mantel still fits: checked, with nothing to change. */
  mantelStillTrue(): void {
    this.state.checks.stillTrueAt = now();
    this.save();
  }

  /** The HUD asked about the mantel in this part of the day. */
  markLine(part: string): void {
    this.state.checks.lineFor = part;
    this.save();
  }

  // ── Your card ──

  setCard(fields: Partial<Record<string, string | null>>, by: By): Card {
    const card = this.state.card;
    // Check everything first, so a bad field changes nothing.
    const changes = Object.entries(fields).map(([key, value]) => {
      const field = oneOf(CARD_FIELDS, key, "A card field");
      const v = value === null || (typeof value === "string" && !value.trim()) ? null : text(value, field === "note" ? 400 : 120, `The ${field}`);
      return [field, v] as const;
    });
    const t = this.touchCard(by);
    for (const [field, v] of changes) {
      if (v === null) delete card.fields[field];
      else card.fields[field] = v;
      card.stamps![field] = t;
    }
    this.commitCard();
    return structuredClone(card);
  }

  setSelfie(file: HomeFile | null, by: By): void {
    const old = this.state.card.selfie;
    this.state.card.selfie = file;
    this.state.card.stamps = { ...this.state.card.stamps, selfie: this.touchCard(by) };
    this.commitCard();
    if (old && old.id !== file?.id) this.removeFile(old.id);
  }

  /**
   * Your own orb and face, beside the agent's. They're yours alone: only the page sets them
   * (the agent's tools can read them, not change them). null clears; undefined leaves as is.
   */
  setYourOrb(patch: { orb?: OrbPatch | null; face?: string | null }, by: By): Card {
    if (by.kind !== "you") throw new Invalid("Your orb and face are yours alone to set.");
    const card = this.state.card;
    const orb = patch.orb === undefined ? undefined : patch.orb === null ? null : orbFrom(card.orb, patch.orb, "lavender");
    const face = patch.face === undefined ? undefined : patch.face === null || (typeof patch.face === "string" && !patch.face.trim()) ? null : text(patch.face, 24, "The face");
    if (orb === undefined && face === undefined) throw new Invalid("Send an orb or a face.");
    const t = this.touchCard(by);
    if (orb !== undefined) {
      card.orb = orb;
      card.stamps!.orb = t;
    }
    if (face !== undefined) {
      card.face = face;
      card.stamps!.face = t;
    }
    this.commitCard();
    return structuredClone(card);
  }

  /** Mark the card changed here, now, by whom. Returns the time, for the parts' stamps. */
  private touchCard(by: By): string {
    const card = this.state.card;
    const t = now();
    card.stamps ??= {};
    card.by = by;
    card.updatedAt = t;
    card.machine = this.here();
    card.agent = by.kind === "claude" ? (this.agent?.get() ?? this.state.companion) : null;
    return t;
  }

  /** Called after your card changes, here or from another machine, to share it. */
  onCardChange: (() => void) | null = null;

  private commitCard(): void {
    this.commit();
    this.onCardChange?.();
  }

  /** Your card as another machine sent it, merged with this one's. Nothing is saved. */
  mergedCard(other: Card): Card {
    return mergeCards(this.state.card, other);
  }

  /**
   * Take in your card from another machine: each part keeps whichever change is newer.
   * Returns whether anything here changed. The selfie's file must already be here
   * (saveFileAs), or a newer selfie is refused, so the page never shows a broken picture.
   */
  adoptCard(other: Card): boolean {
    const merged = mergeCards(this.state.card, other);
    if (sameCard(merged, this.state.card)) return false;
    if (merged.selfie && !this.filePath(merged.selfie.id)) throw new Invalid(`The selfie's file (${merged.selfie.id}) isn't on this machine yet.`);
    const old = this.state.card.selfie;
    this.state.card = merged;
    this.commitCard();
    if (old && old.id !== merged.selfie?.id) this.removeFile(old.id);
    return true;
  }

  // ── Notes between you ──

  addNote(input: { from: "claude" | "you"; text?: string | null; audio?: HomeFile | null; picture?: HomeFile | null; transcript?: string | null; sessionId?: string | null }): Note {
    const audio = input.audio ?? null;
    const picture = input.picture ?? null;
    if (audio && !audio.mime.startsWith("audio/")) throw new Invalid("Only audio can be a note's sound.");
    if (picture && !picture.mime.startsWith("image/")) throw new Invalid("Only a picture can be a note's picture.");
    const body = input.text?.trim() ? text(input.text, 2000, "The note") : "";
    if (!body && !audio && !picture) throw new Invalid("A note needs words, a picture or audio.");
    const note: Note = {
      id: id(),
      from: input.from,
      text: body,
      audio,
      picture,
      transcript: input.transcript?.trim() ? text(input.transcript, 8000, "The transcript") : null,
      sessionId: input.sessionId ?? null,
      createdAt: now(),
      editedAt: null,
    };
    this.state.notes.push(note);
    this.trim(note.from);
    this.commit();
    if (audio) this.onAudioNote?.(structuredClone(note));
    return structuredClone(note);
  }

  /** Keep the wall small: past the limit, that side's oldest unpinned note moves to "earlier". */
  private trim(from: "claude" | "you"): void {
    const mine = this.state.notes.filter((n) => n.from === from && !isPinned(n));
    for (const old of mine.slice(0, Math.max(0, mine.length - NOTES_PER_SIDE))) this.retire(old.id);
  }

  /** Called after a note with audio is added, to listen to it. */
  onAudioNote: ((note: Note) => void) | null = null;

  /** Keep what Resonant heard in a note's audio. A note removed meanwhile is left alone. */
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

  /** Change a note's words. The old wording stays in its history, with when it was written. */
  editNote(noteId: string, body: string, from: "claude" | "you"): Note {
    const note = this.state.notes.find((n) => n.id === noteId);
    if (!note) throw new NotFound("That note");
    if (note.from !== from) throw new Invalid(from === "claude" ? "That note is the person's; only they can change it." : `That note is ${this.get().companion}'s.`);
    const next = text(body, 2000, "The note");
    if (next === note.text) return structuredClone(note);
    if (note.text) (note.history ??= []).push({ text: note.text, at: note.editedAt ?? note.createdAt });
    note.text = next;
    note.editedAt = now();
    this.commit();
    return structuredClone(note);
  }

  /**
   * Take a note off the wall for good (the dismiss that sticks), wall or earlier. A pinned
   * note is taken down first, so the record of who pinned it isn't lost without a trace.
   * Claude can't remove a note kept for good, or one of the person's voice notes.
   */
  removeNote(noteId: string, by: By = { kind: "you" }): void {
    const note = this.findNote(noteId);
    if (isPinned(note)) throw new Invalid("That note is pinned. Take it down first.");
    if (by.kind === "claude" && note.kept) throw new Invalid("That note is kept for good. Only the person can remove it.");
    if (by.kind === "claude" && note.audio && note.from === "you") throw new Invalid("That's the person's voice. Only they can remove it.");
    const i = this.state.notes.findIndex((n) => n.id === noteId);
    const j = this.state.earlier.findIndex((n) => n.id === noteId);
    const gone = i >= 0 ? this.state.notes.splice(i, 1)[0]! : this.state.earlier.splice(j, 1)[0]!;
    if (gone.audio) this.removeFile(gone.audio.id);
    if (gone.picture) this.removeFile(gone.picture.id);
    this.commit();
  }

  /** Pin a note so it stays on the wall, from either side. An earlier note comes back up. */
  pinNote(noteId: string, by: By): Note {
    const note = this.findNote(noteId);
    if (isPinned(note)) return structuredClone(note);
    if (this.state.notes.filter(isPinned).length >= MAX_PINNED) throw new Invalid(`There are already ${MAX_PINNED} pinned notes. Take one down first.`);
    (note.pins ??= []).push({ up: { by, at: now() }, down: null });
    const j = this.state.earlier.findIndex((n) => n.id === noteId);
    if (j >= 0) {
      const [back] = this.state.earlier.splice(j, 1);
      delete back!.retiredAt;
      this.state.notes.push(back!);
      this.state.notes.sort((x, y) => x.createdAt.localeCompare(y.createdAt));
    }
    this.commit();
    return structuredClone(note);
  }

  /**
   * Take a pinned note down. Who and when stay on the note. It rejoins its side of the wall,
   * so if that side is full, its oldest note moves to earlier notes (which may be this one).
   */
  unpinNote(noteId: string, by: By): Note {
    const note = this.findNote(noteId);
    if (!isPinned(note)) throw new Invalid("That note isn't pinned.");
    note.pins!.at(-1)!.down = { by, at: now() };
    this.trim(note.from);
    this.commit();
    return structuredClone(note);
  }

  /** Keep a note for good, or let it go after 30 days in earlier notes again. */
  keepNote(noteId: string, keep: boolean, by: By): Note {
    const note = this.findNote(noteId);
    if (keep) {
      if (!note.kept) {
        note.kept = { by, at: now() };
        note.letGo = null;
      }
    } else if (note.kept) {
      if (by.kind === "claude" && note.kept.by.kind === "you") throw new Invalid("The person kept that note. Only they can let it go.");
      note.kept = null;
      note.letGo = { by, at: now() };
    }
    this.commit();
    return structuredClone(note);
  }

  private findNote(noteId: string): Note {
    const note = this.state.notes.find((n) => n.id === noteId) ?? this.state.earlier.find((n) => n.id === noteId);
    if (!note) throw new NotFound("That note");
    return note;
  }

  /** Clear one side's notes from the wall (they go to "earlier"). Pinned ones stay up. */
  clearNotes(from: "claude" | "you"): number {
    const mine = this.state.notes.filter((n) => n.from === from && !isPinned(n));
    for (const n of mine) this.retire(n.id);
    this.commit();
    return mine.length;
  }

  private retire(noteId: string): void {
    const i = this.state.notes.findIndex((n) => n.id === noteId);
    if (i < 0) return;
    const [n] = this.state.notes.splice(i, 1);
    this.state.earlier.unshift({ ...n!, retiredAt: now() });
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

  // ── Files (audio, pictures, selfie) ──

  saveFile(name: string, rawMime: string, data: Buffer): HomeFile {
    // "audio/webm;codecs=opus" (what a browser's recorder says) is kept as "audio/webm".
    const mime = rawMime.split(";")[0]!.trim();
    if (!/^(audio|image)\/[a-z0-9.+-]+$/i.test(mime)) throw new Invalid("Only audio and pictures can go on the wall.");
    if (!data.length) throw new Invalid("The file is empty.");
    if (data.length > MAX_FILE_BYTES) throw new Invalid("The file is bigger than 10 MB.");
    const f: HomeFile = { id: id(), name: path.basename(name).slice(0, 120) || "file", mime: mime.toLowerCase(), bytes: data.length };
    fs.mkdirSync(this.filesDir, { recursive: true });
    fs.writeFileSync(path.join(this.filesDir, f.id), data);
    return f;
  }

  /** Keep a file another machine has under the same id (your selfie, shared). */
  saveFileAs(file: HomeFile, data: Buffer): void {
    if (!/^[0-9a-f]{12}$/.test(file.id)) throw new Invalid("That file id isn't one Resonant makes.");
    if (!/^image\/[a-z0-9.+-]+$/i.test(file.mime)) throw new Invalid("Only a picture can be shared this way.");
    if (!data.length || data.length > MAX_FILE_BYTES) throw new Invalid("The file is empty or bigger than 10 MB.");
    fs.mkdirSync(this.filesDir, { recursive: true });
    const p = path.join(this.filesDir, file.id);
    fs.writeFileSync(`${p}.tmp`, data);
    fs.renameSync(`${p}.tmp`, p);
  }

  filePath(fid: string): string | null {
    if (!/^[0-9a-f]{12}$/.test(fid)) return null;
    const p = path.join(this.filesDir, fid);
    return fs.existsSync(p) ? p : null;
  }

  /** The file's details, if a note or the card still uses it. */
  fileInfo(fid: string): HomeFile | null {
    const all = [...this.state.notes, ...this.state.earlier].flatMap((n) => [n.audio, n.picture ?? null]);
    return [...all, this.state.card.selfie].find((f) => f?.id === fid) ?? null;
  }

  private removeFile(fid: string): void {
    const p = this.filePath(fid);
    if (p) {
      fs.rmSync(p, { force: true });
      fs.rmSync(`${p}.picture.png`, { force: true });
    }
  }

  /** Drop expired cards, and earlier notes past their 30 days unless they're kept (voices always are). */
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
      if (n.retiredAt && !isKept(n) && t - Date.parse(n.retiredAt) > EARLIER_DAYS * 86_400_000) {
        if (n.picture) this.removeFile(n.picture.id);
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
        mantel: { ...base.mantel, ...(raw.mantel ?? {}), orb: readOrb(raw.mantel?.orb, "amber") },
        card: { ...base.card, ...(raw.card ?? {}), fields: { ...(raw.card?.fields ?? {}) }, stamps: { ...(raw.card?.stamps ?? {}) }, orb: readOrb(raw.card?.orb, "lavender") ?? undefined },
        notes: Array.isArray(raw.notes) ? raw.notes : [],
        earlier: Array.isArray(raw.earlier) ? raw.earlier : [],
        countdowns: Array.isArray(raw.countdowns) ? raw.countdowns : [],
        made: Array.isArray(raw.made) ? raw.made : [],
        circling: Array.isArray(raw.circling) ? raw.circling : [],
        pins: Array.isArray(raw.pins) ? raw.pins : [],
        checks: { ...base.checks, ...(raw.checks && typeof raw.checks === "object" ? raw.checks : {}) },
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

// ── Your card on every machine ──

/**
 * When a part last changed. A card from before sharing only knows when the whole card did,
 * so what it has counts from then, and what it lacks counts as never set (nothing is lost
 * the first time two machines' cards meet).
 */
function stampOf(card: Card, part: CardPart): string {
  return card.stamps?.[part] ?? (partOf(card, part) ? (card.updatedAt ?? "") : "");
}

type PartValue = string | HomeFile | Orb | null;

function partOf(card: Card, part: CardPart): PartValue {
  if (part === "selfie") return card.selfie;
  if (part === "orb") return card.orb ?? null;
  if (part === "face") return card.face ?? null;
  return card.fields[part] ?? null;
}

/**
 * Two copies of your card made one: for each field and the selfie, the newer change wins,
 * a clear included. The same two cards give the same result in either order, so machines
 * that swap cards end up agreeing, however they're paired.
 */
export function mergeCards(a: Card, b: Card): Card {
  const out: Card = { fields: {}, selfie: null, by: null, updatedAt: null, stamps: {}, machine: null, agent: null };
  for (const part of CARD_PARTS) {
    const sa = stampOf(a, part);
    const sb = stampOf(b, part);
    const va = partOf(a, part);
    const vb = partOf(b, part);
    // Same time, different values (rare): pick one the same way on both sides.
    const useB = sb > sa || (sb === sa && JSON.stringify(vb) > JSON.stringify(va));
    const [stamp, value] = useB ? [sb, vb] : [sa, va];
    if (stamp) out.stamps![part] = stamp;
    if (part === "selfie") out.selfie = value ? structuredClone(value as HomeFile) : null;
    else if (part === "orb") {
      if (value) out.orb = structuredClone(value as Orb);
    } else if (part === "face") {
      if (value) out.face = value as string;
    } else if (value) out.fields[part] = value as string;
  }
  const ta = a.updatedAt ?? "";
  const tb = b.updatedAt ?? "";
  const latest = tb > ta || (tb === ta && JSON.stringify([b.machine, b.by]) > JSON.stringify([a.machine, a.by])) ? b : a;
  out.by = latest.by ? structuredClone(latest.by) : null;
  out.updatedAt = latest.updatedAt;
  out.machine = latest.machine ?? null;
  out.agent = latest.agent ?? null;
  return out;
}

const cardKey = (c: Card) =>
  JSON.stringify([
    CARD_PARTS.map((p) => [partOf(c, p), c.stamps?.[p] ?? null]),
    c.by,
    c.updatedAt,
    c.machine ?? null,
    c.agent ?? null,
  ]);

/** A card another machine sent, checked part by part. Anything that isn't a card is refused. */
export function cleanCard(raw: unknown): Card {
  const c = (raw && typeof raw === "object" ? raw : null) as Record<string, unknown> | null;
  if (!c) throw new Invalid("Send a card.");
  const iso = (v: unknown) => (typeof v === "string" && v.length <= 40 && !Number.isNaN(Date.parse(v)) ? v : null);
  const short = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
  const fields: Card["fields"] = {};
  const rawFields = (c.fields && typeof c.fields === "object" ? c.fields : {}) as Record<string, unknown>;
  for (const f of CARD_FIELDS) if (rawFields[f] != null) fields[f] = text(rawFields[f], f === "note" ? 400 : 120, `The ${f}`);
  const stamps: Card["stamps"] = {};
  const rawStamps = (c.stamps && typeof c.stamps === "object" ? c.stamps : {}) as Record<string, unknown>;
  for (const p of CARD_PARTS) {
    const t = iso(rawStamps[p]);
    if (t) stamps[p] = t;
  }
  let selfie: HomeFile | null = null;
  if (c.selfie) {
    const f = c.selfie as Record<string, unknown>;
    if (typeof f.id !== "string" || !/^[0-9a-f]{12}$/.test(f.id) || typeof f.mime !== "string" || !/^image\/[a-z0-9.+-]+$/i.test(f.mime))
      throw new Invalid("The selfie isn't a picture Resonant keeps.");
    selfie = { id: f.id, name: short(f.name, 120) ?? "selfie", mime: f.mime.toLowerCase(), bytes: typeof f.bytes === "number" && f.bytes >= 0 ? f.bytes : 0 };
  }
  // Your orb and face. One that doesn't check out is left off, not refused: the rest of the card still counts.
  const orb = readOrb(c.orb, "lavender");
  const face = short(c.face, 24);
  const b = c.by as { kind?: unknown; sessionId?: unknown } | null | undefined;
  const by: By | null =
    b?.kind === "you" ? { kind: "you" } : b?.kind === "claude" ? { kind: "claude", sessionId: typeof b.sessionId === "string" ? b.sessionId.slice(0, 64) : null } : null;
  const out: Card = { fields, selfie, by, updatedAt: iso(c.updatedAt), stamps, machine: short(c.machine, 80), agent: short(c.agent, 40) };
  if (orb) out.orb = orb;
  if (face) out.face = face;
  return out;
}

/** Whether two copies of your card say the same thing. */
export function sameCard(a: Card, b: Card): boolean {
  return cardKey(a) === cardKey(b);
}
