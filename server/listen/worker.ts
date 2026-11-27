import fs from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import { listenTo, type ListenOptions } from "./core.js";
import { Yamnet } from "./yamnet.js";

// The listening thread: loads the sound model once and listens to one file at a time, so the
// server keeps answering while the numbers run.

interface Job {
  id: number;
  wave: Float32Array;
  opts: ListenOptions;
}

let net: Yamnet | null = null;

parentPort!.on("message", (job: Job) => {
  try {
    net ??= new Yamnet(fs.readFileSync((workerData as { model: string }).model));
    const { result, picture } = listenTo(net, job.wave, job.opts);
    const bytes = picture ? new Uint8Array(picture) : null;
    parentPort!.postMessage({ id: job.id, result, picture: bytes }, bytes ? [bytes.buffer] : []);
  } catch (e) {
    parentPort!.postMessage({ id: job.id, error: (e as Error).message || "listening failed" });
  }
});
