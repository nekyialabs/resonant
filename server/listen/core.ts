import { chromaVector, estimateKey, estimateTempo, logMel, onsetEnvelope, patches, PATCH_HOP_SECONDS, PATCH_SECONDS, SAMPLE_RATE } from "./dsp.js";
import { describe } from "./describe.js";
import { drawPicture } from "./picture.js";
import type { Yamnet } from "./yamnet.js";

// One listen, start to finish, on 16 kHz mono audio: YAMNet's scores, what they add up to,
// tempo and key for music, and a picture for music and singing. Runs in a worker thread.

/** Music or singing at least this share of the file gets a picture. */
export const PICTURE_SHARE = 0.3;

export interface ListenOptions {
  top?: number;
  /** Draw a picture when the file is music or singing. */
  picture?: boolean;
}

export function listenTo(net: Yamnet, wave: Float32Array, opts: ListenOptions = {}) {
  const duration = wave.length / SAMPLE_RATE;
  const scores = patches(logMel(wave)).map((p) => net.scores(p));
  const said = describe(scores, duration, opts.top ?? 8);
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
    model: { name: "YAMNet (AudioSet, 521 classes)", window_seconds: PATCH_SECONDS, hop_seconds: PATCH_HOP_SECONDS },
  };
  const wantsPicture = (said.mix.music ?? 0) + (said.mix.singing ?? 0) >= PICTURE_SHARE;
  return { result, picture: opts.picture && wantsPicture ? drawPicture(wave) : null };
}
