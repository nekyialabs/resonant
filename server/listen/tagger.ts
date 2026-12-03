import fs from "node:fs";
import path from "node:path";
import { SAMPLE_RATE } from "./dsp.js";
import { ensurePacked, loadSherpa, RELEASES, unpacked } from "./fetch.js";
import { ModelRunner, type Runner, type Sherpa } from "./models.js";
import { hearingProcess } from "./process.js";

// Resonant's sound model: CED (Dinkel et al. 2024, Apache 2.0), a small transformer trained on
// AudioSet, run with sherpa-onnx. It knows the same sounds as YAMNet (521 of its 527 are
// YAMNet's, matched by name; the other six are dropped) and names them far more reliably
// (AudioSet mAP about 0.50, against YAMNet's 0.31). It hears two seconds at a time, a second
// apart, so each sound gets a time to the second. When sherpa-onnx or the model can't be had,
// Resonant's YAMNet (yamnet.ts) listens instead. It runs in the hearing process (process.ts),
// with the speech model, and goes when that does.

export const SOUND_MODEL = {
  label: "CED small",
  archive: "sherpa-onnx-ced-small-audio-tagging-2024-04-19",
  sha256: "a3c9ef3e7f8dcf2720b148bb3c32a882a896a4abb00450a6c091772c54d11ef5",
  mb: 101,
  dir: "ced-small",
  files: ["model.int8.onnx", "class_labels_indices.csv"],
};
export { evenOut, labelMap, TAG_HOP_SECONDS, TAG_WINDOW_SECONDS } from "./models.js";

type SherpaWithTagging = Pick<Sherpa, "AudioTagging">;

export class CedTagger {
  private model: Promise<string> | null = null;
  private readonly sherpa: SherpaWithTagging | null;
  private readonly runner: Runner;

  constructor(
    private readonly dataDir: string,
    private readonly opts: { baseUrl?: string; sherpa?: SherpaWithTagging | null; runner?: Runner } = {},
  ) {
    this.sherpa = opts.sherpa === undefined ? loadSherpa<SherpaWithTagging>() : opts.sherpa;
    this.runner = opts.runner ?? (opts.sherpa ? new ModelRunner(opts.sherpa as Sherpa) : hearingProcess);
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

  /** Let the model go, to give the memory back. */
  rest(): void {
    this.runner.rest();
  }

  /** Scores for each window (two seconds, a second apart), as rows of Resonant's 521 labels. */
  async scores(input: Float32Array): Promise<Float32Array[]> {
    if (input.length < SAMPLE_RATE / 10) return [];
    return this.runner.tag(await this.ensureModel(), input);
  }
}
