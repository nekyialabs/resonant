import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";

// When Resonant last had each session open, kept on disk.
//
// "Changed in the last few minutes, by something other than Resonant" is how Resonant guesses that a
// session may be open in a terminal (sessions.ts, hub.ts). Resonant's own writes don't count: they
// end when Resonant closes the session, and that moment is noted here. Kept only in memory, a
// restart forgot it, so every session Resonant had just used looked like a terminal's for a few
// minutes afterwards, and the page offered to continue in a copy for no reason.

/** Older than this, a note can't matter: the terminal check only looks a few minutes back. */
const KEEP_MS = 24 * 60 * 60_000;

export class ClosedHere extends Map<string, number> {
  private timer: NodeJS.Timeout | null = null;
  private readonly file: string | null;

  /** file: where to keep it; null keeps it in memory only (tests). */
  constructor(file: string | null = path.join(config.dataDir, "closed-here.json")) {
    super();
    this.file = file;
    if (!file) return;
    try {
      const saved = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
      const since = Date.now() - KEEP_MS;
      for (const [id, at] of Object.entries(saved)) if (typeof at === "number" && at > since) super.set(id, at);
    } catch {
      // none yet, or unreadable: start empty
    }
  }

  override set(sessionId: string, at: number): this {
    super.set(sessionId, at);
    if (this.file) this.later();
    return this;
  }

  /** Write now (Resonant is stopping). */
  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.file) return;
    const since = Date.now() - KEEP_MS;
    const out: Record<string, number> = {};
    for (const [id, at] of this) if (at > since) out[id] = at;
    try {
      const tmp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(out));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error("Couldn't note which sessions Resonant closed:", err instanceof Error ? err.message : err);
    }
  }

  private later(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => this.flush(), 1_000);
    this.timer.unref?.();
  }
}
