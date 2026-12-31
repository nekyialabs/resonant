import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { Job } from "./child.js";
import type { VoicesFiles, VoicesRunner } from "./voices.js";
import type { RecognizerFiles, Runner, Written } from "./models.js";

// The server's side of the hearing process (child.ts): it starts on the first voice note, hears
// each one there, and is let go after IDLE_MS with nothing to hear, which gives the models'
// memory back to the system for certain (about 2 GB for Parakeet, whatever sherpa-onnx or the
// C library would have kept). The next note starts it again, which costs a second or two of
// loading. It works the same on Windows, macOS and Linux. If it stops mid-note (a crash, or
// the system ran out of memory), that note fails with a reason and the next one starts afresh.

/** The models (and their memory) go away after this long with nothing to hear. */
const IDLE_MS = 3 * 60 * 1000;
/** A note that takes longer than this ends the process, so a stuck model can't hold on. */
const JOB_TIMEOUT_MS = 10 * 60 * 1000;
/** After it's let go, how long it has to leave on its own before it's stopped. */
const EXIT_GRACE_MS = 5000;

type Reply = { id: number; result?: unknown; error?: string };
type JobBody = Job extends infer J ? (J extends { id: number } ? Omit<J, "id"> : never) : never;

export class HearingProcess implements Runner, VoicesRunner {
  /** How long it stays with nothing to hear. Tests and measurements set it shorter. */
  idleMs = IDLE_MS;
  private child: ChildProcess | null = null;
  private idle: NodeJS.Timeout | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();

  /** The process's id while it runs, else null. */
  get pid(): number | null {
    return this.child?.pid ?? null;
  }

  transcribe(files: RecognizerFiles, wave: Float32Array): Promise<Written> {
    return this.ask({ kind: "transcribe", files, wave }) as Promise<Written>;
  }

  tag(dir: string, wave: Float32Array): Promise<Float32Array[]> {
    return this.ask({ kind: "tag", dir, wave }) as Promise<Float32Array[]>;
  }

  voices(files: VoicesFiles, wave: Float32Array): ReturnType<VoicesRunner["voices"]> {
    return this.ask({ kind: "voices", files, wave }) as ReturnType<VoicesRunner["voices"]>;
  }

  /** It lets itself go when idle; nothing to do now. */
  rest(): void {}

  /** Let it go now, failing anything it was still hearing. */
  stop(why = "the hearing process was stopped"): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    const c = this.child;
    this.child = null;
    this.failAll(new Error(why));
    if (!c) return;
    if (c.connected) c.disconnect();
    setTimeout(() => c.exitCode === null && c.signalCode === null && c.kill(), EXIT_GRACE_MS).unref();
  }

  private failAll(e: Error) {
    for (const job of this.pending.values()) {
      clearTimeout(job.timer);
      job.reject(e);
    }
    this.pending.clear();
  }

  private start(): ChildProcess {
    if (this.child) return this.child;
    const ts = import.meta.url.endsWith(".ts");
    const c = fork(fileURLToPath(new URL(ts ? "./child.ts" : "./child.js", import.meta.url)), [], {
      // Typed arrays go over as they are, not as JSON.
      serialization: "advanced",
      execArgv: ts ? ["--import", "tsx"] : [],
      stdio: ["ignore", "inherit", "inherit", "ipc"],
      windowsHide: true,
    });
    c.on("message", (m: Reply) => {
      const job = this.pending.get(m.id);
      if (!job) return;
      this.pending.delete(m.id);
      clearTimeout(job.timer);
      if (m.error !== undefined) job.reject(new Error(m.error));
      else job.resolve(m.result);
      this.settle();
    });
    const gone = (e: Error) => {
      if (this.child !== c) return;
      this.child = null;
      if (this.idle) clearTimeout(this.idle);
      this.failAll(e);
    };
    c.on("exit", (code, signal) => gone(new Error(`the hearing process stopped (${signal ?? `exit code ${code}`})`)));
    c.on("error", (e) => gone(new Error(`the hearing process couldn't start: ${e.message}`)));
    this.child = c;
    return c;
  }

  /** Nothing left to hear: don't keep the server open for it, and let it go after a while. */
  private settle() {
    if (this.pending.size || !this.child) return;
    this.child.unref();
    this.child.channel?.unref();
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => this.stop(), this.idleMs);
    this.idle.unref();
  }

  private ask(body: JobBody): Promise<unknown> {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    const c = this.start();
    c.ref();
    c.channel?.ref();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.stop("hearing took too long"), JOB_TIMEOUT_MS);
      timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      c.send({ id, ...body } as Job, (e) => {
        if (!e || !this.pending.has(id)) return;
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error(`the hearing process couldn't be reached: ${e.message}`));
        this.settle();
      });
    });
  }
}

/** The one hearing process the server's speech and sound models share. */
export const hearingProcess = new HearingProcess();
