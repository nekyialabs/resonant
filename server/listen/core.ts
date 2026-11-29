import { chromaVector, estimateKey, estimateTempo, logMel, onsetEnvelope, patches, PATCH_HOP_SECONDS, PATCH_SECONDS, SAMPLE_RATE } from "./dsp.js";
import { describe } from "./describe.js";
import { drawPicture } from "./picture.js";
import type { Yamnet } from "./yamnet.js";

// One listen, start to finish, on 16 kHz mono audio: the sound model's scores (YAMNet's, worked
// out here, or CED's, worked out before with sherpa-onnx), what they add up to,
// tempo and key for music, and a picture for music and singing. Runs in a worker thread.

/** Music or singing at least this share of the file gets a picture. */
export const PICTURE_SHARE = 0.3;

export interface ListenOptions {
  top?: number;
  /** Draw a picture when the file is music or singing. */
  picture?: boolean;
}

/** Scores another model already gave (CED, tagger.ts), with its windows and name. */
export interface GivenScores {
  scores: Float32Array[];
  window: number;
  hop: number;
  model: string;
}

/** Listen with YAMNet (`net`), or describe scores another model gave. */
export function listenTo(net: Yamnet | null, wave: Float32Array, opts: ListenOptions = {}, given?: GivenScores) {
  const duration = wave.length / SAMPLE_RATE;
  const timing = given ? { window: given.window, hop: given.hop } : { window: PATCH_SECONDS, hop: PATCH_HOP_SECONDS };
  const scores = given ? given.scores : patches(logMel(wave)).map((p) => net!.scores(p));
  const said = describe(scores, duration, opts.top ?? 8, undefined, timing);
  let music: { tempo_bpm: number | null; key: ReturnType<typeof estimateKey> } | null = null;
  if ((said.mix.music ?? 0) >= 0.4 && duration >= 5) {
    // hear-music's analysis, at 16 kHz: frames of 64 ms every 16 ms for the beat.
    let peak = 0;
    for (const v of wave) peak = Math.max(peak, Math.abs(v));
    const audio = peak > 0 ? wave.map((v) => v / peak) : wave;
    const tempo = estimateTempo(onsetEnvelope(audio, 1024, 256), SAMPLE_RATE, 256);
    const key = estimateKey(chromaVector(audio, SAMPLE_RATE));
    music = { tempo_bpm: tempo, key };
    if (key && key.confidence >= 0.6) said.summary += ` ${key.tonic} ${key.mode}${tempo ? `, about ${Math.round(tempo)} bpm.` : "."}`;
    else if (tempo) said.summary += ` About ${Math.round(tempo)} bpm.`;
  }
  const result = {
    duration: Math.round(duration * 100) / 100,
    ...said,
    music_analysis: music,
    model: { name: given?.model ?? "YAMNet (AudioSet, 521 classes)", window_seconds: timing.window, hop_seconds: timing.hop },
  };
  const wantsPicture = (said.mix.music ?? 0) + (said.mix.singing ?? 0) >= PICTURE_SHARE;
  return { result, picture: opts.picture && wantsPicture ? drawPicture(wave) : null };
}
