import { apiBase, type ElicitationAsk, type McpServerInfo, type PermissionRequest } from "./api";

// Home and Command: the page's side of server/home-routes.ts. Types mirror server/home.ts.

export const ROOMS = ["hearth", "workshop", "kitchen", "den", "guest-room", "garden"] as const;
export const CARD_FIELDS = ["outfit", "nails", "hair", "energy", "room", "note"] as const;
export const NOTES_PER_SIDE = 6;
export const MAX_PINNED = 6;
export const ORB_COLORS = ["amber", "lavender", "teal", "gold", "rose", "violet", "deep-red", "white", "black", "dim"] as const;
export const ORB_SHAPES = ["sphere", "crescent", "pulse", "cluster", "ember", "spire", "halo", "fracture"] as const;
export const ORB_INTENSITIES = ["dull", "normal", "bright", "neon"] as const;
export const ORB_MOTIONS = ["slow-drift", "hold-steady", "fast-flicker", "surge", "tremor"] as const;
export type CardField = (typeof CARD_FIELDS)[number];

export type By = { kind: "claude"; sessionId: string | null } | { kind: "you" };
/** Who did something, and when. */
export interface Stamp {
  by: By;
  at: string;
}

export interface Orb {
  color: string;
  shape: string | null;
  intensity: string | null;
  motion: string | null;
  blend: string | null;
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
  transcript: string | null;
  /** What Clod heard in the audio, or why it couldn't listen. Missing while it listens. */
  heard?: Heard | { error: string; heardAt: string } | null;
  picture?: HomeFile | null;
  sessionId: string | null;
  createdAt: string;
  editedAt: string | null;
  /** Earlier wordings, oldest first. */
  history?: { text: string; at: string }[];
  /** Each time it was pinned and taken down. The last with no down is up now. */
  pins?: { up: Stamp; down: Stamp | null }[];
  kept?: Stamp | null;
  letGo?: Stamp | null;
  retiredAt?: string;
}

export const isPinned = (n: Note) => Boolean(n.pins?.length && !n.pins[n.pins.length - 1]!.down);
/** Stays past 30 days in earlier notes: kept for good, or a voice. */
export const isKept = (n: Note) => Boolean(n.audio || n.kept);

export interface Heard {
  summary: string;
  duration: number;
  mix: Record<string, number>;
  voices: string[];
  instruments: string[];
  genres: string[];
  sounds: { label: string; details: string[]; at: number[] }[];
  tempo: number | null;
  key: string | null;
  /** What was said, written down on the machine (Whisper), when there was talk or singing. */
  words?: { text: string; segments: { at: number; end: number; text: string }[]; language: string | null; model: string } | null;
  /** Why the talk couldn't be written down. */
  wordsError?: string | null;
  heardAt: string;
}

export const isHeard = (h: Note["heard"]): h is Heard => Boolean(h && "summary" in h);

export interface HomeState {
  companion: string;
  mantel: {
    orb: Orb | null;
    face: string | null;
    note: string | null;
    room: string | null;
    roomSince: string | null;
    mood: string | null;
    thoughts: string | null;
    by: By | null;
    updatedAt: string | null;
  };
  /** Your card: the same on every machine. machine is where it was last changed. */
  card: {
    fields: Partial<Record<CardField, string>>;
    selfie: HomeFile | null;
    /** Your own orb and face, beside the agent's. */
    orb?: Orb | null;
    face?: string | null;
    by: By | null;
    updatedAt: string | null;
    machine?: string | null;
    agent?: string | null;
  };
  notes: Note[];
  earlier: Note[];
  countdowns: { id: string; label: string; date: string }[];
  made: {
    id: string;
    title: string;
    why: string;
    /** A file carries the copy Clod keeps of it, which opens in the file viewer. */
    link: { kind: "artifact" | "file" | "session"; ref: string; file?: { id: string; name: string; mime: string; bytes: number } } | null;
    sessionId: string | null;
    createdAt: string;
  }[];
  circling: { id: string; topic: string; sessionIds: string[]; updatedAt: string }[];
  pins: { id: string; kind: "needs-you" | "status" | "note"; title: string; body: string | null; sessionId: string | null; createdAt: string; updatedAt: string; expiresAt: string | null }[];
}

export interface PlanLimit {
  type: string;
  status: string;
  utilization: number | null;
  resetsAt: string | null;
  seenAt: string;
}

export interface CommandView {
  approvals: { sessionId: string; cwd: string; request: PermissionRequest }[];
  asks: { sessionId: string; cwd: string; ask: ElicitationAsk }[];
  signIns: { name: string; status: McpServerInfo["status"]; sessionId: string }[];
  servers: { name: string; status: McpServerInfo["status"] }[];
  limits: PlanLimit[];
  /** Whether Clod can listen to audio on this machine. null until it has looked. */
  hearing: {
    available: boolean;
    command: string | null;
    reason: string | null;
    /** Speech to text: what writes the words down, or why it can't. */
    words?: { available: boolean; command: string | null; reason: string | null } | null;
  } | null;
  pins: HomeState["pins"];
}

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error || `Request failed (${res.status})`);
  return body as T;
}

const send = (method: string, url: string, body?: unknown) =>
  fetch(url, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });

type H = { home: HomeState };

export function homeFor(machine: string) {
  const base = `${apiBase(machine)}/home`;
  return {
    /** That machine's API, for files Claude sent (sentUrl). */
    api: apiBase(machine),
    get: () => fetch(base).then((r) => json<H>(r)),
    command: () => fetch(`${apiBase(machine)}/command`).then((r) => json<CommandView>(r)),
    setCompanion: (name: string) => send("PATCH", `${base}/companion`, { name }).then((r) => json<H>(r)),
    clearMantel: () => send("PATCH", `${base}/mantel`, { clear: true }).then((r) => json<H>(r)),
    setCard: (fields: Partial<Record<CardField, string | null>>) => send("PATCH", `${base}/card`, { fields }).then((r) => json<H>(r)),
    setSelfie: (file: Blob, name: string) =>
      fetch(`${base}/card/selfie?name=${encodeURIComponent(name)}`, { method: "PUT", headers: { "Content-Type": file.type || "image/jpeg" }, body: file }).then((r) => json<H>(r)),
    removeSelfie: () => send("DELETE", `${base}/card/selfie`).then((r) => json<H>(r)),
    upload: (file: Blob, name: string) =>
      fetch(`${base}/files?name=${encodeURIComponent(name)}`, { method: "POST", headers: { "Content-Type": file.type || "application/octet-stream" }, body: file }).then((r) =>
        json<{ file: HomeFile }>(r),
      ),
    fileUrl: (id: string) => `${base}/files/${encodeURIComponent(id)}`,
    addNote: (note: { text?: string; audioId?: string; pictureId?: string; transcript?: string }) => send("POST", `${base}/notes`, note).then((r) => json<H>(r)),
    /** Pin or take down; keep for good or let go. */
    setNote: (id: string, change: { pinned?: boolean; kept?: boolean }) => send("PATCH", `${base}/notes/${encodeURIComponent(id)}`, change).then((r) => json<H>(r)),
    /** Your own orb and face. null clears. */
    setYourOrb: (change: { orb?: Partial<Orb> | null; face?: string | null }) => send("PATCH", `${base}/card/orb`, change).then((r) => json<H>(r)),
    removeNote: (id: string) => send("DELETE", `${base}/notes/${encodeURIComponent(id)}`).then((r) => json<H>(r)),
    addCountdown: (label: string, date: string) => send("POST", `${base}/countdowns`, { label, date }).then((r) => json<H>(r)),
    remove: (what: "countdowns" | "made" | "circling" | "pins", id: string) => send("DELETE", `${base}/${what}/${encodeURIComponent(id)}`).then((r) => json<H>(r)),
  };
}
export type HomeApi = ReturnType<typeof homeFor>;

/** Days from today (local) to a YYYY-MM-DD date. */
export function daysUntil(date: string, now = new Date()): number {
  const [y, m, d] = date.split("-").map(Number);
  const target = new Date(y!, m! - 1, d!);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target.getTime() - today.getTime()) / 86_400_000);
}

export const roomLabel = (room: string) => (room === "guest-room" ? "the guest room" : `the ${room}`);
