import fs from "node:fs";
import path from "node:path";
import { clock } from "./describe.js";
import { SAMPLE_RATE } from "./dsp.js";
import { decodeAudio } from "./engine.js";
import { download, ensurePacked, RELEASES, unpacked } from "./fetch.js";
import { hearingProcess } from "./process.js";

// More than one voice (Settings › Hearing › Tell voices apart): who talks when in a recording, as
// "voice 1" and "voice 2" and never as a name. Two small models on the processor: pyannote's
// segmentation (MIT) finds the turns, and WeSpeaker's CAM++ (trained on VoxCeleb, CC BY 4.0)
// tells whether two turns are the same voice. Nothing about a voice is kept: each recording is
// told apart by itself and forgotten. It runs in the hearing process, on this machine also when
// the words are written down elsewhere. Off unless switched on, and a miss is never an error.

export interface Turn {
  start: number;
  end: number;
  /** 1 for the voice that talks first, then 2... */
  voice: number;
}

export interface VoicesFiles {
  segmentation: string;
  embedding: string;
}

/** What runs the two models: the hearing process, or a stand-in. */
export interface VoicesRunner {
  voices(files: VoicesFiles, wave: Float32Array): Promise<{ start: number; end: number; speaker: number }[]>;
}

const SEGMENTATION = {
  archive: "sherpa-onnx-pyannote-segmentation-3-0",
  sha256: "24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488",
  dir: "voices",
  files: ["model.int8.onnx", "LICENSE"],
};
const EMBEDDING = {
  file: "wespeaker_en_voxceleb_CAM++_LM.onnx",
  sha256: "0be5daa2973ccf935ff75016ac908e78a2b8bba6b0d92a4d51474a6f4e767704",
};
/** Less talk than this, in all, is a cough or a slip of the models rather than another person. */
const MIN_VOICE = 1.5;
/** Only this much is told apart: the work grows with the length. */
const MAX_SECONDS = 5 * 60;

/** The models' turns as voices numbered by who talks first, or null when it's one person. */
export function turnsFrom(raw: { start: number; end: number; speaker: number }[]): Turn[] | null {
  const talk = new Map<number, number>();
  for (const t of raw) talk.set(t.speaker, (talk.get(t.speaker) ?? 0) + t.end - t.start);
  const kept = raw.filter((t) => talk.get(t.speaker)! >= MIN_VOICE).sort((a, b) => a.start - b.start);
  const order = [...new Set(kept.map((t) => t.speaker))];
  if (order.length < 2) return null;
  const r1 = (v: number) => Math.round(v * 10) / 10;
  return kept.map((t) => ({ start: r1(t.start), end: r1(t.end), voice: order.indexOf(t.speaker) + 1 }));
}

/** Whose words these are, for a stretch of them: [1], or [1, 2] when both have a real share. */
export function voicesIn(turns: Turn[], from: number, to: number): number[] {
  const share = new Map<number, number>();
  let all = 0;
  for (const t of turns) {
    const s = Math.min(to, t.end) - Math.max(from, t.start);
    if (s <= 0) continue;
    all += s;
    share.set(t.voice, (share.get(t.voice) ?? 0) + s);
  }
  return [...share]
    .filter(([, s]) => s >= all * 0.2)
    .map(([v]) => v)
    .sort((a, b) => a - b);
}

const listed = (xs: (string | number)[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : String(xs[0]));

/** Before a line of words: "[voice 1] ", "[voices 1 and 2] ", or nothing where no turn was found. */
export function voiceTag(turns: Turn[], from: number, to: number): string {
  const v = voicesIn(turns, from, to);
  return v.length ? `[voice${v.length > 1 ? "s" : ""} ${listed(v)}] ` : "";
}

/** What Claude reads when there's more than one voice. */
export function voicesText(turns: Turn[]): string {
  const talk = new Map<number, number>();
  for (const t of turns) talk.set(t.voice, (talk.get(t.voice) ?? 0) + t.end - t.start);
  const each = [...talk].map(([v, s]) => `voice ${v} for ${clock(s)}${v > 1 ? `, first at ${clock(turns.find((t) => t.voice === v)!.start)}` : ""}`);
  return `More than one person seems to be talking (${talk.size} voices, told apart by how they sound; it can be wrong, and it doesn't know who anyone is): ${each.join("; ")}. The voice measures are of all of them together.`;
}

export class Voices {
  private getting: Promise<VoicesFiles> | null = null;

  constructor(
    private readonly dataDir: string,
    /** Whether it's switched on. */
    private readonly on: () => boolean,
    private readonly opts: { runner?: VoicesRunner; decode?: typeof decodeAudio; baseUrl?: string } = {},
  ) {}

  private get files(): VoicesFiles {
    const dir = path.join(this.dataDir, "hearing");
    return { segmentation: path.join(dir, SEGMENTATION.dir, SEGMENTATION.files[0]!), embedding: path.join(dir, EMBEDDING.file) };
  }

  installed(): boolean {
    return unpacked({ dir: path.join(this.dataDir, "hearing", SEGMENTATION.dir), files: SEGMENTATION.files }) && fs.existsSync(this.files.embedding);
  }

  /** Fetch the models (about 36 MB) if they aren't here yet. */
  prepare(): Promise<VoicesFiles> {
    this.getting ??= (async () => {
      const base = this.opts.baseUrl ?? RELEASES;
      await ensurePacked({
        dir: path.join(this.dataDir, "hearing", SEGMENTATION.dir),
        url: `${base}/speaker-segmentation-models/${SEGMENTATION.archive}.tar.bz2`,
        sha256: SEGMENTATION.sha256,
        inside: SEGMENTATION.archive,
        files: SEGMENTATION.files,
      });
      // "recongition" is how the release is spelled.
      if (!fs.existsSync(this.files.embedding))
        await download(`${base}/speaker-recongition-models/${encodeURIComponent(EMBEDDING.file)}`, this.files.embedding, EMBEDDING.sha256);
      return this.files;
    })();
    const job = this.getting;
    job.catch((e: Error) => {
      console.warn(`[hearing] the models that tell voices apart couldn't be fetched: ${e.message}`);
      setTimeout(() => this.getting === job && (this.getting = null), 60_000).unref?.();
    });
    return job;
  }

  /** Who talks when, or null: one person, switched off, not fetched yet, or it couldn't be told. */
  async hear(file: string): Promise<Turn[] | null> {
    if (!this.on()) return null;
    if (!this.installed()) {
      // Fetching takes a while: this recording goes without, and the next ones have it.
      void this.prepare().catch(() => undefined);
      return null;
    }
    try {
      const wave = await (this.opts.decode ?? decodeAudio)(file, MAX_SECONDS);
      if (wave.length < 2 * MIN_VOICE * SAMPLE_RATE) return null;
      return turnsFrom(await (this.opts.runner ?? hearingProcess).voices(this.files, wave));
    } catch (e) {
      console.warn(`[hearing] voices couldn't be told apart: ${(e as Error).message}`);
      return null;
    }
  }
}
