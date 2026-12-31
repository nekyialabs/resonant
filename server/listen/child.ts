import { loadSherpa } from "./fetch.js";
import type { VoicesFiles } from "./voices.js";
import { ModelRunner, type RecognizerFiles, type Sherpa } from "./models.js";

// The hearing process: the speech and sound models run here, not in the server, so that when
// this process exits after a while with nothing to hear (process.ts decides), every byte they
// held goes back to the system. It goes when the server lets go of it, or when the server is gone.

export type Job = { id: number } & ({ kind: "transcribe"; files: RecognizerFiles; wave: Float32Array } | { kind: "tag"; dir: string; wave: Float32Array } | { kind: "voices"; files: VoicesFiles; wave: Float32Array });

const sherpa = loadSherpa<Sherpa>();
const runner = sherpa ? new ModelRunner(sherpa) : null;

process.on("message", (job: Job) => {
  const answer = async () => {
    if (!runner) throw new Error("Resonant's speech package (sherpa-onnx) isn't installed for this machine. Run npm install again.");
    if (job.kind === "voices") return await runner.voices(job.files, job.wave);
    return job.kind === "transcribe" ? await runner.transcribe(job.files, job.wave) : await runner.tag(job.dir, job.wave);
  };
  answer().then(
    (result) => process.send?.({ id: job.id, result }),
    (e: Error) => process.send?.({ id: job.id, error: e?.message || "hearing failed" }),
  );
});
process.on("disconnect", () => process.exit(0));
