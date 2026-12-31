import fs from "node:fs";
import path from "node:path";
import type { Express, Request, Response } from "express";
import { requireAuth } from "./auth.js";
import { config } from "./config.js";
import { clock } from "./listen/describe.js";
import type { VoiceMeasures } from "./listen/voice.js";
import type { UsualInfo } from "./protocol.js";

// Your usual (Settings › Hearing): what the person's voice messages usually measure, so the agent
// can read "128 words a minute, usually 150 to 170" instead of a bare number. Off until it's
// switched on. It keeps numbers only (pace, pauses, pitch, how long they talked) for the latest
// voice messages, in data/usual.json on this machine: no sound, no words, no times of day. It says
// what is different and never what that means; reading it is the agent's part, who knows them.
//
//   GET    /api/usual   whether it's on, and how many voice messages it knows
//   PATCH  /api/usual   { on }
//   DELETE /api/usual   forget every number
//
// Loudness is left out: how far the phone was held changes it more than the voice does.

/** One voice message, as numbers. */
interface Note {
  /** What wrote the words down: models find the edges of talk differently, so only like is compared with like. */
  by: string;
  talking: number;
  pace: number | null;
  pauses: number | null;
  pitch: number | null;
}

/** This many voice messages before anything is compared. */
export const ENOUGH = 5;
/** The latest ones count: a usual moves with the person. */
const KEPT = 60;
/** Less talk than this is too short to measure a pace or a pitch by. */
const MIN_TALK = 8;

const COMPARED = [
  // least: the narrowest "usual" may be on either side of the middle, so a very even voice isn't called unusual for a hair.
  { of: "pace", name: "pace", say: (v: number) => String(Math.round(v)), unit: " words a minute", least: (m: number) => m * 0.05 },
  { of: "pauses", name: "pauses", say: (v: number) => String(Math.round(v * 10) / 10), unit: " a minute", least: () => 1 },
  { of: "pitch", name: "pitch", say: (v: number) => String(Math.round(v)), unit: " Hz", least: (m: number) => m * 0.03 },
  { of: "talking", name: "talking for", say: clock, unit: "", least: (m: number) => Math.max(5, m * 0.2) },
] as const;

/** From the 10th to the 90th percentile, and no narrower than `least` around the middle. */
function usually(xs: number[], least: (middle: number) => number): { low: number; high: number } {
  const s = [...xs].sort((a, b) => a - b);
  const at = (p: number) => {
    const i = (s.length - 1) * p;
    const lo = Math.floor(i);
    return s[lo]! + (s[Math.ceil(i)]! - s[lo]!) * (i - lo);
  };
  const middle = at(0.5);
  const room = least(middle);
  return { low: Math.max(0, Math.min(at(0.1), middle - room)), high: Math.max(at(0.9), middle + room) };
}

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export class Usual {
  private on = false;
  private notes: Note[] = [];

  constructor(private readonly file: string) {
    try {
      const v = JSON.parse(fs.readFileSync(file, "utf8")) as { on?: unknown; notes?: unknown };
      this.on = v.on === true;
      const orNull = (x: unknown) => (isNumber(x) ? x : null);
      this.notes = (Array.isArray(v.notes) ? (v.notes as Partial<Note>[]) : [])
        .filter((n) => n && isNumber(n.talking))
        .map((n) => ({ by: String(n.by ?? ""), talking: n.talking!, pace: orNull(n.pace), pauses: orNull(n.pauses), pitch: orNull(n.pitch) }))
        .slice(-KEPT);
    } catch {
      /* nothing kept yet */
    }
  }

  private write(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ on: this.on, notes: this.notes }), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  info(): UsualInfo {
    const by = this.notes.at(-1)?.by;
    return { on: this.on, notes: this.notes.filter((n) => n.by === by).length, enough: ENOUGH };
  }

  set(on: boolean): void {
    this.on = on;
    this.write();
  }

  forget(): void {
    this.notes = [];
    this.write();
  }

  /**
   * A voice message just measured: how it compares with the ones before it, as a line for the
   * agent, and then it counts for the next. Null while off, still learning, or for a short one.
   */
  hear(v: VoiceMeasures, by: string): string | null {
    if (!this.on || v.talking < MIN_TALK) return null;
    const note: Note = { by, talking: v.talking, pace: v.wordsPerMinute, pauses: v.pauses?.perMinute ?? null, pitch: v.pitch?.median ?? null };
    const line = this.compare(note);
    this.notes = [...this.notes, note].slice(-KEPT);
    try {
      this.write();
    } catch (e) {
      console.warn(`[hearing] your usual couldn't be saved: ${(e as Error).message}`);
    }
    return line;
  }

  private compare(note: Note): string | null {
    const before = this.notes.filter((n) => n.by === note.by);
    const different: string[] = [];
    const same: string[] = [];
    for (const c of COMPARED) {
      const now = note[c.of];
      const xs = before.map((n) => n[c.of]).filter(isNumber);
      if (now === null || xs.length < ENOUGH) continue;
      const { low, high } = usually(xs, c.least);
      const range = `${c.say(low)} to ${c.say(high)}${c.unit}`;
      if (now < low || now > high) different.push(`${c.name} ${c.say(now)}, usually ${range}`);
      else same.push(`${c.name} (${range})`);
    }
    if (!different.length && !same.length) return null;
    const bits = [...different, ...(same.length ? [`${different.length ? "as usual" : "all as usual"}: ${same.join(", ")}`] : [])];
    return `Against their usual (their last ${before.length} voice messages; measured, not interpreted): ${bits.join("; ")}.`;
  }
}

/** This machine's. */
export const usual = new Usual(path.join(config.dataDir, "usual.json"));

export function registerUsual(app: Express, u: Usual = usual): void {
  app.get("/api/usual", requireAuth, (_req: Request, res: Response) => {
    res.json(u.info());
  });
  app.patch("/api/usual", requireAuth, (req: Request, res: Response) => {
    const on = (req.body as { on?: unknown } | undefined)?.on;
    if (typeof on !== "boolean") return void res.status(400).json({ error: "on is true or false" });
    u.set(on);
    res.json(u.info());
  });
  app.delete("/api/usual", requireAuth, (_req: Request, res: Response) => {
    u.forget();
    res.json(u.info());
  });
}
