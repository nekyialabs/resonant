import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { SAMPLE_RATE } from "./dsp.js";
import type { GivenScores, ListenOptions } from "./core.js";
import type { HeardOn } from "./models.js";
import { whereHeard } from "./remote.js";
import { CedTagger, SOUND_MODEL, TAG_HOP_SECONDS, TAG_WINDOW_SECONDS } from "./tagger.js";

// Resonant's own ears: the CED sound model through sherpa-onnx (tagger.ts), or YAMNet in a worker
// thread where that can't be had; ffmpeg to open the audio. YAMNet's weights (yamnet.h5, about
// 15 MB, Apache 2.0) come from Google's AudioSet bucket the first time, are checked against
// their SHA-256, and are kept in Resonant's data folder, so updates keep them. ffmpeg is the one on
// PATH, or FFMPEG, or the copy npm install brings (ffmpeg-static).

export const MODEL_URL = "https://storage.googleapis.com/audioset/yamnet.h5";
const MODEL_SHA256 = "13c3308955bbfaef262f175ac9c40e47b134573a93984f009220dd7cc12a1744";
const DECODE_TIMEOUT_MS = 2 * 60 * 1000;
const LISTEN_TIMEOUT_MS = 10 * 60 * 1000;
/** The worker (and the model in memory) goes away after this long with nothing to hear. */
const IDLE_MS = 3 * 60 * 1000;

export interface Listened {
  raw: unknown;
  picture: Buffer | null;
}

const sha256 = (file: string) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

function canRun(cmd: string): Promise<boolean> {
  return new Promise((resolve) => execFile(cmd, ["-version"], { timeout: 15_000, windowsHide: true }, (err) => resolve(!err)));
}

/** The copy of ffmpeg that npm install brought, if it did. */
function bundledFfmpeg(): string | null {
  try {
    const p = createRequire(import.meta.url)("ffmpeg-static") as string | null;
    return p && fs.existsSync(p) ? p : null;
  } catch {
    return null;
  }
}

let ffmpegFound: Promise<string | null> | null = null;

/** ffmpeg to open audio with: FFMPEG, the one on PATH, or the bundled copy. A miss is tried again after a minute. */
export function findFfmpeg(): Promise<string | null> {
  ffmpegFound ??= (async () => {
    const options = [process.env.FFMPEG?.trim(), "ffmpeg", bundledFfmpeg()].filter((c): c is string => Boolean(c));
    for (const c of options) if (await canRun(c)) return c;
    setTimeout(() => (ffmpegFound = null), 60_000).unref?.();
    return null;
  })();
  return ffmpegFound;
}

/** Any audio (or a video's sound) as 16 kHz mono samples, the first maxSeconds of it. */
export async function decodeAudio(file: string, maxSeconds: number): Promise<Float32Array> {
  const ffmpeg = await findFfmpeg();
  if (!ffmpeg) throw new Error("ffmpeg isn't on this machine.");
  return new Promise((resolve, reject) => {
    const args = ["-v", "error", "-nostdin", "-i", file, "-vn", "-ac", "1", "-ar", String(SAMPLE_RATE), "-t", String(maxSeconds), "-f", "s16le", "-"];
    const p = spawn(ffmpeg, args, { windowsHide: true });
    const out: Buffer[] = [];
    let err = "";
    const timer = setTimeout(() => p.kill(), DECODE_TIMEOUT_MS);
    p.stdout.on("data", (b: Buffer) => out.push(b));
    p.stderr.on("data", (b: Buffer) => (err = (err + b.toString()).slice(-2000)));
    p.on("error", (e) => (clearTimeout(timer), reject(e)));
    p.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        const why = err.trim().split("\n").slice(-2).join(" ").replace(/^.*?: /, "");
        return reject(new Error(`ffmpeg couldn't read the file${why ? `: ${why}` : ""}`));
      }
      const raw = Buffer.concat(out);
      const samples = new Float32Array(raw.length >> 1);
      for (let i = 0; i < samples.length; i++) samples[i] = raw.readInt16LE(i * 2) / 32768;
      resolve(samples);
    });
  });
}

export class BuiltInEars {
  private model: Promise<string> | null = null;
  private worker: Worker | null = null;
  private workerModel: string | null = null;
  private idle: NodeJS.Timeout | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (l: Listened) => void; reject: (e: Error) => void }>();
  readonly tagger: CedTagger;

  constructor(
    private readonly dataDir: string,
    tagger?: CedTagger,
  ) {
    this.tagger = tagger ?? new CedTagger(dataDir);
  }

  /** Where YAMNet lives: RESONANT_SOUND_MODEL when it names a .h5, else data/hearing/yamnet.h5. */
  modelPath(): string {
    const env = process.env.RESONANT_SOUND_MODEL?.trim();
    return env && /\.h5$/i.test(env) ? env : path.join(this.dataDir, "hearing", "yamnet.h5");
  }

  /** Whether CED listens: wanted on this machine, and its model is here (or downloads). */
  private async useCed(): Promise<boolean> {
    if (!this.tagger.wanted()) return false;
    if (!this.tagger.installed() && fs.existsSync(this.modelPath())) {
      // YAMNet is already here: keep listening with it while CED downloads, for next time.
      void this.tagger.ensureModel().catch(() => undefined);
      return false;
    }
    try {
      await this.tagger.ensureModel();
      return true;
    } catch {
      return false;
    }
  }

  private findFfmpeg(): Promise<string | null> {
    return findFfmpeg();
  }

  /** The model's path, downloading it the first time. */
  ensureModel(): Promise<string> {
    this.model ??= (async () => {
      const target = this.modelPath();
      if (fs.existsSync(target)) return target;
      if (/\.h5$/i.test(process.env.RESONANT_SOUND_MODEL?.trim() ?? "")) throw new Error(`RESONANT_SOUND_MODEL points at ${target}, which isn't there.`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const part = `${target}.part`;
      try {
        const res = await fetch(MODEL_URL, { signal: AbortSignal.timeout(5 * 60 * 1000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        fs.writeFileSync(part, Buffer.from(await res.arrayBuffer()));
        if (sha256(part) !== MODEL_SHA256) throw new Error("the download didn't match its checksum");
        fs.renameSync(part, target);
        return target;
      } catch (e) {
        fs.rmSync(part, { force: true });
        throw new Error(`Resonant couldn't download its sound model (${(e as Error).message}). Save ${MODEL_URL} as ${target}, or try again later.`);
      }
    })();
    this.model.catch(() => setTimeout(() => (this.model = null), 60_000).unref?.());
    return this.model;
  }

  /** What hearing runs on, or why it can't. */
  async locate(): Promise<{ command: string } | { reason: string }> {
    const ffmpeg = await this.findFfmpeg();
    if (!ffmpeg) return { reason: "Resonant needs ffmpeg to open audio files, and it isn't on this machine. Run npm install again, or install ffmpeg." };
    const where = `ffmpeg: ${ffmpeg === "ffmpeg" ? "on PATH" : ffmpeg}`;
    if (await this.useCed()) return { command: `built in (${SOUND_MODEL.label} sound model; ${where})` };
    try {
      await this.ensureModel();
    } catch (e) {
      return { reason: (e as Error).message };
    }
    return { command: `built in (YAMNet sound model; ${where})` };
  }

  /** Any audio (or a video's sound) as 16 kHz mono samples, the first maxSeconds of it. */
  decode(file: string, maxSeconds: number): Promise<Float32Array> {
    return decodeAudio(file, maxSeconds);
  }

  private thread(model: string | null): Worker {
    // A thread started for CED alone has no YAMNet to load; start one that has.
    if (this.worker && model && this.workerModel !== model && !this.pending.size) this.stop();
    if (this.worker) return this.worker;
    this.workerModel = model;
    const ts = import.meta.url.endsWith(".ts");
    const w = new Worker(new URL(ts ? "./worker.ts" : "./worker.js", import.meta.url), { workerData: { model } });
    w.on("message", (m: { id: number; result?: unknown; picture?: Uint8Array | null; error?: string }) => {
      const job = this.pending.get(m.id);
      if (!job) return;
      this.pending.delete(m.id);
      if (m.error) job.reject(new Error(m.error));
      else job.resolve({ raw: m.result, picture: m.picture ? Buffer.from(m.picture) : null });
      this.rest();
    });
    const fail = (e: Error) => {
      if (this.worker !== w) return;
      this.worker = null;
      for (const job of this.pending.values()) job.reject(e);
      this.pending.clear();
    };
    w.on("error", fail);
    w.on("exit", () => fail(new Error("the listening thread stopped")));
    w.unref();
    this.worker = w;
    return w;
  }

  /** Close the worker after a while with nothing to do, to give the memory back. */
  private rest() {
    if (this.idle) clearTimeout(this.idle);
    if (this.pending.size) return;
    this.worker?.unref();
    this.idle = setTimeout(() => this.stop(), IDLE_MS);
    this.idle.unref?.();
  }

  stop(): void {
    this.tagger.rest();
    const w = this.worker;
    this.worker = null;
    if (w) void w.terminate();
  }

  /** Listen to a file: what hear-music's listen would say, and a picture for music. */
  async listen(file: string, maxSeconds: number, opts: ListenOptions = {}): Promise<Listened> {
    const ced = await this.useCed();
    const model = ced ? null : await this.ensureModel();
    const wave = await this.decode(file, maxSeconds);
    let given: GivenScores | undefined;
    let heardOn: HeardOn | null = null;
    if (ced) {
      const scores = await this.tagger.scores(wave);
      // A voice server may have named them (remote.ts), with a model of its own.
      const where = whereHeard(scores);
      heardOn = where?.heardOn ?? null;
      given = { scores, window: TAG_WINDOW_SECONDS, hop: TAG_HOP_SECONDS, model: `${where?.model ?? SOUND_MODEL.label} (AudioSet, 521 sounds)` };
    }
    const w = this.thread(model);
    if (this.idle) clearTimeout(this.idle);
    // Held open while it listens; let go when idle (rest).
    w.ref();
    const id = this.nextId++;
    return new Promise<Listened>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("listening took too long"));
        this.stop();
      }, LISTEN_TIMEOUT_MS);
      timer.unref?.();
      this.pending.set(id, {
        resolve: (l) => (clearTimeout(timer), resolve(heardOn && l.raw && typeof l.raw === "object" ? { ...l, raw: { ...l.raw, heard_on: heardOn } } : l)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      });
      w.postMessage({ id, wave, opts, given }, [wave.buffer as ArrayBuffer]);
    });
  }
}
