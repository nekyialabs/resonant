import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { SAMPLE_RATE } from "./dsp.js";
import { LABELS } from "./labels.js";
import type { HeardOn, RecognizerFiles, Runner, Tone, Written } from "./models.js";
import { TAG_HOP_SECONDS, TAG_WINDOW_SECONDS } from "./models.js";

// A voice server: Resonant Voice (the voice/ folder of the repository) on a machine with a
// graphics card, reached with a key over the tailnet. When one is connected and on, each
// recording goes to it once (/v1/audio/listen: words, sounds and how the voice sounded), and
// the answer fills the same seam the hearing process fills (Runner, models.ts). When it is off,
// paused, slow, out of room or gone, this machine hears the recording itself, as it always has:
// nothing waits on the voice server, and nothing breaks without it.
//
// The connection lives in data/voice-server.json: the server's address, the key it gave this
// machine (rvk_...), and whether to use it. It's made by pasting a connect link from the voice
// server's page (Settings › Hearing › Voice server), never by typing a key.
//
// Keys rotate by themselves: when a health check says "rotate" (the key is old, or someone pressed
// Rotate key on the voice server's page), this machine asks for a new key (/v1/rotate), keeps it,
// and uses it at once. The voice server keeps the old key working until the new one is first used.

/** A quick check before each recording; a server that doesn't answer in this long is off. */
const HEALTH_MS = 1500;
/**
 * The same check when it hasn't answered lately (just connected, or off last time). A first call
 * over a tailnet can be slow: finding a direct route, a relay, a fresh TLS handshake. Waiting a
 * little longer then costs one note a few seconds at most, once per HEALTH_CACHE_MS.
 */
const HEALTH_COLD_MS = 4000;
/** How long a check is believed, so notes in a row don't each ask. */
const HEALTH_CACHE_MS = 30_000;
/** A note looks again at an "off" older than this, rather than giving up on the voice server. */
const RECHECK_OFF_MS = 2000;
/** The voice server gets this long, plus half the recording's length, to hear it. */
const LISTEN_BASE_MS = 10_000;
/** One upload's answer is kept this long after it comes, for the other calls on the same recording. */
const HEARD_CACHE_MS = 2 * 60 * 1000;
const HEARD_CACHE_MAX = 8;

export interface VoiceServerLink {
  /** Where it is: "https://studio-pc.your-tailnet.ts.net:8443". */
  url: string;
  key: string;
  /** What it calls itself ("studio-pc"). */
  server: string;
  /** The name it knows this machine by ("VPS"). */
  keyName: string;
  /** Hear on it when it's on. On unless switched off. */
  on: boolean;
  connectedAt: string;
  lastUsed: string | null;
}

/** What a check found. */
export type VoiceServerState =
  | { state: "on"; jobs: string[]; card: string | null; version: string | null }
  | { state: "paused" }
  | { state: "off"; why: string }
  | { state: "refused"; why: string };

/** What a voice server's /v1/audio/listen gives back, as far as Resonant reads it. */
export interface Listened {
  duration: number;
  heard_on?: string;
  words?: {
    text: string;
    language: string | null;
    segments: { start: number; end: number; text: string }[];
    spans: { start: number; end: number }[];
    model: string;
  } | null;
  sounds?: { model: string; window: number; hop: number; rows: { at: number; scores: { label: string; score: number }[] }[] } | null;
  tone?: { model: string; description: string } | null;
  errors?: Record<string, string>;
}

/** One recording as the voice server heard it, or why this machine hears it instead. */
export type Heard = { ok: true; on: string; listened: Listened } | { ok: false; why: string; toneMissing: string };

/** A connect link: https://host:8443/connect/<code>. The page's own address, then the code. */
export function parseConnectLink(link: string): { origin: string; code: string } {
  let u: URL;
  try {
    u = new URL(link.trim());
  } catch {
    throw new Error("That isn't a link. Copy it from the voice server's page (Connect a machine) and paste it whole.");
  }
  const m = u.pathname.match(/^(.*)\/connect\/([A-Za-z0-9_-]{6,200})\/?$/);
  if (!m) throw new Error("That isn't a voice server connect link. It ends in /connect/ and a code.");
  if (u.protocol !== "https:" && !(u.protocol === "http:" && privateHost(u.hostname)))
    throw new Error("A voice server link needs https (http only on this machine or your tailnet).");
  return { origin: `${u.origin}${m[1]}`, code: m[2]! };
}

/** This machine, or an address only the tailnet reaches (where WireGuard already encrypts). */
function privateHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "localhost" || h === "::1" || /^127\./.test(h) || h.endsWith(".ts.net")) return true;
  const m = h.match(/^100\.(\d+)\./);
  return Boolean(m && Number(m[1]) >= 64 && Number(m[1]) <= 127);
}

/** 16 kHz mono samples as a 16-bit WAV file. */
export function toWav(wave: Float32Array): Buffer {
  const b = Buffer.alloc(44 + wave.length * 2);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + wave.length * 2, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(SAMPLE_RATE, 24);
  b.writeUInt32LE(SAMPLE_RATE * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(wave.length * 2, 40);
  for (let i = 0; i < wave.length; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, wave[i]!)) * 32767), 44 + i * 2);
  return b;
}

/** "words, sounds and tone". */
export const listOf = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}` : (xs[0] ?? ""));

const fingerprint = (wave: Float32Array) =>
  crypto
    .createHash("sha1")
    .update(new Uint8Array(wave.buffer, wave.byteOffset, wave.byteLength))
    .digest("hex");

/** The message in a voice server's error ({error: {message}}), or the status. */
async function errorOf(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: { message?: string } | string } | null;
  const msg = typeof body?.error === "string" ? body.error : body?.error?.message;
  return (msg || `HTTP ${res.status}`).slice(0, 300);
}

/** Why it can't be reached, in plain words. */
function unreachable(e: unknown): string {
  const err = e as Error & { cause?: unknown };
  if (err?.name === "TimeoutError" || err?.name === "AbortError") return "it didn't answer in time";
  const cause = err?.cause as { code?: string; errors?: { code?: string }[] } | undefined;
  const code = cause?.code ?? cause?.errors?.[0]?.code;
  if (code === "ECONNREFUSED") return "nothing is listening at its address";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "its address can't be found";
  const said = (cause as { message?: string } | undefined)?.message;
  return (said ? `${err?.message}: ${said}` : err?.message || "it couldn't be reached").slice(0, 200);
}

/** This machine's connection to a voice server, and asking it to hear. */
/** Speaking runs at a little over half real time on a mid-range card: a few seconds to start, then ~15 characters a second. */
const SPEAK_BASE_MS = 20_000;
const SPEAK_MS_PER_CHAR = 250;

export class VoiceServer {
  private link: VoiceServerLink | null;
  private checked: { at: number; state: Promise<VoiceServerState> } | null = null;
  private readonly heard = new Map<string, { at: number; job: Promise<Heard> }>();
  private rotating: Promise<void> | null = null;
  /** The last state found, for the page. */
  last: (VoiceServerState & { at: string }) | null = null;
  /** How long the voice server gets to hear a recording this long (tests set it shorter). */
  timeLimit = (seconds: number) => LISTEN_BASE_MS + seconds * 500;
  /** How long the health check waits: short once it has answered, longer from cold (tests set it shorter). */
  healthLimit = (warm: boolean) => (warm ? HEALTH_MS : HEALTH_COLD_MS);

  constructor(private readonly file: string) {
    this.link = this.read();
  }

  private read(): VoiceServerLink | null {
    try {
      const v = JSON.parse(fs.readFileSync(this.file, "utf8")) as Partial<VoiceServerLink>;
      if (typeof v.url !== "string" || typeof v.key !== "string") return null;
      return {
        url: v.url,
        key: v.key,
        server: String(v.server ?? "the voice server"),
        keyName: String(v.keyName ?? ""),
        on: v.on !== false,
        connectedAt: String(v.connectedAt ?? new Date().toISOString()),
        lastUsed: typeof v.lastUsed === "string" ? v.lastUsed : null,
      };
    } catch {
      return null;
    }
  }

  private write(): void {
    if (!this.link) {
      fs.rmSync(this.file, { force: true });
      return;
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.link, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  /** The connection, without its key. */
  get connection(): Omit<VoiceServerLink, "key"> | null {
    if (!this.link) return null;
    const { key: _key, ...rest } = this.link;
    return rest;
  }

  /** Connected and switched on: recordings go to it first. */
  get wanted(): boolean {
    return Boolean(this.link?.on);
  }

  private forget() {
    this.checked = null;
    this.heard.clear();
    this.last = null;
  }

  /** Trade a connect link for a key, and keep it. `name` is what the voice server will call this machine. */
  async connect(linkText: string, name: string): Promise<VoiceServerState> {
    const { origin, code } = parseConnectLink(linkText);
    let res: Response;
    try {
      res = await fetch(`${origin}/v1/connect`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, name }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (e) {
      throw new Error(`The voice server couldn't be reached: ${unreachable(e)}. Is the PC on, and on your tailnet?`, { cause: e });
    }
    if (!res.ok) throw new Error(`The voice server said no: ${await errorOf(res)}`);
    const body = (await res.json().catch(() => ({}))) as { key?: unknown; name?: unknown; server?: unknown };
    if (typeof body.key !== "string" || !body.key) throw new Error("The voice server gave an answer Resonant doesn't understand.");
    this.link = {
      url: origin,
      key: body.key,
      server: typeof body.server === "string" && body.server ? body.server : new URL(origin).hostname.split(".")[0]!,
      keyName: typeof body.name === "string" ? body.name : name,
      on: true,
      connectedAt: new Date().toISOString(),
      lastUsed: null,
    };
    this.forget();
    this.write();
    return this.check(true);
  }

  /** Stop using it: forget the key here, and ask the voice server to drop it too (best effort). */
  async disconnect(): Promise<void> {
    const link = this.link;
    this.link = null;
    this.forget();
    this.write();
    if (!link) return;
    await fetch(`${link.url}/v1/disconnect`, { method: "POST", headers: { Authorization: `Bearer ${link.key}` }, signal: AbortSignal.timeout(3000) }).catch(
      () => undefined,
    );
  }

  /** Hear on it when it's on, or not (the key is kept). */
  setOn(on: boolean): void {
    if (!this.link) throw new Error("No voice server is connected.");
    this.link.on = on;
    this.heard.clear();
    this.write();
  }

  /** Is it there? Asked at most every 30 seconds unless `fresh`; answered within 1.5 seconds (4 from cold). */
  check(fresh = false): Promise<VoiceServerState> {
    const link = this.link;
    if (!link) return Promise.resolve({ state: "off", why: "no voice server is connected" });
    if (!fresh && this.checked && Date.now() - this.checked.at < HEALTH_CACHE_MS) return this.checked.state;
    const warm = this.last?.state === "on" || this.last?.state === "paused";
    const state = (async (): Promise<VoiceServerState> => {
      try {
        const res = await fetch(`${link.url}/v1/health`, {
          headers: { Authorization: `Bearer ${link.key}` },
          signal: AbortSignal.timeout(Math.ceil(this.healthLimit(warm))),
        });
        if (res.status === 401 || res.status === 403) return { state: "refused", why: await errorOf(res) };
        if (!res.ok) return { state: "off", why: await errorOf(res) };
        const h = (await res.json()) as {
          paused?: boolean;
          name?: string;
          jobs?: string[];
          card?: { name?: string } | null;
          version?: string;
          rotate?: boolean;
        };
        if (h.rotate === true && this.link === link) void this.rotateKey(link);
        if (h.paused) return { state: "paused" };
        if (typeof h.name === "string" && h.name && this.link === link && link.server !== h.name) {
          link.server = h.name;
          this.write();
        }
        return {
          state: "on",
          jobs: Array.isArray(h.jobs) ? h.jobs.map(String) : [],
          card: h.card ? String(h.card.name ?? "a graphics card") : null,
          version: typeof h.version === "string" ? h.version : null,
        };
      } catch (e) {
        return { state: "off", why: unreachable(e) };
      }
    })();
    this.checked = { at: Date.now(), state };
    void state.then((s) => this.checked?.state === state && (this.last = { ...s, at: new Date().toISOString() }));
    return state;
  }

  /**
   * Take a new key from the voice server (it asked, in a health check). One at a time; a failure
   * changes nothing here, and the next check asks again. The old key works on the voice server
   * until the new one is first used, so a new key lost on the way locks nobody out.
   */
  rotateKey(link: VoiceServerLink): Promise<void> {
    if (this.rotating) return this.rotating;
    this.rotating = (async () => {
      try {
        const res = await fetch(`${link.url}/v1/rotate`, {
          method: "POST",
          headers: { Authorization: `Bearer ${link.key}` },
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) return;
        const body = (await res.json().catch(() => ({}))) as { key?: unknown };
        if (typeof body.key !== "string" || !body.key.startsWith("rvk_") || this.link !== link) return;
        link.key = body.key;
        this.write();
        // Use it once now, so the voice server retires the old key.
        await fetch(`${link.url}/v1/health`, { headers: { Authorization: `Bearer ${link.key}` }, signal: AbortSignal.timeout(5000) }).catch(() => undefined);
      } catch {
        // Not now; the next check asks again.
      } finally {
        this.rotating = null;
      }
    })();
    return this.rotating;
  }

  /**
   * The Test button: a fresh check, then a second of a quiet tone heard for its words and sounds,
   * timed. Says in plain words how it went.
   */
  async test(): Promise<{ ok: boolean; message: string; ms?: number }> {
    const link = this.link;
    if (!link) return { ok: false, message: "No voice server is connected." };
    const s = await this.check(true);
    const name = link.server;
    if (s.state === "paused") return { ok: false, message: `${name} is paused. Voice notes are heard here until it resumes.` };
    if (s.state === "refused") return { ok: false, message: `${name} doesn't know this machine's key any more (${s.why}). Connect again with a new link.` };
    if (s.state === "off") return { ok: false, message: `${name} didn't answer: ${s.why}. Voice notes are heard here until it does.` };
    const wave = new Float32Array(SAMPLE_RATE);
    for (let i = 0; i < wave.length; i++) wave[i] = 0.1 * Math.sin((2 * Math.PI * 440 * i) / SAMPLE_RATE);
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(toWav(wave))], { type: "audio/wav" }), "test.wav");
    form.append("parts", "words,sounds");
    const started = Date.now();
    try {
      const res = await fetch(`${link.url}/v1/audio/listen`, {
        method: "POST",
        headers: { Authorization: `Bearer ${link.key}` },
        body: form,
        signal: AbortSignal.timeout(LISTEN_BASE_MS),
      });
      if (!res.ok) return { ok: false, message: `${name} answered, but couldn't hear the test sound: ${await errorOf(res)}` };
      await res.json();
    } catch (e) {
      return { ok: false, message: `${name} answered, but not with the test sound: ${unreachable(e)}.` };
    }
    const ms = Date.now() - started;
    const jobs = s.jobs.length ? ` It offers ${listOf(s.jobs)}.` : "";
    return { ok: true, ms, message: `Heard a test sound on ${this.place(s)} in ${(ms / 1000).toFixed(1)} s.${jobs}` };
  }

  /**
   * Say some words in a voice on the voice server (its "voice" job). Resolves to the audio, or
   * throws with a plain reason: not connected, paused, no voice set up there.
   */
  async speak(input: string, voice = "default", format: "mp3" | "wav" = "mp3"): Promise<Buffer> {
    const link = this.link;
    if (!link) throw new Error("No voice server is connected.");
    // Not held back by "Hear on the voice server": speaking has its own choice (Settings › Hearing › Speaking).
    let res: Response;
    try {
      res = await fetch(`${link.url}/v1/audio/speech`, {
        method: "POST",
        headers: { Authorization: `Bearer ${link.key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ input, voice, response_format: format }),
        signal: AbortSignal.timeout(SPEAK_BASE_MS + input.length * SPEAK_MS_PER_CHAR),
      });
    } catch (e) {
      throw new Error(`${link.server} didn't answer: ${unreachable(e)}.`, { cause: e });
    }
    if (!res.ok) throw new Error(`${link.server} couldn't speak it: ${await errorOf(res)}`);
    return Buffer.from(await res.arrayBuffer());
  }

  /** Where it hears, for the agent: "studio-pc's graphics card". */
  private place(s: VoiceServerState): string {
    const name = this.link?.server ?? "the voice server";
    return s.state === "on" && s.card ? `${name}'s graphics card` : `${name}'s voice server`;
  }

  /**
   * Hear one recording on the voice server: words, sounds and tone in one upload. Calls for the
   * same samples (the sounds, then the words) share it. Never throws: a miss says why.
   */
  hear(wave: Float32Array): Promise<Heard> {
    const id = fingerprint(wave);
    const now = Date.now();
    for (const [k, v] of this.heard) if (now - v.at > HEARD_CACHE_MS) this.heard.delete(k);
    const kept = this.heard.get(id);
    if (kept) return kept.job;
    const job = this.ask(wave);
    const entry = { at: now, job };
    this.heard.set(id, entry);
    // Kept from when the answer came, not when it was asked: a long note can take a while, and
    // the words call that follows the sounds call must still find it rather than upload again.
    void job.then(() => (entry.at = Date.now()));
    while (this.heard.size > HEARD_CACHE_MAX) this.heard.delete(this.heard.keys().next().value!);
    return job;
  }

  private async ask(wave: Float32Array): Promise<Heard> {
    const link = this.link;
    if (!link?.on) return { ok: false, why: "no voice server is on", toneMissing: "the voice server is off" };
    let s = await this.check();
    // An "off" from a while ago isn't trusted with a note: look again (a cold first try over a
    // tailnet can miss while a route is found). Only a check made just now is taken as it is.
    if (s.state === "off" && this.checked && Date.now() - this.checked.at > RECHECK_OFF_MS) s = await this.check(true);
    if (s.state === "paused") return { ok: false, why: "the voice server is paused", toneMissing: "the voice server is paused" };
    if (s.state === "refused") return { ok: false, why: "the voice server doesn't know this machine's key any more", toneMissing: "the voice server is off" };
    if (s.state === "off") return { ok: false, why: `the voice server didn't answer (${s.why})`, toneMissing: "the voice server is off" };
    const seconds = wave.length / SAMPLE_RATE;
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(toWav(wave))], { type: "audio/wav" }), "note.wav");
    form.append("parts", "words,sounds,tone");
    const lang = process.env.RESONANT_SPEECH_LANGUAGE?.trim().toLowerCase();
    if (lang) form.append("language", lang);
    const send = () =>
      fetch(`${link.url}/v1/audio/listen`, {
        method: "POST",
        headers: { Authorization: `Bearer ${link.key}` },
        body: form,
        signal: AbortSignal.timeout(Math.ceil(this.timeLimit(seconds))), // a timer takes whole milliseconds
      });
    try {
      // A dropped connection (not a slow answer) gets one more try before this machine hears it.
      const res = await send().catch((e: Error) => (e?.name === "TimeoutError" ? Promise.reject(e) : send()));
      if (res.status === 401 || res.status === 403) {
        const why = await errorOf(res);
        const refused: VoiceServerState = { state: "refused", why };
        this.checked = { at: Date.now(), state: Promise.resolve(refused) };
        this.last = { ...refused, at: new Date().toISOString() };
        return { ok: false, why: "the voice server doesn't know this machine's key any more", toneMissing: "the voice server is off" };
      }
      if (!res.ok) {
        const why = await errorOf(res);
        const paused = /paus/i.test(why);
        // Paused since the check: believe it for the next notes too.
        this.checked = paused ? { at: Date.now(), state: Promise.resolve({ state: "paused" }) } : null;
        return {
          ok: false,
          why: paused ? "the voice server is paused" : `the voice server couldn't (${why})`,
          toneMissing: paused ? "the voice server is paused" : `the voice server couldn't (${why})`,
        };
      }
      const listened = (await res.json()) as Listened;
      if (this.link === link) {
        link.lastUsed = new Date().toISOString();
        this.write();
      }
      return { ok: true, on: this.place(s), listened };
    } catch (e) {
      const slow = (e as Error)?.name === "TimeoutError";
      if (!slow) {
        // Gone since the check: believe that for the next notes too, as a check would.
        const off: VoiceServerState = { state: "off", why: unreachable(e) };
        this.checked = { at: Date.now(), state: Promise.resolve(off) };
        this.last = { ...off, at: new Date().toISOString() };
      }
      return {
        ok: false,
        why: slow ? "the voice server took too long" : `the voice server didn't answer (${unreachable(e)})`,
        toneMissing: slow ? "the voice server took too long" : "the voice server is off",
      };
    }
  }
}

const LABEL_INDEX = new Map(LABELS.map((l, i) => [l.name, i]));

/** A voice server's sound rows as rows of Resonant's 521 labels (by name; names it doesn't know are left out). */
export function soundRows(rows: NonNullable<Listened["sounds"]>["rows"]): Float32Array[] {
  return rows.map((r) => {
    const row = new Float32Array(LABELS.length);
    for (const s of r.scores ?? []) {
      const i = LABEL_INDEX.get(s.label);
      if (i !== undefined) row[i] = Math.max(0, Math.min(1, Number(s.score) || 0));
    }
    return row;
  });
}

/** What the voice server said of the tone, or why there's none. */
function toneOf(l: Listened): { tone: Tone | null; toneMissing: string | null } {
  const t = l.tone;
  if (t && typeof t.description === "string" && t.description.trim())
    return { tone: { text: t.description.trim().slice(0, 1200), model: String(t.model ?? "a tone model") }, toneMissing: null };
  const why = l.errors?.tone;
  return { tone: null, toneMissing: why ? `the voice server couldn't (${why.slice(0, 200)})` : "the voice server has no tone model" };
}

// Which sounds came from where, for the page and the agent: engine.ts asks with the rows it got.
const soundsHeardOn = new WeakMap<Float32Array[], { heardOn: HeardOn; model?: string }>();
/** Where the sound rows a runner gave were heard, when a voice server is connected. */
export const whereHeard = (rows: Float32Array[]) => soundsHeardOn.get(rows) ?? null;

/** The hearing process with a voice server in front: the voice server when it's on, this machine otherwise. */
export class VoiceServerRunner implements Runner {
  constructor(
    private readonly local: Runner,
    private readonly server: VoiceServer,
  ) {}

  rest(): void {
    this.local.rest();
  }

  async transcribe(files: RecognizerFiles, wave: Float32Array): Promise<Written> {
    if (!this.server.wanted) return this.local.transcribe(files, wave);
    const h = await this.server.hear(wave);
    const w = h.ok ? h.listened.words : null;
    if (h.ok && w && Array.isArray(w.segments)) {
      return {
        segments: w.segments
          .map((s) => ({
            at: Math.round((Number(s.start) || 0) * 10) / 10,
            end: Math.round((Number(s.end) || 0) * 10) / 10,
            text: String(s.text ?? "").trim(),
          }))
          .filter((s) => s.text),
        language: typeof w.language === "string" ? w.language : null,
        spans: (Array.isArray(w.spans) ? w.spans : []).map((s) => ({ start: Number(s.start) || 0, end: Number(s.end) || 0 })),
        model: String(w.model || "the voice server's model"),
        heardOn: { server: h.on },
        ...toneOf(h.listened),
      };
    }
    const why = h.ok ? `the voice server couldn't write it down (${(h.listened.errors?.words ?? "no words model").slice(0, 200)})` : h.why;
    const written = await this.local.transcribe(files, wave);
    return { ...written, heardOn: { server: null, why }, ...(h.ok ? toneOf(h.listened) : { tone: null, toneMissing: h.toneMissing }) };
  }

  async tag(dir: string, wave: Float32Array): Promise<Float32Array[]> {
    if (!this.server.wanted) return this.local.tag(dir, wave);
    const h = await this.server.hear(wave);
    const s = h.ok ? h.listened.sounds : null;
    if (h.ok && s && Array.isArray(s.rows) && s.window === TAG_WINDOW_SECONDS && s.hop === TAG_HOP_SECONDS) {
      const rows = soundRows(s.rows);
      soundsHeardOn.set(rows, { heardOn: { server: h.on }, model: s.model ? String(s.model) : undefined });
      return rows;
    }
    const why = h.ok ? `the voice server couldn't name the sounds (${(h.listened.errors?.sounds ?? "no sounds model").slice(0, 200)})` : h.why;
    const rows = await this.local.tag(dir, wave);
    soundsHeardOn.set(rows, { heardOn: { server: null, why } });
    return rows;
  }
}
