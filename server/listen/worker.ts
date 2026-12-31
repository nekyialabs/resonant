import fs from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import { listenTo, measureMusic, type GivenScores, type ListenOptions } from "./core.js";
import { drawPicture } from "./picture.js";
import { Yamnet } from "./yamnet.js";

// The listening thread: loads the sound model once and listens to one file at a time, so the
// server keeps answering while the numbers run.

interface Job {
  id: number;
  wave: Float32Array;
  opts: ListenOptions;
  /** Scores CED already gave; YAMNet listens when there are none. */
  given?: GivenScores;
  /** Only the music's measures and picture: something else (the cloud) named the sounds. */
  music?: boolean;
}

let net: Yamnet | null = null;

parentPort!.on("message", (job: Job) => {
  try {
    if (job.music) {
      const bytes = new Uint8Array(drawPicture(job.wave));
      parentPort!.postMessage({ id: job.id, result: measureMusic(job.wave), picture: bytes }, [bytes.buffer]);
      return;
    }
    if (!job.given) net ??= new Yamnet(fs.readFileSync((workerData as { model: string }).model));
    const { result, picture } = listenTo(net, job.wave, job.opts, job.given);
    const bytes = picture ? new Uint8Array(picture) : null;
    parentPort!.postMessage({ id: job.id, result, picture: bytes }, bytes ? [bytes.buffer] : []);
  } catch (e) {
    parentPort!.postMessage({ id: job.id, error: (e as Error).message || "listening failed" });
  }
});
