import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { config } from "./config.js";
import type { Backdrop, BackdropStrength } from "./protocol.js";

export type { Backdrop, BackdropStrength };

// A background picture for one conversation, set by the person (Session details › Background)
// or by the agent in that session (the background tool in artifacts.ts). Kept by the machine
// that runs the session, so every page on it, the phone too, shows the same picture.
//
//   data/backdrops/index.json      session id → the picture it shows and how strongly
//   data/backdrops/files/<id>      the pictures themselves, copied in when they're set
//
// A fork (Edit from here, regenerate, /clear) takes its conversation's picture with it, so two
// sessions can share one file: a file goes only once nothing shows it any more.

export const STRENGTHS = ["faint", "soft", "clear"] as const satisfies readonly BackdropStrength[];
export const isStrength = (s: unknown): s is BackdropStrength => typeof s === "string" && (STRENGTHS as readonly string[]).includes(s);

/** A phone photo shrunk in the browser is far under this; a raw 48 MP photo from the agent isn't. */
export const MAX_BACKDROP_BYTES = 25 * 1024 * 1024;
const FILE_ID = /^[a-f0-9]{24}$/;
/** Kinds every browser draws as a CSS background. SVG is left out: it's a document, not a picture. */
const KINDS: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
};
export const BACKDROP_MIMES = new Set(Object.values(KINDS));
/** Sessions untouched this long are forgotten, and at most this many are kept. */
const KEEP_MS = 365 * 24 * 60 * 60_000;
const MAX = 2000;

export class BackdropError extends Error {}

/** A position from the page ({x, y} in percent) or the agent ("top", "bottom left", "30% 70%"), or null. */
export function parsePosition(raw: unknown): { x: number; y: number } | null {
  const clamp = (n: number) => Math.round(Math.min(100, Math.max(0, n)));
  if (raw && typeof raw === "object") {
    const { x, y } = raw as { x?: unknown; y?: unknown };
    return typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y) ? { x: clamp(x), y: clamp(y) } : null;
  }
  if (typeof raw !== "string") return null;
  const text = raw.trim().toLowerCase().replace(/centre/g, "center");
  const pct = /^(\d{1,3}(?:\.\d+)?)%?\s+(\d{1,3}(?:\.\d+)?)%?$/.exec(text);
  if (pct) return { x: clamp(Number(pct[1])), y: clamp(Number(pct[2])) };
  const words = text.split(/[\s,-]+/).filter(Boolean);
  if (!words.length || words.some((w) => !["top", "bottom", "left", "right", "center", "middle"].includes(w))) return null;
  return { x: words.includes("left") ? 0 : words.includes("right") ? 100 : 50, y: words.includes("top") ? 0 : words.includes("bottom") ? 100 : 50 };
}

type Listener = (sessionId: string, backdrop: Backdrop | null) => void;

export class Backdrops {
  private readonly all = new Map<string, Backdrop>();
  private readonly listeners = new Set<Listener>();
  private readonly index: string;
  readonly filesDir: string;

  constructor(readonly dir: string = path.join(config.dataDir, "backdrops")) {
    this.index = path.join(dir, "index.json");
    this.filesDir = path.join(dir, "files");
    try {
      const saved = JSON.parse(fs.readFileSync(this.index, "utf8")) as Record<string, Partial<Backdrop>>;
      const since = Date.now() - KEEP_MS;
      for (const [id, b] of Object.entries(saved)) {
        if (!b || typeof b.file !== "string" || !FILE_ID.test(b.file) || !isStrength(b.strength)) continue;
        if (!(Date.parse(String(b.at)) > since)) continue;
        const position = parsePosition(b.position);
        this.all.set(id, { file: b.file, name: String(b.name ?? "picture"), mime: String(b.mime ?? "image/jpeg"), strength: b.strength, ...(position ? { position } : {}), by: b.by === "agent" ? "agent" : "you", at: String(b.at) });
      }
    } catch {
      // none yet, or unreadable: start empty
    }
  }

  /** Called whenever a session's picture changes (null: taken away). */
  onChange(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  get(sessionId: string): Backdrop | null {
    return this.all.get(sessionId) ?? null;
  }

  /** Where a stored picture is on disk, or null. */
  filePath(file: string): string | null {
    if (!FILE_ID.test(file)) return null;
    const p = path.join(this.filesDir, file);
    return fs.existsSync(p) ? p : null;
  }

  /** What kind of picture a stored file is, while some session shows it. */
  mimeOf(file: string): string | null {
    for (const b of this.all.values()) if (b.file === file) return b.mime;
    return null;
  }

  /** A picture the page uploaded. */
  async fromBytes(sessionId: string, bytes: Buffer, mime: string, name: string, strength?: BackdropStrength): Promise<Backdrop> {
    const kind = mime.split(";")[0]!.trim().toLowerCase();
    if (!BACKDROP_MIMES.has(kind)) throw new BackdropError("That isn't a picture this page can show. Use a PNG, JPEG, WebP, GIF or AVIF.");
    if (!bytes.length) throw new BackdropError("That picture is empty.");
    if (bytes.length > MAX_BACKDROP_BYTES) throw new BackdropError(`That picture is too big: at most ${MAX_BACKDROP_BYTES / (1024 * 1024)} MB.`);
    const file = await this.store((dest) => fs.promises.writeFile(dest, bytes));
    return this.put(sessionId, { file, name: cleanName(name) || "picture", mime: kind, strength: strength ?? this.get(sessionId)?.strength ?? "soft", by: "you" });
  }

  /** A picture on this computer, by path: absolute, ~/…, or relative to the session's folder. */
  async fromPath(sessionId: string, input: { path: string; cwd?: string | null; strength?: BackdropStrength; position?: { x: number; y: number }; by?: "you" | "agent" }): Promise<Backdrop> {
    const raw = input.path.trim();
    if (!raw) throw new BackdropError("Which picture? Give its path.");
    const expanded = raw === "~" || /^~[/\\]/.test(raw) ? path.join(os.homedir(), raw.slice(1)) : raw;
    const full = path.resolve(input.cwd || os.homedir(), expanded);
    let stat: fs.Stats;
    try {
      stat = await fs.promises.stat(full);
    } catch {
      throw new BackdropError(`There's no file at ${full}.`);
    }
    if (!stat.isFile()) throw new BackdropError(`${full} isn't a picture file.`);
    const ext = path.extname(full).toLowerCase();
    const mime = KINDS[ext];
    if (!mime) throw new BackdropError(`${path.basename(full)} isn't a kind of picture the page can show as a background. Use a PNG, JPEG, WebP, GIF or AVIF (convert HEIC or SVG first).`);
    if (stat.size === 0) throw new BackdropError(`${path.basename(full)} is empty.`);
    if (stat.size > MAX_BACKDROP_BYTES) throw new BackdropError(`${path.basename(full)} is too big for a background: at most ${MAX_BACKDROP_BYTES / (1024 * 1024)} MB. Make a smaller copy first.`);
    const file = await this.store((dest) => fs.promises.copyFile(full, dest));
    return this.put(sessionId, { file, name: cleanName(path.basename(full)) || "picture", mime, strength: input.strength ?? this.get(sessionId)?.strength ?? "soft", ...(input.position ? { position: input.position } : {}), by: input.by ?? "agent" });
  }

  /** How strongly the picture shows. Null when the session has none. */
  setStrength(sessionId: string, strength: BackdropStrength): Backdrop | null {
    const was = this.all.get(sessionId);
    if (!was) return null;
    if (was.strength === strength) return was;
    const next = { ...was, strength };
    this.all.set(sessionId, next);
    this.changed(sessionId, next);
    return next;
  }

  /** Which part of the picture stays in view. Null when the session has none. */
  setPosition(sessionId: string, position: { x: number; y: number }): Backdrop | null {
    const was = this.all.get(sessionId);
    if (!was) return null;
    if (was.position?.x === position.x && was.position?.y === position.y) return was;
    const next = { ...was, position };
    this.all.set(sessionId, next);
    this.changed(sessionId, next);
    return next;
  }

  /** Take the picture away. True when there was one. */
  clear(sessionId: string): boolean {
    const was = this.all.get(sessionId);
    if (!was) return false;
    this.all.delete(sessionId);
    this.changed(sessionId, null);
    this.dropUnused(was.file);
    return true;
  }

  /** The conversation goes on under a new id (a fork, regenerate, /clear): its picture goes with it. */
  carry(from: string, to: string): void {
    const b = this.all.get(from);
    if (!b || from === to || this.all.has(to)) return;
    this.all.set(to, { ...b });
    this.changed(to, b);
  }

  /** Write the index now (Resonant is stopping). */
  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const since = Date.now() - KEEP_MS;
    const kept = [...this.all].filter(([, b]) => Date.parse(b.at) > since).slice(-MAX);
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const tmp = `${this.index}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(kept), null, 1));
      fs.renameSync(tmp, this.index);
    } catch (err) {
      console.error("Couldn't save the sessions' background pictures:", err instanceof Error ? err.message : err);
    }
  }

  private timer: NodeJS.Timeout | null = null;

  private put(sessionId: string, b: Omit<Backdrop, "at">): Backdrop {
    const was = this.all.get(sessionId);
    const next: Backdrop = { ...b, at: new Date().toISOString() };
    // Newest last, so the oldest go first when there are too many.
    this.all.delete(sessionId);
    this.all.set(sessionId, next);
    this.changed(sessionId, next);
    if (was && was.file !== next.file) this.dropUnused(was.file);
    return next;
  }

  private async store(write: (dest: string) => Promise<void>): Promise<string> {
    await fs.promises.mkdir(this.filesDir, { recursive: true });
    const file = randomBytes(12).toString("hex");
    const dest = path.join(this.filesDir, file);
    try {
      await write(dest);
    } catch (err) {
      await fs.promises.rm(dest, { force: true }).catch(() => {});
      throw new BackdropError(`Couldn't keep the picture: ${(err as Error).message}`);
    }
    return file;
  }

  private dropUnused(file: string): void {
    for (const b of this.all.values()) if (b.file === file) return;
    fs.promises.rm(path.join(this.filesDir, file), { force: true }).catch(() => {});
  }

  private changed(sessionId: string, b: Backdrop | null): void {
    if (!this.timer) {
      this.timer = setTimeout(() => this.flush(), 500);
      this.timer.unref?.();
    }
    for (const fn of this.listeners) {
      try {
        fn(sessionId, b);
      } catch (err) {
        console.error("Background picture listener failed:", err);
      }
    }
  }
}

function cleanName(raw: string): string {
  return path
    .basename(raw.replace(/\\/g, "/"))
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "")
    .trim()
    .slice(0, 160);
}

let shared: Backdrops | null = null;
/** This machine's background pictures. */
export const backdrops = (): Backdrops => (shared ??= new Backdrops());
/** Tests point it at a folder of their own. */
export function setBackdrops(b: Backdrops): void {
  shared = b;
}
