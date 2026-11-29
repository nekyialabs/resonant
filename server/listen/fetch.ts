import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { unpackInWorker } from "./unpack.js";

// Getting a model the first time: a download checked against its SHA-256 on the way, and, for
// the ones sherpa-onnx packs as .tar.bz2, only the files Resonant needs taken out of it. Shared by
// the speech models (speech.ts) and the sound model (tagger.ts), which both run on sherpa-onnx.

const DOWNLOAD_TIMEOUT_MS = 30 * 60 * 1000;

/** sherpa-onnx's model releases on GitHub (huggingface.co is often out of reach). */
export const RELEASES = "https://github.com/k2-fsa/sherpa-onnx/releases/download";

export const sha256 = (file: string) =>
  new Promise<string>((resolve, reject) => {
    const h = crypto.createHash("sha256");
    fs.createReadStream(file)
      .on("error", reject)
      .on("data", (b) => h.update(b))
      .on("end", () => resolve(h.digest("hex")));
  });

/** Download url to `to`, checking its SHA-256 on the way. Nothing is left behind if it fails. */
export async function download(url: string, to: string, sha: string): Promise<void> {
  const part = `${to}.part`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const hash = crypto.createHash("sha256");
    const tap = new Transform({
      transform(chunk: Buffer, _enc, done) {
        hash.update(chunk);
        done(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), tap, fs.createWriteStream(part));
    if (hash.digest("hex") !== sha) throw new Error("the download didn't match its checksum");
    fs.renameSync(part, to);
  } catch (e) {
    fs.rmSync(part, { force: true });
    throw e;
  }
}

export interface Packed {
  /** Where the files end up (data/hearing/<name>). */
  dir: string;
  /** The .tar.bz2 to fetch, and its checksum. */
  url: string;
  sha256: string;
  /** The folder inside the archive. */
  inside: string;
  /** The files to take out of it, by name. */
  files: string[];
}

/** Whether a packed model's files are all in place. */
export const unpacked = (p: Pick<Packed, "dir" | "files">) => p.files.every((f) => fs.existsSync(path.join(p.dir, f)));

/** A packed model's folder, fetching and unpacking it the first time. */
export async function ensurePacked(p: Packed): Promise<string> {
  if (unpacked(p)) return p.dir;
  const archive = `${p.dir}.tar.bz2`;
  fs.mkdirSync(path.dirname(p.dir), { recursive: true });
  if (!fs.existsSync(archive) || (await sha256(archive)) !== p.sha256) await download(p.url, archive, p.sha256);
  const tmp = `${p.dir}.unpacking`;
  fs.rmSync(tmp, { recursive: true, force: true });
  await unpackInWorker(archive, Object.fromEntries(p.files.map((f) => [`${p.inside}/${f}`, path.join(tmp, f)])));
  fs.rmSync(p.dir, { recursive: true, force: true });
  fs.renameSync(tmp, p.dir);
  fs.rmSync(archive, { force: true });
  return p.dir;
}

/** sherpa-onnx, if npm install brought it for this machine (it's an optional dependency). */
export function loadSherpa<T>(): T | null {
  try {
    return createRequire(import.meta.url)("sherpa-onnx-node") as T;
  } catch {
    return null;
  }
}
