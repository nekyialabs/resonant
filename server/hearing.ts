import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { BuiltInEars } from "./listen/engine.js";
import { PICTURE_LAYOUT } from "./listen/picture.js";
import { BuiltInSpeech, type Speech, type Words } from "./listen/speech.js";

// Hearing: Claude can't hear audio, so Clod listens for it. Each audio file (a voice note on
// Home, an audio file sent in chat) is listened to on this machine with Google's YAMNet sound
// model, which names the sounds, voices and instruments in it and when they happen. What it
// heard is kept as words Claude reads; music also gets a picture Claude can look at. Where
// someone talks (or sings), Whisper writes down what they say (server/listen/speech.ts). No
// keys, nothing leaves the machine.
//
// The ears are built in (server/listen: YAMNet in TypeScript, ffmpeg to open files). HEAR_MUSIC
// swaps in a hear-music command line instead (`listen`, 0.3 or later), such as a newer version.
// Without working ears, audio still works: Clod says why it couldn't listen.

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
  /** A picture of the sound on this machine (waveform, spectrogram, chroma), made for music. */
  picture?: string | null;
  /** What is where in the picture. */
  pictureLayout?: string | null;
  /** What was said, written down, when there was talk or singing. */
  words?: Words | null;
  /** Why the talk couldn't be written down. */
  wordsError?: string | null;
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
  /** What Clod listens with, as text. */
  command: string | null;
  reason: string | null;
  /** Speech to text: what writes the words down, or why it can't. */
  words?: { available: boolean; command: string | null; reason: string | null } | null;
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
const TIMEOUT_MS = 10 * 60 * 1000;
const PICTURE_TIMEOUT_MS = 2 * 60 * 1000;
/** Music or singing at least this share of the file gets a picture too. */
const PICTURE_SHARE = 0.3;
const MAX_PICTURE = 5 * 1024 * 1024;

/** Whether Claude should also see a picture of this sound: music and singing, where shape matters. */
export const wantsPicture = (h: HearResult): h is Heard => isHeard(h) && (h.mix.music ?? 0) + (h.mix.singing ?? 0) >= PICTURE_SHARE;

/** Turn hear-music's JSON into what Clod keeps. */
export function fromListen(raw: unknown): Heard {
  const r = (raw ?? {}) as Record<string, any>;
  if (typeof r.summary !== "string") throw new Error("the listener gave an answer Clod doesn't understand");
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
    words: fromSpeech(r.speech),
    heardAt: new Date().toISOString(),
  };
}

/** Words a hear-music listen wrote down itself (faster-whisper's shape), if it did. */
function fromSpeech(raw: unknown): Words | null {
  const r = raw as { text?: unknown; segments?: unknown; language?: unknown; model?: unknown } | null | undefined;
  if (!r || !Array.isArray(r.segments)) return null;
  const segments = r.segments
    .map((s: any) => ({ at: Number(s?.start) || 0, end: Number(s?.end) || 0, text: String(s?.text ?? "").trim() }))
    .filter((s) => s.text);
  return {
    text: typeof r.text === "string" ? r.text.trim() : segments.map((s) => s.text).join(" "),
    segments,
    language: typeof r.language === "string" ? r.language : null,
    model: typeof r.model === "string" ? r.model.replace(/^faster-whisper\//, "Whisper ") : "Whisper",
  };
}

/** Whether there was talk or singing to write down. */
export const hasVoice = (h: Heard) => (h.mix.speech ?? 0) + (h.mix.singing ?? 0) > 0 || h.voices.length > 0;
/** Mostly singing rather than talk: the words are lyrics, and less sure. */
const sung = (h: Heard) => (h.mix.singing ?? 0) > (h.mix.speech ?? 0);

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;

/** What Claude reads about an audio file. */
export function heardText(h: HearResult): string {
  if (!isHeard(h)) return `Clod couldn't listen to it: ${h.error}`;
  const how = h.words ? "a sound model names the sounds, and Whisper writes down the words" : "a sound model; it names sounds";
  const lines = [`What Clod heard (${how}): ${h.summary}`];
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
  if (h.words) lines.push(wordsText(h.words, sung(h)));
  else if (h.wordsError) lines.push(`Words: Clod couldn't write down what was said: ${h.wordsError}`);
  return lines.join("\n");
}

/** The longest stretch of words Claude is sent from one file. */
const MAX_WORDS_CHARS = 20_000;

/** What was said, for Claude: one line, or a line per stretch of talk with when it starts. Always last in heardText. */
export function wordsText(w: Words, sung = false): string {
  const head = `Words (${w.model} on this machine${w.language ? `, ${w.language}` : ""}${sung ? "; sung, so less sure" : ""}; may have mistakes):`;
  if (!w.segments.length) return `${head} none made out.`;
  const body = w.segments.length === 1 ? ` ${w.segments[0]!.text}` : "\n" + w.segments.map((s) => `${clock(s.at)} ${s.text}`).join("\n");
  return head + (body.length > MAX_WORDS_CHARS ? `${body.slice(0, MAX_WORDS_CHARS)} … (cut here)` : body);
}

/** What hears: Clod's built-in ears, or a hear-music command. Swappable in tests. */
export interface Ears {
  /** What hearing runs on, or why it can't. */
  locate(): Promise<{ command: string } | { reason: string }>;
  /** Listen to a file; `draw` writes a picture of it to a path, if it can. */
  listen(file: string, maxSeconds: number): Promise<{ raw: unknown; draw: (out: string) => Promise<boolean>; layout: string | null }>;
}

/** Clod's own: YAMNet in a worker thread (server/listen). */
export function builtInEars(dataDir: string): Ears {
  const ears = new BuiltInEars(dataDir);
  return {
    locate: () => ears.locate(),
    async listen(file, maxSeconds) {
      const { raw, picture } = await ears.listen(file, maxSeconds, { picture: true });
      return {
        raw,
        layout: PICTURE_LAYOUT,
        draw: async (out) => {
          if (!picture) return false;
          fs.writeFileSync(out, picture);
          return true;
        },
      };
    },
  };
}

/** A hear-music command line (HEAR_MUSIC): `listen` for the words, `visualize` or `spectrogram` to draw. */
export function hearMusicEars(command: string, exec: Runner = run): Ears {
  const c = fs.existsSync(command) ? [command] : command.trim().split(/\s+/);
  const [cmd, ...pre] = c as [string, ...string[]];
  return {
    async locate() {
      try {
        const out = await exec(cmd, [...pre, "listen", "--help"], 20_000);
        if (/listen/i.test(out)) return { command: c.join(" ") };
      } catch (e) {
        const msg = (e as Error).message;
        if (!/invalid choice/i.test(msg)) return { reason: `hear-music (HEAR_MUSIC=${command}) didn't answer: ${msg}` };
      }
      return { reason: "hear-music (HEAR_MUSIC) is too old to listen. Update it to 0.3 or later, or unset HEAR_MUSIC to use Clod's own ears." };
    },
    async listen(file, maxSeconds) {
      const out = await exec(cmd, [...pre, "listen", path.resolve(file), "--max-seconds", String(maxSeconds)], TIMEOUT_MS);
      const draw = async (to: string) => {
        for (const how of ["visualize", "spectrogram"]) {
          try {
            fs.rmSync(to, { force: true });
            await exec(cmd, [...pre, how, path.resolve(file), "--out", path.resolve(to)], PICTURE_TIMEOUT_MS);
            const size = fs.existsSync(to) ? fs.statSync(to).size : 0;
            if (size > 0 && size <= MAX_PICTURE) return true;
          } catch {
            // Try the next way.
          }
        }
        fs.rmSync(to, { force: true });
        return false;
      };
      return { raw: JSON.parse(out), draw, layout: null };
    },
  };
}

/** Clod's own ears (the model lives in dataDir/hearing), unless HEAR_MUSIC names a hear-music. */
export function defaultEars(dataDir: string): Ears {
  const custom = process.env.HEAR_MUSIC?.trim();
  return custom ? hearMusicEars(custom) : builtInEars(dataDir);
}

/** Clod's own speech to text (Whisper; the model lives in dataDir/hearing). */
export function defaultSpeech(dataDir: string): Speech {
  return new BuiltInSpeech(dataDir);
}

export class Hearing {
  private found: Promise<{ command: string } | { reason: string }> | null = null;
  /** The last status found, for pages that can't wait (Command). */
  known: HearingStatus | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private speechFound: Promise<{ command: string } | { reason: string }> | null = null;

  constructor(
    private readonly ears: Ears = defaultEars("data"),
    /** Writes down what's said; null for sounds only. */
    private readonly speech: Speech | null = null,
  ) {}

  /** Whether speech to text works, cached like the ears. */
  private locateSpeech(): Promise<{ command: string } | { reason: string }> {
    if (!this.speech) return Promise.resolve({ reason: "speech to text isn't set up" });
    if (!this.speechFound) {
      const found = this.speech.locate().catch((e: Error) => ({ reason: e.message || "speech to text isn't working" }));
      this.speechFound = found;
      void found.then((f) => {
        if ("reason" in f) setTimeout(() => this.speechFound === found && (this.speechFound = null), 60_000).unref?.();
      });
    }
    return this.speechFound;
  }

  /** Whether the ears work, cached. A miss is tried again after a minute. */
  private locate(): Promise<{ command: string } | { reason: string }> {
    if (!this.found) {
      const found = this.ears.locate().catch((e: Error) => ({ reason: e.message || "hearing isn't working" }));
      this.found = found;
      void found.then((f) => {
        if ("reason" in f) setTimeout(() => this.found === found && (this.found = null), 60_000).unref?.();
      });
    }
    return this.found;
  }

  async status(): Promise<HearingStatus> {
    const f = await this.locate();
    const st: HearingStatus = "command" in f ? { available: true, command: f.command, reason: null } : { available: false, command: null, reason: f.reason };
    this.known = { ...st, words: this.known?.words ?? null };
    if (this.speech) {
      // The speech model can take a few minutes to download the first time; don't hold up the sounds.
      void this.locateSpeech().then((w) => {
        const words = "command" in w ? { available: true, command: w.command, reason: null } : { available: false, command: null, reason: w.reason };
        this.known = { ...(this.known ?? st), words };
        this.onStatus?.();
      });
    }
    return this.known;
  }

  /**
   * Just the words, for a voice message where full listening is off: Whisper only, no sound
   * model. Null when this machine can't write words down right now (no speech model yet, or it
   * failed), so the caller listens in full instead.
   */
  hearWords(file: string): Promise<Words | null> {
    const speech = this.speech;
    if (!speech) return Promise.resolve(null);
    const job = this.queue.then(async (): Promise<Words | null> => {
      const w = await this.locateSpeech();
      if ("reason" in w) return null;
      try {
        return await speech.transcribe(path.resolve(file), MAX_SECONDS);
      } catch {
        return null;
      }
    });
    this.queue = job.catch(() => undefined);
    return job;
  }

  /** Called when what hearing can do changes (the speech model became ready, say). */
  onStatus: (() => void) | null = null;

  /**
   * Listen to one file, one at a time, so a pile of voice notes doesn't swamp the machine.
   * With `picture`, music and singing are also drawn next to the file (`<file>.picture.png`).
   */
  hear(file: string, picture = false): Promise<HearResult> {
    const job = this.queue.then(async (): Promise<HearResult> => {
      const heardAt = new Date().toISOString();
      const f = await this.locate();
      if ("reason" in f) return { error: f.reason, heardAt };
      try {
        const { raw, draw, layout } = await this.ears.listen(path.resolve(file), MAX_SECONDS);
        const heard = fromListen(raw);
        if (this.speech && !heard.words && hasVoice(heard)) {
          const w = await this.locateSpeech();
          if ("reason" in w) heard.wordsError = w.reason;
          else {
            try {
              heard.words = await this.speech.transcribe(path.resolve(file), MAX_SECONDS);
            } catch (e) {
              heard.wordsError = (e as Error).message.slice(0, 300) || "speech to text failed";
            }
          }
        }
        if (picture && wantsPicture(heard)) {
          const out = `${path.resolve(file)}.picture.png`;
          if (await draw(out).catch(() => false)) {
            heard.picture = out;
            heard.pictureLayout = layout;
          }
        }
        return heard;
      } catch (e) {
        return { error: (e as Error).message.slice(0, 300) || "listening failed", heardAt };
      }
    });
    this.queue = job.catch(() => undefined);
    return job;
  }

  /** Listen, and for music also draw it. */
  hearWithPicture(file: string): Promise<HearResult> {
    return this.hear(file, true);
  }
}

/** What Claude is told about a picture of the sound, and what more it can do. */
export const PICTURE_NOTE = (p: string, layout?: string | null) =>
  `A picture of the sound is attached, saved at ${p}${layout ? ` (${layout})` : ""}. To look closer (notes, beats, MIDI), work on the audio file with tools on this machine.`;

/** The summary of a voice message heard for its words only (the page shows it under the player). */
export const WORDS_ONLY = "Words only. Full listening is off for voice messages on this machine.";

/** Extensions for audio sent in chat, so the saved file opens in other tools too. */
const EXT: Record<string, string> = {
  "audio/mpeg": ".mp3", "audio/mp3": ".mp3", "audio/mp4": ".m4a", "audio/x-m4a": ".m4a", "audio/aac": ".aac",
  "audio/wav": ".wav", "audio/x-wav": ".wav", "audio/wave": ".wav", "audio/ogg": ".ogg", "audio/opus": ".opus",
  "audio/webm": ".webm", "audio/flac": ".flac", "audio/x-flac": ".flac", "video/mp4": ".mp4", "video/webm": ".webm",
  "video/quicktime": ".mov",
};

/**
 * Audio sent in chat: save it on this machine (data/chat-audio), listen to it, and send Claude
 * the words instead, with where the file is so Claude can work with it. Music and singing also
 * come with a picture of the sound, as an image Claude sees. Other files pass through.
 */
export async function hearAttachments<A extends { kind: string; name: string; mediaType: string; data: string; voice?: boolean; seconds?: number }>(
  files: A[],
  hearing: Hearing,
  dir: string,
  /** How voice messages are heard on this machine (Settings › General): just the words, or in full. */
  voiceListening: "words" | "full" = "full",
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
    const { voice: _voice, seconds: _seconds, ...rest } = f;
    if (f.voice && voiceListening === "words") {
      const words = await hearing.hearWords(saved);
      if (words) {
        const length = f.seconds ? ` (${clock(f.seconds)})` : "";
        const lines = [
          `A voice message${length}, recorded by the person and sent to you in chat. Saved on this machine at ${saved}.`,
          `What Clod heard (Whisper writes down the words): ${WORDS_ONLY}`,
          wordsText(words),
        ];
        out.push({ ...(rest as A), kind: "text", mediaType: "text/plain", name: `${f.name} · heard`, data: lines.join("\n") });
        continue;
      }
      // No words to be had here: listen in full instead, so something reaches Claude.
    }
    const heard = await hearing.hearWithPicture(saved);
    const length = isHeard(heard) && heard.duration ? ` (${clock(heard.duration)})` : "";
    const lines = [
      f.voice
        ? `A voice message${length}, recorded by the person and sent to you in chat. Saved on this machine at ${saved}.`
        : `Audio file "${f.name}"${length}, sent by the person. Saved on this machine at ${saved}.`,
    ];
    const picture = isHeard(heard) && heard.picture ? heard.picture : null;
    if (picture) lines.push(PICTURE_NOTE(picture, isHeard(heard) ? heard.pictureLayout : null));
    // What was heard goes last: the words, if any, run to the end.
    lines.push(heardText(heard));
    out.push({ ...(rest as A), kind: "text", mediaType: "text/plain", name: `${f.name} · heard`, data: lines.join("\n") });
    if (picture) {
      out.push({ ...(rest as A), kind: "image", mediaType: "image/png", name: `${f.name} · picture`, data: fs.readFileSync(picture).toString("base64") });
    }
  }
  return out;
}
