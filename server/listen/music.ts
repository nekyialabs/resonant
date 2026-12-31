import { Worker } from "node:worker_threads";
import type { MusicMeasures } from "./core.js";

// Music measured on this machine when the cloud did the listening: tempo, key, the song's shape
// and its picture are plain maths (core.ts, song.ts, picture.ts), so "API only" keeps them. Runs
// in a listening thread of its own that ends with the job: a song takes a second or two.

export interface MeasuredMusic {
  measures: MusicMeasures;
  picture: Buffer;
}

const TIMEOUT_MS = 2 * 60 * 1000;

export function measureInThread(wave: Float32Array): Promise<MeasuredMusic> {
  const ts = import.meta.url.endsWith(".ts");
  const worker = new Worker(new URL(ts ? "./worker.ts" : "./worker.js", import.meta.url), { workerData: { model: null } });
  return new Promise<MeasuredMusic>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("measuring the music took too long")), TIMEOUT_MS);
    worker.on("message", (m: { result?: MusicMeasures; picture?: Uint8Array; error?: string }) => {
      clearTimeout(timer);
      if (m.result && m.picture) resolve({ measures: m.result, picture: Buffer.from(m.picture) });
      else reject(new Error(m.error || "the music couldn't be measured"));
    });
    worker.on("error", (e) => (clearTimeout(timer), reject(e)));
    worker.on("exit", () => (clearTimeout(timer), reject(new Error("the listening thread stopped"))));
    // A copy goes over: the caller still needs its samples.
    worker.postMessage({ id: 1, wave, opts: {}, music: true });
  }).finally(() => void worker.terminate());
}
