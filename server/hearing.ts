import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// Hearing: Claude can't hear audio, so Clod listens for it. Each audio file (a voice note on
// Home, an audio file sent in chat) goes through hear-music's `listen` on this machine, which
// names the sounds, voices and instruments in it and when they happen. What it heard is kept
// as words Claude reads. hear-music runs Google's YAMNet sound model locally: no keys, nothing
// leaves the machine.
//
// Clod finds hear-music on PATH, or `python -m hear_music`; HEAR_MUSIC overrides it (a path to
// the launcher, or a command line). Without it, audio still works: Clod says it couldn't listen.

export interface HeardSound {
  label: string;
  /** Variants heard as part of it ("Bark" for a dog). */
  details: string[];
  /** Seconds where it starts, the first few times. */
  at: number[];
}

export interface Heard {
  summary: string;
  duration: number;
  /** Share of the file: speech, singing, music, quiet, other. */
  mix: Record<string, number>;
  voices: string[];
  instruments: string[];
  genres: string[];
  sounds: HeardSound[];
  tempo: number | null;
  key: string | null;
  heardAt: string;
}

export interface HearFailed {
  error: string;
  heardAt: string;
}

export type HearResult = Heard | HearFailed;

export const isHeard = (h: HearResult | null | undefined): h is Heard => Boolean(h && "summary" in h);

export interface HearingStatus {
  available: boolean;
  /** The command Clod runs, as text. */
  command: string | null;
  reason: string | null;
}

/** Runs a command and gives back stdout; rejects with stderr. Swappable in tests. */
export type Runner = (cmd: string, args: string[], timeoutMs: number) => Promise<string>;

const run: Runner = (cmd, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        const code = (err as NodeJS.ErrnoException).code;
        const msg = code === "ENOENT" ? "not found" : String(stderr || err.message).trim().split("\n").slice(-3).join(" ");
        reject(new Error(msg || "failed"));
      } else resolve(String(stdout));
    });
  });

/** The longest stretch listened to: past this, only the start is heard. */
export const MAX_SECONDS = 15 * 60;
const TIMEOUT_MS = 3 * 60 * 1000;

function candidates(): string[][] {
  const custom = process.env.HEAR_MUSIC?.trim();
  if (custom) return [fs.existsSync(custom) ? [custom] : custom.split(/\s+/)];
  const py = process.platform === "win32" ? [["python"], ["py", "-3"]] : [["python3"], ["python"]];
  return [["hear-music"], ...py.map((p) => [...p, "-m", "hear_music"])];
}

/** Turn hear-music's JSON into what Clod keeps. */
export function fromListen(raw: unknown): Heard {
  const r = (raw ?? {}) as Record<string, any>;
  if (typeof r.summary !== "string") throw new Error("hear-music gave an answer Clod doesn't understand");
  const names = (xs: unknown, n = 6) => (Array.isArray(xs) ? xs.map((x) => String(x?.label ?? "")).filter(Boolean).slice(0, n) : []);
  const music = r.music_analysis as { tempo_bpm?: number | null; key?: { tonic: string; mode: string; confidence?: number } | null } | null;
  return {
    summary: r.summary.slice(0, 1200),
    duration: Number(r.duration) || 0,
    mix: Object.fromEntries(Object.entries((r.mix ?? {}) as Record<string, unknown>).map(([k, v]) => [k, Number(v) || 0])),
    voices: names(r.voices, 4),
    instruments: names(r.instruments),
    genres: names(r.genres, 3),
    sounds: (Array.isArray(r.sounds) ? r.sounds : []).slice(0, 10).map((s: any) => ({
      label: String(s?.label ?? ""),
      details: Array.isArray(s?.details) ? s.details.map(String).slice(0, 4) : [],
      at: Array.isArray(s?.times) ? s.times.map((t: unknown) => Number((t as number[])?.[0]) || 0).slice(0, 4) : [],
    })),
    tempo: typeof music?.tempo_bpm === "number" ? Math.round(music.tempo_bpm) : null,
    key: music?.key && (music.key.confidence ?? 1) >= 0.6 ? `${music.key.tonic} ${music.key.mode}` : null,
    heardAt: new Date().toISOString(),
  };
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;

/** What Claude reads about an audio file. */
export function heardText(h: HearResult): string {
  if (!isHeard(h)) return `Clod couldn't listen to it: ${h.error}`;
  const lines = [`What Clod heard (hear-music, a sound model; it names sounds, it doesn't transcribe words): ${h.summary}`];
  if (h.sounds.length) {
    lines.push(
      "Sounds: " +
        h.sounds
          .map((s) => `${s.label}${s.details.length ? ` (${s.details.join(", ")})` : ""}${s.at.length ? ` at ${s.at.map(clock).join(", ")}` : ""}`)
          .join("; "),
    );
  }
  if (h.instruments.length) lines.push(`Instruments (a first guess): ${h.instruments.join(", ")}`);
  if (h.genres.length) lines.push(`Sounds like: ${h.genres.join(", ")}`);
  return lines.join("\n");
}

export class Hearing {
  private found: Promise<string[] | null> | null = null;
  private lastReason: string | null = null;
  /** The last status found, for pages that can't wait (Command). */
  known: HearingStatus | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly exec: Runner = run) {}

  /** The first hear-music command that answers, cached. A miss is retried after a minute. */
  private locate(): Promise<string[] | null> {
    if (!this.found) {
      this.found = (async () => {
        const reasons: string[] = [];
        for (const c of candidates()) {
          try {
            const out = await this.exec(c[0], [...c.slice(1), "listen", "--help"], 20_000);
            if (/listen/i.test(out)) {
              this.lastReason = null;
              return c;
            }
            reasons.push(`${c.join(" ")}: an older hear-music without listen`);
          } catch (e) {
            const msg = (e as Error).message;
            reasons.push(/invalid choice/i.test(msg) ? `${c.join(" ")}: an older hear-music without listen` : `${c.join(" ")}: ${msg}`);
          }
        }
        this.lastReason = reasons.some((r) => r.includes("older"))
          ? "hear-music is installed but too old to listen. Update it to 0.3 or later."
          : "hear-music isn't installed on this machine.";
        setTimeout(() => (this.found = null), 60_000).unref?.();
        return null;
      })();
    }
    return this.found;
  }

  async status(): Promise<HearingStatus> {
    const c = await this.locate();
    this.known = { available: Boolean(c), command: c ? c.join(" ") : null, reason: c ? null : this.lastReason };
    return this.known;
  }

  /** Listen to one file. One at a time, so a pile of voice notes doesn't swamp the machine. */
  hear(file: string): Promise<HearResult> {
    const job = this.queue.then(async (): Promise<HearResult> => {
      const heardAt = new Date().toISOString();
      const c = await this.locate();
      if (!c) return { error: this.lastReason ?? "hear-music isn't installed on this machine.", heardAt };
      try {
        const out = await this.exec(c[0], [...c.slice(1), "listen", path.resolve(file), "--max-seconds", String(MAX_SECONDS)], TIMEOUT_MS);
        return fromListen(JSON.parse(out));
      } catch (e) {
        return { error: (e as Error).message.slice(0, 300) || "hear-music failed", heardAt };
      }
    });
    this.queue = job.catch(() => undefined);
    return job;
  }
}

/** Extensions for audio sent in chat, so the saved file opens in other tools too. */
const EXT: Record<string, string> = {
  "audio/mpeg": ".mp3", "audio/mp3": ".mp3", "audio/mp4": ".m4a", "audio/x-m4a": ".m4a", "audio/aac": ".aac",
  "audio/wav": ".wav", "audio/x-wav": ".wav", "audio/wave": ".wav", "audio/ogg": ".ogg", "audio/opus": ".opus",
  "audio/webm": ".webm", "audio/flac": ".flac", "audio/x-flac": ".flac", "video/mp4": ".mp4", "video/webm": ".webm",
  "video/quicktime": ".mov",
};

/**
 * Audio sent in chat: save it on this machine (data/chat-audio), listen to it, and send Claude
 * the words instead, with where the file is so Claude can work with it. Other files pass through.
 */
export async function hearAttachments<A extends { kind: string; name: string; mediaType: string; data: string }>(
  files: A[],
  hearing: Hearing,
  dir: string,
): Promise<A[]> {
  if (!files.some((f) => f.kind === "audio")) return files;
  const out: A[] = [];
  for (const f of files) {
    if (f.kind !== "audio") {
      out.push(f);
      continue;
    }
    const ext = path.extname(f.name).toLowerCase().match(/^\.[a-z0-9]{1,5}$/)?.[0] ?? EXT[f.mediaType.toLowerCase()] ?? "";
    fs.mkdirSync(dir, { recursive: true });
    const saved = path.join(dir, `${crypto.randomUUID().slice(0, 12)}${ext}`);
    fs.writeFileSync(saved, Buffer.from(f.data, "base64"));
    const heard = await hearing.hear(saved);
    const length = isHeard(heard) && heard.duration ? ` (${clock(heard.duration)})` : "";
    const text = [`Audio file "${f.name}"${length}, sent by the person. Saved on this machine at ${saved}.`, heardText(heard)].join("\n");
    out.push({ ...f, kind: "text", mediaType: "text/plain", name: `${f.name} · heard`, data: text });
  }
  return out;
}
