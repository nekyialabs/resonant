import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import type { PermissionMode, SessionSettings } from "./protocol.js";

// Turns that were running, kept on disk so a restart doesn't silently lose them.
//
// data/running-turns.json holds every session Claude was working in, with the model, effort
// and mode it ran with and any messages queued behind the turn. It changes when a turn starts
// or ends, and `aliveAt` moves every 30 seconds while anything runs, so after a restart Resonant
// can tell how long it was gone. When Resonant is asked to stop (a deploy, an update, PM2), the
// file is frozen first: closing the sessions on the way out mustn't count as their turns ending.
//
// At the next start, hub.carryOn() picks each turn up again, or says it was stopped.

export interface RunningTurn {
  sessionId: string;
  cwd: string;
  settings: SessionSettings;
  /** A routine's run in a mode of its own: the mode to go back to when the turn ends. */
  modeAfter: PermissionMode | null;
  /** When the turn started. */
  since: number;
  /** Messages sent while Claude worked that hadn't gone in yet. files: how many were attached. */
  queue: { text: string; files: number }[];
}

export interface SavedTurns {
  /** The last moment the Resonant that wrote this was known to be running. */
  aliveAt: number;
  turns: RunningTurn[];
}

/** What a runner tells the store about itself. */
export interface TurnSource {
  sessionId: string | null;
  cwd: string;
  status: string;
  settings: SessionSettings;
  modeAfter: PermissionMode | null;
  queue: { text: string; files: number }[];
}

const HEARTBEAT_MS = 30_000;

export class TurnStore {
  private readonly turns = new Map<string, RunningTurn>();
  private frozen = false;
  private beat: NodeJS.Timeout | null = null;

  constructor(private readonly file = path.join(config.dataDir, "running-turns.json")) {}

  /**
   * Read what the last Resonant left, and start afresh. Anything Resonant runs from here on is written
   * down as it goes.
   */
  take(): SavedTurns | null {
    let saved: SavedTurns | null = null;
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, "utf8")) as Partial<SavedTurns>;
      if (Array.isArray(raw.turns) && raw.turns.length) saved = { aliveAt: Number(raw.aliveAt) || 0, turns: raw.turns.filter(isTurn) };
    } catch {
      // none, or unreadable: nothing to carry on
    }
    this.write();
    return saved?.turns.length ? saved : null;
  }

  /** A session's status or queue changed. A runner that's gone or idle ends its record. */
  note(sessionId: string, runner: TurnSource | undefined): void {
    if (this.frozen) return;
    const before = this.turns.get(sessionId);
    if (!runner || runner.status === "idle" || runner.sessionId !== sessionId) {
      if (!before) return;
      this.turns.delete(sessionId);
    } else {
      this.turns.set(sessionId, {
        sessionId,
        cwd: runner.cwd,
        settings: runner.settings,
        modeAfter: runner.modeAfter,
        since: before?.since ?? Date.now(),
        queue: runner.queue.map((q) => ({ text: q.text, files: q.files })),
      });
    }
    this.write();
  }

  /** /clear moved a running turn to a new id. */
  forget(sessionId: string): void {
    if (this.frozen || !this.turns.delete(sessionId)) return;
    this.write();
  }

  /** Resonant is stopping on purpose: what's running now is what the next start carries on. */
  freeze(): void {
    if (this.frozen) return;
    this.write();
    this.frozen = true;
    if (this.beat) clearInterval(this.beat);
    this.beat = null;
  }

  get running(): RunningTurn[] {
    return [...this.turns.values()];
  }

  private write(): void {
    if (this.frozen) return;
    const saved: SavedTurns = { aliveAt: Date.now(), turns: this.running };
    try {
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(saved, null, 2));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error("Couldn't write down the running turns:", err instanceof Error ? err.message : err);
    }
    // While anything runs, keep saying Resonant is alive, so a later start knows how long it was gone.
    if (this.turns.size && !this.beat) {
      this.beat = setInterval(() => this.write(), HEARTBEAT_MS);
      this.beat.unref?.();
    } else if (!this.turns.size && this.beat) {
      clearInterval(this.beat);
      this.beat = null;
    }
  }
}

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isTurn(t: unknown): t is RunningTurn {
  const r = t as RunningTurn;
  return Boolean(
    r && typeof r.sessionId === "string" && SESSION_ID.test(r.sessionId) && typeof r.cwd === "string" && r.settings && typeof r.settings === "object",
  );
}

/** What Claude reads when Resonant picks a turn up again, and the dim line the person sees. */
export function carryOnNote(agent: string): string {
  const say = `Resonant restarted while ${agent} was working, so ${agent} picked the turn up again.`;
  const text =
    "Resonant, the app running this session, restarted while you were working, which cut your turn off. " +
    "Carry on with what you were doing. A step you started just before may or may not have finished, " +
    "so check before you repeat it. If you had already finished, say so in a line.";
  return `<resonant-note say="${attr(say)}">${text}</resonant-note>\n\n`;
}

/** What waits for the next message in a turn Resonant couldn't pick up again. */
export function stoppedNote(reason: string): { say: string; text: string } {
  return {
    say: `A restart of Resonant stopped the turn before this one. ${reason}`.slice(0, 200),
    text: "Resonant, the app running this session, restarted during your last turn, which cut it off before it finished. Take that into account.",
  };
}

const attr = (s: string) => s.replace(/[&"<>\r\n]/g, (c) => ({ "&": "&amp;", '"': "&quot;", "<": "&lt;", ">": "&gt;" })[c] ?? " ");

/** "4 minutes", "2 hours" */
export function spell(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 2) return "a minute";
  if (min < 90) return `${min} minutes`;
  const h = Math.round(min / 60);
  return h < 36 ? `${h} hours` : `${Math.round(h / 24)} days`;
}
