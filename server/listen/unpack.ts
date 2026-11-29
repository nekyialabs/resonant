import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { isMainThread, parentPort, workerData } from "node:worker_threads";

// Takes a few files out of a .tar.bz2 (the speech model comes packed that way), in plain
// JavaScript so it works the same on every machine: Windows 10's tar can't open bzip2. Run in a
// worker thread (unpackInWorker), because bzip2 is slow in JavaScript (about a minute for the
// default model) and the server should keep answering meanwhile.

const BLOCK = 512;

/** Reads a tar stream and writes out the members asked for, by their name in the archive. */
export class TarReader {
  private buf: Buffer = Buffer.alloc(0);
  /** The member being read: bytes left, padding after it, and where it goes (or nowhere). */
  private member: { left: number; pad: number; fd: number | null } | null = null;
  private done = false;
  readonly found = new Set<string>();

  constructor(private readonly wanted: Map<string, string>) {}

  write(chunk: Buffer): void {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    for (;;) {
      if (this.done) return;
      if (this.member) {
        const m = this.member;
        if (m.left > 0) {
          if (!this.buf.length) return;
          const take = Math.min(m.left, this.buf.length);
          if (m.fd !== null) fs.writeSync(m.fd, this.buf, 0, take);
          m.left -= take;
          this.buf = this.buf.subarray(take);
          continue;
        }
        if (m.fd !== null) fs.closeSync(m.fd);
        m.fd = null;
        if (this.buf.length < m.pad) {
          m.pad -= this.buf.length;
          this.buf = Buffer.alloc(0);
          return;
        }
        this.buf = this.buf.subarray(m.pad);
        this.member = null;
        continue;
      }
      if (this.buf.length < BLOCK) return;
      const header = this.buf.subarray(0, BLOCK);
      this.buf = this.buf.subarray(BLOCK);
      if (header.every((b) => b === 0)) {
        this.done = true;
        return;
      }
      const text = (from: number, len: number) => header.toString("utf8", from, from + len).replace(/\0.*$/s, "");
      const size = parseInt(text(124, 12).trim() || "0", 8) || 0;
      const type = String.fromCharCode(header[156] || 48);
      const prefix = header.toString("latin1", 257, 262) === "ustar" ? text(345, 155) : "";
      const name = (prefix ? `${prefix}/` : "") + text(0, 100);
      const dest = (type === "0" || type === "\0") && this.wanted.get(name.replace(/^\.\//, ""));
      let fd: number | null = null;
      if (dest) {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fd = fs.openSync(dest, "w");
        this.found.add(name.replace(/^\.\//, ""));
      }
      this.member = { left: size, pad: (BLOCK - (size % BLOCK)) % BLOCK, fd };
    }
  }

  /** Close anything left open (a cut-off archive). */
  close(): void {
    if (this.member?.fd != null) fs.closeSync(this.member.fd);
    this.member = null;
  }
}

/** Unpack `wanted` (name in the archive → where to put it) from a .tar.bz2. Rejects if any is missing. */
export function unpackTarBz2(archive: string, wanted: Record<string, string>): Promise<void> {
  const bunzip = createRequire(import.meta.url)("unbzip2-stream") as () => NodeJS.ReadWriteStream;
  const tar = new TarReader(new Map(Object.entries(wanted)));
  return new Promise((resolve, reject) => {
    const fail = (e: Error) => (tar.close(), reject(e));
    fs.createReadStream(archive)
      .on("error", fail)
      .pipe(bunzip())
      .on("error", fail)
      .on("data", (b: Buffer) => {
        try {
          tar.write(b);
        } catch (e) {
          fail(e as Error);
        }
      })
      .on("end", () => {
        tar.close();
        const missing = Object.keys(wanted).filter((n) => !tar.found.has(n));
        if (missing.length) reject(new Error(`the archive has no ${missing.join(", ")}`));
        else resolve();
      });
  });
}

/** unpackTarBz2 in a worker thread, so the server stays responsive. */
export async function unpackInWorker(archive: string, wanted: Record<string, string>): Promise<void> {
  const { Worker } = await import("node:worker_threads");
  const ts = import.meta.url.endsWith(".ts");
  const w = new Worker(new URL(ts ? "./unpack.ts" : "./unpack.js", import.meta.url), { workerData: { unpack: { archive, wanted } } });
  return new Promise((resolve, reject) => {
    w.once("message", (m: { error?: string }) => (m.error ? reject(new Error(m.error)) : resolve()));
    w.once("error", reject);
    w.once("exit", (code) => code !== 0 && reject(new Error("unpacking stopped")));
  });
}

const job = !isMainThread && (workerData as { unpack?: { archive: string; wanted: Record<string, string> } } | null)?.unpack;
if (job) {
  unpackTarBz2(job.archive, job.wanted).then(
    () => parentPort!.postMessage({}),
    (e: Error) => parentPort!.postMessage({ error: e.message || "unpacking failed" }),
  );
}
