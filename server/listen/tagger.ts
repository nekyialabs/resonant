import fs from "node:fs";
import path from "node:path";
import { SAMPLE_RATE } from "./dsp.js";
import { ensurePacked, loadSherpa, RELEASES, unpacked } from "./fetch.js";
import { LABELS } from "./labels.js";

// Resonant's sound model: CED (Dinkel et al. 2024, Apache 2.0), a small transformer trained on
// AudioSet, run with sherpa-onnx. It knows the same sounds as YAMNet (521 of its 527 are
// YAMNet's, matched by name; the other six are dropped) and names them far more reliably
// (AudioSet mAP about 0.50, against YAMNet's 0.31). It hears two seconds at a time, a second
// apart, so each sound gets a time to the second. When sherpa-onnx or the model can't be had,
// Resonant's YAMNet (yamnet.ts) listens instead.

export const SOUND_MODEL = {
  label: "CED small",
  archive: "sherpa-onnx-ced-small-audio-tagging-2024-04-19",
  sha256: "a3c9ef3e7f8dcf2720b148bb3c32a882a896a4abb00450a6c091772c54d11ef5",
  mb: 101,
  dir: "ced-small",
  files: ["model.int8.onnx", "class_labels_indices.csv"],
};
export const TAG_WINDOW_SECONDS = 2;
export const TAG_HOP_SECONDS = 1;
/** The loudness the model hears a recording at (its loud parts), whatever the microphone gave. */
const TARGET_DB = -20;
const MAX_GAIN_DB = 30;

/**
 * The wave made as loud as the clips the model learnt from. A phone's microphone without the
 * browser's automatic gain records far quieter (a phone's voice note can come in at about
 * -42 dBFS), and quiet sounds score lower: a giggle under the talk goes unnamed. The loud parts (95th percentile of 50 ms stretches) go to TARGET_DB, with
 * no peak pushed past full scale.
 */
export function evenOut(wave: Float32Array): Float32Array {
  const frame = SAMPLE_RATE / 20;
  const levels: number[] = [];
  let peak = 0;
  for (let i = 0; i + frame <= wave.length; i += frame) {
    let sum = 0;
    for (let j = i; j < i + frame; j++) {
      sum += wave[j]! * wave[j]!;
      peak = Math.max(peak, Math.abs(wave[j]!));
    }
    levels.push(sum / frame);
  }
  if (!levels.length || peak === 0) return wave;
  levels.sort((a, b) => a - b);
  const loud = 10 * Math.log10(Math.max(levels[Math.floor(levels.length * 0.95)]!, 1e-10));
  const gain = Math.min(10 ** (Math.min(MAX_GAIN_DB, TARGET_DB - loud) / 20), 0.99 / peak);
  return gain > 1.05 ? wave.map((v) => v * gain) : wave;
}

interface SherpaTagger {
  createStream(): { acceptWaveform(w: { samples: Float32Array; sampleRate: number }): void };
  compute(stream: unknown, topK?: number): { name: string; index: number; prob: number }[];
}
interface SherpaWithTagging {
  AudioTagging: new (config: unknown) => SherpaTagger;
}

/** The model's rows, by index, as rows of Resonant's label list (or -1 where Resonant has none). */
export function labelMap(csv: string): Int32Array {
  const index = new Map(LABELS.map((l, i) => [l.name, i]));
  const rows = csv.trim().split(/\r?\n/).slice(1);
  const map = new Int32Array(rows.length).fill(-1);
  for (const row of rows) {
    const m = row.match(/^(\d+),[^,]*,"?(.*?)"?$/);
    if (m) map[Number(m[1])] = index.get(m[2]!) ?? -1;
  }
  return map;
}

export class CedTagger {
  private model: Promise<string> | null = null;
  private tagger: { net: SherpaTagger; map: Int32Array } | null = null;
  private readonly sherpa: SherpaWithTagging | null;

  constructor(
    private readonly dataDir: string,
    private readonly opts: { baseUrl?: string; sherpa?: SherpaWithTagging | null } = {},
  ) {
    this.sherpa = opts.sherpa === undefined ? loadSherpa<SherpaWithTagging>() : opts.sherpa;
  }

  /** Whether this machine may use it: sherpa-onnx is here, and RESONANT_SOUND_MODEL doesn't ask for YAMNet. */
  wanted(): boolean {
    const env = process.env.RESONANT_SOUND_MODEL?.trim();
    return Boolean(this.sherpa?.AudioTagging) && !(env && (/^yamnet$/i.test(env) || /\.h5$/i.test(env)));
  }

  /** Whether the model is already on this machine (no download needed). */
  installed(): boolean {
    const env = process.env.RESONANT_SOUND_MODEL?.trim();
    if (env && fs.existsSync(path.join(env, "class_labels_indices.csv"))) return true;
    return unpacked({ dir: path.join(this.dataDir, "hearing", SOUND_MODEL.dir), files: SOUND_MODEL.files });
  }

  /** The model's folder: RESONANT_SOUND_MODEL when it names one, else data/hearing/ced-small, fetched the first time. */
  ensureModel(): Promise<string> {
    this.model ??= (async () => {
      const env = process.env.RESONANT_SOUND_MODEL?.trim();
      if (env && fs.existsSync(path.join(env, "class_labels_indices.csv"))) return env;
      const url = `${this.opts.baseUrl ?? `${RELEASES}/audio-tagging-models`}/${SOUND_MODEL.archive}.tar.bz2`;
      try {
        return await ensurePacked({
          dir: path.join(this.dataDir, "hearing", SOUND_MODEL.dir),
          url,
          sha256: SOUND_MODEL.sha256,
          inside: SOUND_MODEL.archive,
          files: SOUND_MODEL.files,
        });
      } catch (e) {
        throw new Error(`Resonant couldn't get its sound model (${(e as Error).message}). It downloads ${url} (about ${SOUND_MODEL.mb} MB) the first time.`);
      }
    })();
    const job = this.model;
    job.catch(() => setTimeout(() => this.model === job && (this.model = null), 60_000).unref?.());
    return job;
  }

  private async load() {
    if (this.tagger) return this.tagger;
    const dir = await this.ensureModel();
    const onnx = fs.existsSync(path.join(dir, "model.int8.onnx")) ? "model.int8.onnx" : "model.onnx";
    const labels = path.join(dir, "class_labels_indices.csv");
    const net = new this.sherpa!.AudioTagging({ model: { ced: path.join(dir, onnx), numThreads: 2, debug: 0 }, labels, topK: 5 });
    this.tagger = { net, map: labelMap(fs.readFileSync(labels, "utf8")) };
    return this.tagger;
  }

  /** Let the model go, to give the memory back. */
  rest(): void {
    this.tagger = null;
  }

  /** Scores for each window (two seconds, a second apart), as rows of Resonant's 521 labels. */
  async scores(input: Float32Array): Promise<Float32Array[]> {
    if (input.length < SAMPLE_RATE / 10) return [];
    const { net, map } = await this.load();
    const wave = evenOut(input);
    const w = TAG_WINDOW_SECONDS * SAMPLE_RATE;
    const hop = TAG_HOP_SECONDS * SAMPLE_RATE;
    // Window n starts at n hops; the last ones may run short of a full window, never under half.
    const starts: number[] = [];
    for (let i = 0; i === 0 || i + w / 2 <= wave.length; i += hop) starts.push(i);
    const rows: Float32Array[] = [];
    for (const [n, i] of starts.entries()) {
      const s = net.createStream();
      s.acceptWaveform({ samples: wave.subarray(i, Math.min(wave.length, i + w)), sampleRate: SAMPLE_RATE });
      const row = new Float32Array(LABELS.length);
      for (const e of net.compute(s, -1)) {
        const at = map[e.index] ?? -1;
        if (at >= 0) row[at] = e.prob;
      }
      rows.push(row);
      // Let the server answer between every twenty seconds or so of audio.
      if (n % 20 === 19) await new Promise((r) => setImmediate(r));
    }
    return rows;
  }
}
