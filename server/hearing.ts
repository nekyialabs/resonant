import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { BuiltInEars } from "./listen/engine.js";
import type { HeardOn, Runner as ModelRunner } from "./listen/models.js";
import { CedTagger } from "./listen/tagger.js";
import { PICTURE_LAYOUT } from "./listen/picture.js";
import { clock } from "./listen/describe.js";
import { LAUGHTER, type Moment } from "./listen/moments.js";
import { partAt, partName, songText, type SongHeard, type SongPart } from "./listen/song.js";
import { BuiltInSpeech, type Speech, type Words } from "./listen/speech.js";
import { voicesText, voiceTag, type Turn } from "./listen/voices.js";
import type { VoiceMeasures } from "./listen/voice.js";

// Hearing: Claude can't hear audio, so Resonant listens for it. Each audio file (a voice note on
// Home, an audio file sent in chat) is listened to on this machine with Google's YAMNet sound
// model, which names the sounds, voices and instruments in it and when they happen. What it
// heard is kept as words Claude reads; music also gets a picture Claude can look at. Where
// someone talks (or sings), Whisper writes down what they say (server/listen/speech.ts). No
// keys, nothing leaves the machine.
//
// The ears are built in (server/listen: YAMNet in TypeScript, ffmpeg to open files). HEAR_MUSIC
// swaps in a hear-music command line instead (`listen`, 0.3 or later), such as a newer version.
// Without working ears, audio still works: Resonant says why it couldn't listen.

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
  /** Each sound once, with its likeliest one or two names and how sure, from the voice or the room. */
  moments?: Moment[];
  /** What named the sounds ("CED small"). */
  soundModel?: string | null;
  tempo: number | null;
  key: string | null;
  /** A song's parts: where it changes, builds and drops, and what comes back (listen/song.ts). */
  parts?: SongPart[] | null;
  /** What a song model on OpenRouter said of it, part by part (cloud-song.ts), or why it couldn't. */
  song?: SongHeard | { missing: string } | null;
  /** A picture of the sound on this machine (waveform, spectrogram, chroma), made for music. */
  picture?: string | null;
  /** What is where in the picture. */
  pictureLayout?: string | null;
  /** What was said, written down, when there was talk or singing. */
  words?: Words | null;
  /** Why the talk couldn't be written down. */
  wordsError?: string | null;
  /** Where the sounds were named, when a voice server is connected (listen/remote.ts). */
  heardOn?: HeardOn | null;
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
  /** What Resonant listens with, as text. */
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

/** Turn hear-music's JSON into what Resonant keeps. */
export function fromListen(raw: unknown): Heard {
  const r = (raw ?? {}) as Record<string, any>;
  if (typeof r.summary !== "string") throw new Error("the listener gave an answer Resonant doesn't understand");
  const names = (xs: unknown, n = 6) => (Array.isArray(xs) ? xs.map((x) => String(x?.label ?? "")).filter(Boolean).slice(0, n) : []);
  const music = r.music_analysis as { tempo_bpm?: number | null; key?: { tonic: string; mode: string; confidence?: number } | null; parts?: unknown } | null;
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
    ...(Array.isArray(r.moments) ? { moments: fromMoments(r.moments) } : {}),
    soundModel: typeof r.model?.name === "string" ? String(r.model.name).replace(/ \(.*$/, "") : null,
    tempo: typeof music?.tempo_bpm === "number" ? Math.round(music.tempo_bpm) : null,
    key: music?.key && (music.key.confidence ?? 1) >= 0.6 ? `${music.key.tonic} ${music.key.mode}` : null,
    ...(Array.isArray(music?.parts) && music.parts.length ? { parts: music.parts as SongPart[] } : {}),
    ...(r.song && typeof r.song === "object" ? { song: r.song as Heard["song"] } : {}),
    words: fromSpeech(r.speech),
    ...(r.heard_on && typeof r.heard_on === "object" ? { heardOn: { server: typeof r.heard_on.server === "string" ? r.heard_on.server : null, ...(typeof r.heard_on.why === "string" ? { why: r.heard_on.why } : {}) } } : {}),
    heardAt: new Date().toISOString(),
  };
}

/** Moments as a listener gave them, kept to what Resonant understands. */
function fromMoments(raw: unknown[]): Moment[] {
  return raw.slice(0, 24).flatMap((m: any): Moment[] => {
    const labels = Array.isArray(m?.labels) ? m.labels.slice(0, 2).map((l: any) => ({ label: String(l?.label ?? ""), score: Number(l?.score) || 0 })).filter((l: { label: string }) => l.label) : [];
    if (!labels.length) return [];
    const sure = m.sure === "sure" || m.sure === "likely" ? m.sure : "unsure";
    return [{ start: Number(m.start) || 0, end: Number(m.end) || 0, labels, sure, from: m.from === "voice" ? "voice" : "room" }];
  });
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

/** The voice in it as measured, when it's someone talking. */
const talkIn = (h: Heard): VoiceMeasures | null => (h.words && !sung(h) ? (h.words.voice ?? null) : null);

const score = (v: number) => v.toFixed(2).replace(/^0/, "");

/** A moment for Claude: "0:28 wail, moan or gasp (unsure: .34, .29)", "0:00–0:20 music (likely, .48)". */
function momentLine(m: Moment): string {
  const when = m.end - m.start > 3 ? `${clock(m.start)}–${clock(m.end)}` : clock(m.start);
  const names = m.labels.map((l) => l.label.toLowerCase());
  const scores = m.labels.map((l) => score(l.score)).join(", ");
  return `${when} ${names.length > 1 ? `${names[0]} or ${names[1]}` : names[0]} (${m.sure}${m.labels.length > 1 ? ":" : ","} ${scores})`;
}

/**
 * The voice as plain measurements, for Claude: pace, loudness, pauses, pitch, and laughter when
 * the sound model listened. `moments` is null when it didn't (just the words).
 */
export function voiceText(v: VoiceMeasures, moments: Moment[] | null): string {
  const bits: string[] = [`talking for ${clock(v.talking)}`];
  if (v.wordsPerMinute) bits.push(`${v.wordsPerMinute} words a minute`);
  if (v.loudness) {
    const l = v.loudness;
    const change = Math.abs(l.change) >= 3 ? `, ${Math.abs(l.change)} dB ${l.change > 0 ? "louder" : "quieter"} by the end` : ", steady from start to end";
    bits.push(`loudness ${l.median} dBFS in the middle (${l.low} to ${l.high})${change}`);
  }
  if (v.pauses) {
    const p = v.pauses;
    bits.push(p.count ? `${p.count} pause${p.count === 1 ? "" : "s"} of half a second or more (${p.perMinute} a minute, ${p.average} s on average, longest ${p.longest} s at ${clock(p.longestAt)})` : "no pauses of half a second or more");
  }
  if (v.pitch) bits.push(`pitch around ${v.pitch.median} Hz (${v.pitch.low} to ${v.pitch.high})`);
  if (moments) {
    const laughs = moments.filter((m) => m.from === "voice" && LAUGHTER.has(m.labels[0]!.label));
    bits.push(laughs.length ? `laughing at ${laughs.map((m) => `${clock(m.start)} (${m.sure})`).join(", ")}` : "no laughter heard");
  } else bits.push("laughter not listened for (just the words)");
  return `Voice (measured, not interpreted): ${bits.join("; ")}.`;
}

/**
 * Where it was heard, when a voice server is connected: "Heard on studio-pc's graphics card." or
 * "Heard here; the voice server didn't answer." Null without one.
 */
export function placeText(sounds?: HeardOn | null, words?: HeardOn | null): string | null {
  const a = sounds ?? words;
  const b = words ?? sounds;
  if (!a || !b) return null;
  if (Boolean(a.server) === Boolean(b.server)) return a.server ? `Heard on ${a.server}.` : `Heard here; ${b.why ?? a.why ?? "the voice server didn't answer"}.`;
  return a.server ? `Sounds heard on ${a.server}; words heard here (${b.why}).` : `Words heard on ${b.server}; sounds heard here (${a.why}).`;
}

/** How the voice sounded, from a voice server's or the cloud's model, or why it wasn't heard. Null without either. */
export function toneText(w: Words): string | null {
  if (w.tone) {
    const on = w.tone.on !== undefined ? w.tone.on : w.heardOn?.server;
    return `How it sounded (${w.tone.model}${on ? ` on ${on}` : ""}; observations, not verdicts): ${w.tone.text}`;
  }
  if (w.toneMissing) return `Tone not heard: ${w.toneMissing}.`;
  return null;
}

const SONG_HEAD =
  "Song shape (measured on this machine, not named: the same letter is the same music coming back, dB is against the moment before, and times are good to a second or two):";

/** What Claude reads about an audio file. `usual`: how a voice message compares with the person's others (usual.ts). */
export function heardText(h: HearResult, usual: string | null = null): string {
  if (!isHeard(h)) return `Resonant couldn't listen to it: ${h.error}`;
  const sounds = h.soundModel ?? "a sound model";
  const how = h.words ? `${sounds} names the sounds, and ${h.words.model} writes down the words` : `${sounds}; it names sounds`;
  const lines = [`What Resonant heard (${how}): ${h.summary}`];
  const place = placeText(h.heardOn, h.words?.heardOn);
  if (place) lines.push(place);
  const talk = talkIn(h);
  if (talk) lines.push(voiceText(talk, h.moments ?? null));
  if (usual) lines.push(usual);
  if (h.words?.voices) lines.push(voicesText(h.words.voices));
  const tone = h.words && !sung(h) ? toneText(h.words) : null;
  if (tone) lines.push(tone);
  if (h.moments) {
    const voice = h.moments.filter((m) => m.from === "voice");
    const room = h.moments.filter((m) => m.from === "room");
    const scores = "scores are the sound model's, 0 to 1";
    // AudioSet has no yawn: one comes out as a sigh, gasp or moan, which Claude should know.
    if (voice.length) lines.push(`Sounds from the voice (${scores}; the model has no name for a yawn, which comes out as a sigh, gasp or moan): ${voice.map(momentLine).join("; ")}`);
    const space = h.sounds.filter((s) => /^(Inside|Outside)/.test(s.label)).map((s) => s.label.toLowerCase());
    lines.push(
      `Room, apart from the voice: ${room.length ? `${room.map(momentLine).join("; ")}` : "nothing stood out"}${space.length ? `. Space: ${space.slice(0, 2).join(", ")}` : ""}${!voice.length && room.length ? ` (${scores})` : ""}`,
    );
  } else if (h.sounds.length) {
    lines.push(
      "Sounds: " +
        h.sounds
          .map((s) => `${s.label}${s.details.length ? ` (${s.details.join(", ")})` : ""}${s.at.length ? ` at ${s.at.map(clock).join(", ")}` : ""}`)
          .join("; "),
    );
  }
  const song = h.song && "overall" in h.song ? h.song : null;
  if (song?.overall) lines.push(`The song, as ${song.model} heard it on OpenRouter (observations; where they differ, trust what was measured): ${song.overall}`);
  else if (h.song && "missing" in h.song) lines.push(`What the song is like, part by part, wasn't heard: ${h.song.missing}.`);
  if (h.parts && (h.parts.length > 1 || song?.parts.some(Boolean)))
    lines.push(`${SONG_HEAD}${song ? ` After each part, what ${song.model} heard in it.` : ""}\n${songText(h.parts, song?.parts)}`);
  if (song?.instruments.length) lines.push(`Instruments: ${song.instruments.join(", ")}`);
  else if (h.instruments.length) lines.push(`Instruments (a first guess): ${h.instruments.join(", ")}`);
  if (h.genres.length) lines.push(`Sounds like: ${h.genres.join(", ")}`);
  if (h.words) lines.push(wordsText(h.words, sung(h), h.parts));
  else if (h.wordsError) lines.push(`Words: Resonant couldn't write down what was said: ${h.wordsError}`);
  return lines.join("\n");
}

/** The longest stretch of words Claude is sent from one file. */
const MAX_WORDS_CHARS = 20_000;

/** What was said, for Claude: one line, or a line per stretch of talk with when it starts, under the song's parts when it's sung. Always last in heardText. */
export function wordsText(w: Words, sung = false, parts?: SongPart[] | null): string {
  const head = `Words (${w.model} on ${w.heardOn?.server ?? "this machine"}${w.language ? `, ${w.language}` : ""}${sung ? "; sung, so less sure" : ""}${w.fellBack ? `; ${w.fellBack}` : ""}; may have mistakes):`;
  if (!w.segments.length) return `${head} none made out.`;
  const said = (s: Words["segments"][number]) => `${w.voices ? voiceTag(w.voices, s.at, s.end) : ""}${s.text}`;
  const body = w.segments.length === 1 ? ` ${said(w.segments[0]!)}` : "\n" + (sung && parts && parts.length > 1 ? lyricLines(w, parts) : w.segments.map((s) => `${clock(s.at)} ${said(s)}`)).join("\n");
  return head + (body.length > MAX_WORDS_CHARS ? `${body.slice(0, MAX_WORDS_CHARS)} … (cut here)` : body);
}

/** Sung words under the part they're sung in: "Part B again", then its lines. */
function lyricLines(w: Words, parts: SongPart[]): string[] {
  let part: SongPart | null = null;
  return w.segments.flatMap((s) => {
    // The middle of the line: one that starts a breath early still belongs to the part it leads into.
    const at = partAt(parts, (s.at + Math.max(s.at, s.end)) / 2);
    const line = `${clock(s.at)} ${s.text}`;
    if (!at || at === part) return [line];
    part = at;
    const name = partName(at);
    return [`${name[0]!.toUpperCase()}${name.slice(1)}:`, line];
  });
}

/** What hears: Resonant's built-in ears, or a hear-music command. Swappable in tests. */
export interface Ears {
  /** What hearing runs on, or why it can't. */
  locate(): Promise<{ command: string } | { reason: string }>;
  /** Listen to a file; `draw` writes a picture of it to a path, if it can. */
  listen(file: string, maxSeconds: number): Promise<{ raw: unknown; draw: (out: string) => Promise<boolean>; layout: string | null }>;
}

/** Resonant's own: CED or YAMNet (server/listen). `runner` runs CED: the hearing process unless given (a voice server in front of it). */
export function builtInEars(dataDir: string, runner?: ModelRunner): Ears {
  const ears = new BuiltInEars(dataDir, runner ? new CedTagger(dataDir, { runner }) : undefined);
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
      return { reason: "hear-music (HEAR_MUSIC) is too old to listen. Update it to 0.3 or later, or unset HEAR_MUSIC to use Resonant's own ears." };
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

/** Resonant's own ears (the model lives in dataDir/hearing), unless HEAR_MUSIC names a hear-music. */
export function defaultEars(dataDir: string, runner?: ModelRunner): Ears {
  const custom = process.env.HEAR_MUSIC?.trim();
  return custom ? hearMusicEars(custom) : builtInEars(dataDir, runner);
}

/** Resonant's own speech to text (the model lives in dataDir/hearing); `want` is the model this machine picked in Settings. */
export function defaultSpeech(dataDir: string, want?: () => string | null, runner?: ModelRunner): Speech {
  return new BuiltInSpeech(dataDir, { want, runner });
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
    /** Tells more than one voice apart (listen/voices.ts); null for never. */
    private readonly voices: { hear(file: string): Promise<Turn[] | null> } | null = null,
  ) {
    if (speech) speech.onChange = () => this.speechChanged();
  }

  /** What was said, with who said it when there's more than one voice. Both at once: the words may be written down elsewhere. */
  private async written(speech: Speech, file: string, talk = true): Promise<Words> {
    const [words, voices] = await Promise.all([speech.transcribe(file, MAX_SECONDS), talk ? (this.voices?.hear(file) ?? null) : null]);
    return voices && words.segments.length ? { ...words, voices } : words;
  }

  /** Where hearing happens changed (the cloud switched on or off): look again at both. */
  earsChanged(): void {
    this.found = null;
    this.speechChanged();
  }

  /** What writes the words down changed (a new choice in Settings, or a better model arrived): look again. */
  speechChanged(): void {
    this.speechFound = null;
    if (this.known) void this.status();
  }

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
        return await this.written(speech, path.resolve(file));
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
              heard.words = await this.written(this.speech, path.resolve(file), !sung(heard));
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

type Take = { voice?: boolean; seconds?: number; ranFor?: number; micEnded?: boolean; rescued?: number; mediaType: string };

/**
 * What Claude should know about how a voice message was recorded, when it didn't go to plan: the
 * microphone stopped by itself, or the file plays for less than the recorder ran (iPhones have cut
 * recordings short). `plays` is how long this machine heard the file play, when it knows. Each
 * such case is also written to the log, so a recording that keeps coming out short can be traced.
 */
export function takeLines(f: Take, plays: number | null): string[] {
  if (!f.voice) return [];
  const length = plays ?? f.seconds ?? null;
  const short = f.ranFor && length !== null && f.ranFor - length > Math.max(1.5, f.ranFor * 0.1);
  if (f.micEnded || short || f.rescued !== undefined) {
    console.warn(
      `[hearing] voice message: ${f.mediaType}, recorder ran ${f.ranFor ?? "?"} s, file plays ${length ?? "?"} s` +
        `${f.micEnded ? ", microphone ended by itself" : ""}${f.rescued !== undefined ? `, browser's recording played ${f.rescued} s so the page's own copy was sent` : ""}`,
    );
  }
  const lines: string[] = [];
  if (f.micEnded) {
    lines.push(
      `The microphone stopped by itself${length !== null ? ` at ${clock(length)}` : ""} (a call, the screen locking, or a headset going away), so the person may have gone on talking after the recording ended. If it stops mid-sentence, say so and ask for the rest.`,
    );
  } else if (short) {
    lines.push(
      `The person recorded for ${clock(f.ranFor!)}, but this file plays for only ${clock(length!)}: the end is missing (a fault in the recording, not their choice). If it stops mid-sentence, say so and ask them to send the rest again.`,
    );
  }
  return lines;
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
 * the words instead, with where the file is so Claude can work with it. Music and singing also
 * come with a picture of the sound, as an image Claude sees. Other files pass through.
 */
export async function hearAttachments<A extends { kind: string; name: string; mediaType: string; data: string } & Omit<Take, "mediaType">>(
  files: A[],
  hearing: Hearing,
  dir: string,
  /** How voice messages are heard on this machine (Settings › Hearing): just the words, or in full. */
  voiceListening: "words" | "full" = "full",
  /** Compares a voice message with the person's usual, and learns from it (usual.ts). */
  usual: { hear(v: VoiceMeasures, by: string): string | null } | null = null,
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
    const { voice: _voice, seconds: _seconds, ranFor: _ranFor, micEnded: _micEnded, rescued: _rescued, ...rest } = f;
    if (f.voice && voiceListening === "words") {
      const words = await hearing.hearWords(saved);
      if (words) {
        const length = f.seconds ? ` (${clock(f.seconds)})` : "";
        const lines = [
          `A voice message${length}, recorded by the person and sent to you in chat. Saved on this machine at ${saved}.`,
          ...takeLines(f, null),
          `What Resonant heard (${words.model} writes down the words): ${WORDS_ONLY}`,
          ...[placeText(null, words.heardOn)].filter((l): l is string => Boolean(l)),
          ...(words.voice ? [voiceText(words.voice, null)] : []),
          // A usual is one person's: a message with two voices in it is neither compared nor learnt from.
          ...[words.voice && !words.voices ? usual?.hear(words.voice, words.model) : null, words.voices ? voicesText(words.voices) : null].filter((l): l is string => Boolean(l)),
          ...[toneText(words)].filter((l): l is string => Boolean(l)),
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
      ...takeLines(f, isHeard(heard) && heard.duration ? heard.duration : null),
    ];
    const picture = isHeard(heard) && heard.picture ? heard.picture : null;
    if (picture) lines.push(PICTURE_NOTE(picture, isHeard(heard) ? heard.pictureLayout : null));
    // What was heard goes last: the words, if any, run to the end.
    const talk = f.voice && isHeard(heard) && !heard.words?.voices ? talkIn(heard) : null;
    lines.push(heardText(heard, talk ? usual?.hear(talk, (heard as Heard).words!.model) : null));
    out.push({ ...(rest as A), kind: "text", mediaType: "text/plain", name: `${f.name} · heard`, data: lines.join("\n") });
    if (picture) {
      out.push({ ...(rest as A), kind: "image", mediaType: "image/png", name: `${f.name} · picture`, data: fs.readFileSync(picture).toString("base64") });
    }
  }
  return out;
}
