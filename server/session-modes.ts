import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import { isMode } from "./models.js";
import type { PermissionMode } from "./protocol.js";

// Each session's permission mode, kept on disk by the machine that runs it.
//
// The page used to be the only one that remembered a session's mode, in its own browser
// storage. Claude Code doesn't keep it either: a session that's resumed starts in whatever
// mode it's given. So once Resonant closed a session (a restart, or 30 minutes idle), a page that
// hadn't made the pick (the phone, another browser, the same browser at another address, a
// chat that moved to a new id after "Edit from here") showed "Ask before acting", and its next
// message resumed the session in it. Kept here, every page sees the same mode, and a resumed
// session gets it back.

/** Sessions untouched this long are forgotten, and at most this many are kept. */
const KEEP_MS = 180 * 24 * 60 * 60_000;
const MAX = 2000;

interface Entry {
  mode: PermissionMode;
  at: number;
}

export class SessionModes {
  private readonly modes = new Map<string, Entry>();
  private timer: NodeJS.Timeout | null = null;
  private readonly file: string | null;

  /** file: where to keep them; null keeps them in memory only (tests). */
  constructor(file: string | null = path.join(config.dataDir, "session-modes.json")) {
    this.file = file;
    if (!file) return;
    try {
      const saved = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
      const since = Date.now() - KEEP_MS;
      for (const [id, raw] of Object.entries(saved)) {
        const e = raw as Partial<Entry> | null;
        if (e && isMode(e.mode) && typeof e.at === "number" && e.at > since) this.modes.set(id, { mode: e.mode, at: e.at });
      }
    } catch {
      // none yet, or unreadable: start empty
    }
  }

  get(sessionId: string): PermissionMode | undefined {
    return this.modes.get(sessionId)?.mode;
  }

  has(sessionId: string): boolean {
    return this.modes.has(sessionId);
  }

  set(sessionId: string, mode: PermissionMode): void {
    if (!isMode(mode)) return;
    const was = this.modes.get(sessionId);
    // Newest last, so the oldest go first when there are too many.
    this.modes.delete(sessionId);
    this.modes.set(sessionId, { mode, at: Date.now() });
    // Only the mode matters on disk; the time just keeps the list from growing forever.
    if (was?.mode !== mode || Date.now() - was.at > 24 * 60 * 60_000) this.later();
  }

  /** Write now (Resonant is stopping). */
  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.file) return;
    const since = Date.now() - KEEP_MS;
    const kept = [...this.modes].filter(([, e]) => e.at > since).slice(-MAX);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(kept)));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error("Couldn't save the sessions' permission modes:", err instanceof Error ? err.message : err);
    }
  }

  private later(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => this.flush(), 1_000);
    this.timer.unref?.();
  }
}
