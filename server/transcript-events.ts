import fs from "node:fs";

// Claude Code only ever adds lines to a transcript, and a long session's transcript runs to
// hundreds of megabytes: most of it tool output, pictures and Claude Code's own bookkeeping.
// A reader made with transcriptEvents goes through a file once, keeps the few small things it
// was asked to find in it ("events"), and next time reads only the lines added since. Opening a
// big conversation again, or asking about it after every turn, then costs almost nothing.
//
// Each line gets a quick look at its raw bytes first (mayMatch), so the lines a reader has no use
// for are never decoded or parsed. The file is read in pieces, never as one string: V8 can't hold
// a string past about 512 MB, and transcripts get that big.

export interface EventReader<E, C> {
  /** Per-file state the reader keeps while going through one file (ids seen so far, say). */
  context: () => C;
  /** A quick look at a line's raw bytes: false skips it without parsing. */
  mayMatch: (line: Buffer, context: C) => boolean;
  /** Turns one parsed line into events. */
  extract: (entry: any, push: (event: E) => void, context: C) => void;
  /** How many files to keep, least recently used dropped first. */
  maxFiles?: number;
}

interface Progress<E, C> {
  /** Bytes read so far: always the end of a whole line. */
  offset: number;
  events: E[];
  context: C;
  /** The file's first bytes, to notice a file replaced by a different one. */
  head: string;
}

const HEAD = 64;
const PIECE = 1 << 20;
const NEWLINE = 0x0a;

/** Reads `file`'s lines as JSON, skipping what mayMatch turns down and what isn't JSON. */
export function transcriptEvents<E, C = undefined>(reader: EventReader<E, C>): (file: string) => Promise<E[]> {
  const progress = new Map<string, Progress<E, C>>();
  const maxFiles = reader.maxFiles ?? 500;
  // One read at a time per file, so two asks at once don't read the same lines twice.
  const busy = new Map<string, Promise<E[]>>();

  const parse = (line: Buffer, p: Progress<E, C>, out: E[]): boolean => {
    let start = 0;
    while (start < line.length && line[start] <= 0x20) start++;
    if (start === line.length) return true;
    if (!reader.mayMatch(line, p.context)) return true;
    let entry: unknown;
    try {
      entry = JSON.parse(line.toString("utf8", start));
    } catch {
      return false;
    }
    if (entry && typeof entry === "object") reader.extract(entry, (e) => out.push(e), p.context);
    return true;
  };

  async function read(file: string): Promise<E[]> {
    let handle: fs.promises.FileHandle;
    try {
      handle = await fs.promises.open(file, "r");
    } catch {
      progress.delete(file);
      return [];
    }
    try {
      const { size } = await handle.stat();
      let p = progress.get(file);
      if (p) {
        // Shorter than before, or different from the start: read it again from the top.
        const head = p.head ? (await handle.read(Buffer.alloc(p.head.length), 0, p.head.length, 0)).buffer.toString("latin1") : "";
        if (size < p.offset || head !== p.head) p = undefined;
      }
      if (!p) {
        p = { offset: 0, events: [], context: reader.context(), head: "" };
        while (progress.size >= maxFiles) progress.delete(progress.keys().next().value!);
      }
      progress.delete(file);
      progress.set(file, p);

      let carry: Buffer | null = null;
      let at = p.offset;
      while (at < size) {
        const want = Math.min(PIECE, size - at);
        const piece = Buffer.allocUnsafe(want);
        const { bytesRead } = await handle.read(piece, 0, want, at);
        if (bytesRead <= 0) break;
        if (at === 0) p.head = piece.subarray(0, Math.min(HEAD, bytesRead)).toString("latin1");
        at += bytesRead;
        const buf: Buffer = carry ? Buffer.concat([carry, piece.subarray(0, bytesRead)]) : piece.subarray(0, bytesRead);
        let start = 0;
        for (let nl = buf.indexOf(NEWLINE); nl !== -1; nl = buf.indexOf(NEWLINE, start)) {
          parse(buf.subarray(start, nl), p, p.events);
          start = nl + 1;
        }
        p.offset = at - (buf.length - start);
        carry = start < buf.length ? Buffer.from(buf.subarray(start)) : null;
      }
      // A last line with no newline yet: Claude Code may be writing it. Count it if it is whole
      // JSON already, but keep it pending, so it isn't counted twice once the newline arrives.
      if (carry) {
        const tail: E[] = [];
        const context = p.context;
        if (parse(carry, { ...p, context }, tail) && tail.length) return [...p.events, ...tail];
      }
      return p.events;
    } finally {
      await handle.close();
    }
  }

  return (file: string) => {
    const before = busy.get(file);
    const run = (before ?? Promise.resolve()).catch(() => {}).then(() => read(file));
    busy.set(file, run);
    void run.finally(() => busy.get(file) === run && busy.delete(file)).catch(() => {});
    return run;
  };
}

/** True when `line` holds any of `needles` (checked on the raw bytes, no decoding). */
export function holdsAny(line: Buffer, needles: readonly string[]): boolean {
  for (const n of needles) if (line.includes(n)) return true;
  return false;
}
