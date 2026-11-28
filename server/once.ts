import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";

// Writes that may come twice. The page gives each chat message and each Keep tap an id of its
// own, saves it until this machine says it has it, and sends it again with the same id when the
// answer got lost (a phone on a bad connection, a socket that looked open but wasn't). This
// remembers the ids it has taken, and what it answered, so the second copy is answered the same
// way and does nothing else. Saved to data/once.json, so a restart in between can't double it.
//
// Kept for two days, and at most 2,000 ids: far longer than any page waits before giving up.

const FILE = () => path.join(config.dataDir, "once.json");
const KEEP_MS = 48 * 3600_000;
const MAX = 2000;
/** A remembered answer bigger than this is kept as { ok: true } instead. */
const MAX_ANSWER = 16_000;

/** A page's id for one write: letters, digits, - and _, 8 to 64 long. */
export const ONCE_ID = /^[\w-]{8,64}$/;
export const onceId = (v: unknown): string | null => (typeof v === "string" && ONCE_ID.test(v) ? v : null);

export interface Taken {
  at: number;
  /** What the first copy was answered: an HTTP status and body, or the chat send's result. */
  status?: number;
  answer?: unknown;
}

export class Once {
  private ids = new Map<string, Taken>();
  private loaded = false;

  constructor(private readonly file: () => string = FILE) {}

  private load(): void {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = JSON.parse(fs.readFileSync(this.file(), "utf8")) as Record<string, Taken>;
      const cutoff = Date.now() - KEEP_MS;
      for (const [id, t] of Object.entries(raw ?? {})) {
        if (ONCE_ID.test(id) && t && typeof t.at === "number" && t.at > cutoff) this.ids.set(id, t);
      }
    } catch {
      // no file yet, or one that can't be read: start empty
    }
  }

  private save(): void {
    const cutoff = Date.now() - KEEP_MS;
    for (const [id, t] of this.ids) if (t.at < cutoff) this.ids.delete(id);
    // Oldest first (a Map keeps insertion order).
    while (this.ids.size > MAX) this.ids.delete(this.ids.keys().next().value!);
    try {
      const file = this.file();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.ids)));
      fs.renameSync(tmp, file);
    } catch (err) {
      console.error("[once] couldn't save:", err instanceof Error ? err.message : err);
    }
  }

  /** What was answered for this id, if it was taken before. */
  seen(id: string): Taken | undefined {
    this.load();
    return this.ids.get(id);
  }

  /** Taken: remembered before the write runs, so a copy arriving meanwhile is held off too. */
  take(id: string): void {
    this.load();
    this.ids.set(id, { at: Date.now() });
    this.save();
  }

  /** The write is done: remember its answer, for a copy that comes later. */
  answered(id: string, status: number, answer: unknown): void {
    this.load();
    const t = this.ids.get(id) ?? { at: Date.now() };
    let kept = answer;
    try {
      if (JSON.stringify(answer ?? null).length > MAX_ANSWER) kept = { ok: true };
    } catch {
      kept = { ok: true };
    }
    this.ids.set(id, { ...t, status, answer: kept });
    this.save();
  }

  /** The write failed before it changed anything: a later copy may try again. */
  forget(id: string): void {
    this.load();
    if (this.ids.delete(id)) this.save();
  }
}

/** This machine's. */
export const once = new Once();
