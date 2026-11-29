import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import { localParts } from "./keep-check.js";
import { PARTS, EMPTY, Unreadable, Changed, type Part, type Files, type PartError } from "./keep-types.js";

// The bottom layer of the Keep store: reading and writing each part's file under data/keep/,
// safely (a part that can't be read is never taken as empty; a file changed outside Resonant is read
// again). Each shelf adds its methods on top of this, one layer per file:
//   KeepBase → KeepLedgerCare (keep-ledger-care.ts) → KeepLedger (keep-ledger.ts)
//   → KeepShelfStore (keep-shelf.ts) → KeepStickerStore (keep-stickers.ts) → KeepStore (keep.ts)

type Clock = () => Date;

export class KeepBase {
  readonly dir: string;
  protected data: Partial<Files> = {};
  protected broken = new Map<Part, string>();
  /**
   * What each part's file looked like when this store last read or wrote it (null: there was no
   * file). Another process (npm run keep -- import, or a fix by hand) may write these files while
   * Resonant runs; a part whose file has changed since is read again before it is used, so a write
   * here never puts back an older copy over what came in.
   */
  protected seen = new Map<Part, string | null>();

  constructor(
    dataDir = config.dataDir,
    private readonly changed: () => void = () => {},
    private readonly clock: Clock = () => new Date(),
  ) {
    this.dir = path.join(dataDir, "keep");
    this.reload();
  }

  /** Read every part from disk again (after a fix by hand, or "Try again" on the page). */
  reload(): PartError[] {
    this.data = {};
    this.broken.clear();
    for (const p of PARTS) this.load(p);
    return this.errors();
  }

  errors(): PartError[] {
    return [...this.broken].map(([part, why]) => ({ part, error: new Unreadable(part, why).message }));
  }

  protected file(p: Part) {
    return path.join(this.dir, `${p}.json`);
  }

  /** The file's identity, size and modified time, or null when there's no file. */
  protected stampOf(p: Part): string | null {
    try {
      const st = fs.statSync(this.file(p));
      return `${st.ino}:${st.size}:${st.mtimeMs}`;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  }

  protected load<P extends Part>(p: P): void {
    delete (this.data as Record<Part, unknown>)[p];
    this.broken.delete(p);
    this.seen.delete(p);
    let raw: string;
    try {
      // Looked at before reading: if it changes in between, the next use reads it again.
      const stamp = this.stampOf(p);
      this.seen.set(p, stamp);
      if (stamp === null) {
        (this.data as Record<Part, unknown>)[p] = EMPTY[p]();
        return;
      }
      raw = fs.readFileSync(this.file(p), "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        (this.data as Record<Part, unknown>)[p] = EMPTY[p]();
        return;
      }
      this.broken.set(p, (err as Error).message);
      return;
    }
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const empty = EMPTY[p]() as Record<string, unknown[]>;
      for (const key of Object.keys(empty)) {
        if (parsed[key] === undefined) parsed[key] = [];
        else if (!Array.isArray(parsed[key])) throw new Error(`"${key}" isn't a list`);
      }
      (this.data as Record<Part, unknown>)[p] = parsed;
    } catch (err) {
      this.broken.set(p, (err as Error).message);
    }
  }

  /** Reads a part again if its file changed since this store last read or wrote it. */
  protected fresh(p: Part): void {
    let now: string | null;
    try {
      now = this.stampOf(p);
    } catch {
      return this.load(p);
    }
    if (this.seen.has(p) && this.seen.get(p) === now) return;
    if (now === null && this.seen.get(p) && !this.broken.has(p)) {
      // It was there and has gone. Taking that as empty would let the next write start it afresh.
      this.broken.set(p, "the file was there and has gone (its last good copy may be beside it as .prev)");
      this.seen.set(p, null);
      return;
    }
    this.load(p);
  }

  /** A part, read again first if its file changed outside Resonant; or Unreadable. */
  protected get<P extends Part>(p: P): Files[P] {
    this.fresh(p);
    const why = this.broken.get(p);
    if (why !== undefined) throw new Unreadable(p, why);
    return this.data[p] as Files[P];
  }

  protected save(p: Part): void {
    // Something else wrote this file since it was read for this change (in the moment between):
    // read it again and say so, rather than write an older copy over theirs.
    if (this.stampOf(p) !== this.seen.get(p)) {
      this.load(p);
      throw new Changed(p);
    }
    fs.mkdirSync(this.dir, { recursive: true });
    const file = this.file(p);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, ...this.data[p] }, null, 2));
    // The last good copy stays beside it, in case a write is ever cut short.
    if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.prev`);
    fs.renameSync(tmp, file);
    this.seen.set(p, this.stampOf(p));
    this.changed();
  }

  protected now() {
    const d = this.clock();
    return { iso: d.toISOString(), ...localParts(d) };
  }

  today(): string {
    return this.now().day;
  }
}
