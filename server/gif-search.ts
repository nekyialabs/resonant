import { randomUUID } from "node:crypto";
import { cleanGif, type Gif } from "./gif-ref.js";

// The agent's GIF search, done by a page. KLIPY wants searches to come from the person's own app
// or browser, not from a server, so Resonant asks a page that's open (and has a KLIPY key) to look,
// and the page sends back what it found. No page open, no search.
//
//   page → "gif_ready" {ready}         this page can search (it has a key)
//   here → "gif_search" {id, q}        please look for this
//   page → "gif_results" {id, gifs}    what it found, or {id, error}
//
// A phone asleep can hold a socket that never answers, so each page gets a few seconds and then
// the next one is asked: first the pages on this conversation, then any other.

export class GifError extends Error {}

export const NO_PAGE =
  "Nobody can search for GIFs right now: Resonant isn't open on any of the person's devices, or there's no KLIPY key yet (they add one in Settings › General › GIFs). Say it in words instead.";

const TURN_MS = 5000;
const MAX_ASKED = 3;
export const MAX_FOUND = 12;

interface Waiting<S> {
  page: S;
  done: (r: { gifs?: Gif[]; error?: string }) => void;
}

export class GifSearch<S extends object> {
  private readonly ready = new Set<S>();
  private readonly waiting = new Map<string, Waiting<S>>();

  constructor(
    private readonly send: (page: S, message: { type: "gif_search"; id: string; q: string }) => void,
    private readonly turnMs = TURN_MS,
  ) {}

  /** Whether any open page can search. */
  get anyReady(): boolean {
    return this.ready.size > 0;
  }

  /** A page says whether it can search. */
  setReady(page: S, ready: boolean): void {
    if (ready) this.ready.add(page);
    else this.ready.delete(page);
  }

  /** A page closed: whoever waits on it asks the next one at once. */
  drop(page: S): void {
    this.ready.delete(page);
    for (const w of [...this.waiting.values()]) if (w.page === page) w.done({ error: "The page closed." });
  }

  /** What a page found. Only the page that was asked can answer. */
  answer(page: S, id: unknown, gifs: unknown, error: unknown): void {
    const w = typeof id === "string" ? this.waiting.get(id) : undefined;
    if (!w || w.page !== page) return;
    if (typeof error === "string" && error) w.done({ error: error.replace(/\s+/g, " ").slice(0, 300) });
    else w.done({ gifs: (Array.isArray(gifs) ? gifs.slice(0, 50) : []).map(cleanGif).filter((g): g is Gif => g !== null).slice(0, MAX_FOUND) });
  }

  /** Look for GIFs, asking the pages in `near` (those on the conversation) before the rest. */
  async search(q: string, near: Iterable<S> = []): Promise<Gif[]> {
    const pages = [...new Set([...[...near].reverse().filter((p) => this.ready.has(p)), ...[...this.ready].reverse()])].slice(0, MAX_ASKED);
    if (!pages.length) throw new GifError(NO_PAGE);
    let why = "";
    for (const page of pages) {
      if (!this.ready.has(page)) continue;
      const r = await this.ask(page, q);
      if (r.gifs) return r.gifs;
      why = r.error ?? why;
    }
    throw new GifError(why ? `Couldn't search for GIFs: ${why}` : NO_PAGE);
  }

  private ask(page: S, q: string): Promise<{ gifs?: Gif[]; error?: string }> {
    return new Promise((resolve) => {
      const id = randomUUID();
      const done = (r: { gifs?: Gif[]; error?: string }) => {
        clearTimeout(timer);
        this.waiting.delete(id);
        resolve(r);
      };
      const timer = setTimeout(() => done({}), this.turnMs);
      this.waiting.set(id, { page, done });
      this.send(page, { type: "gif_search", id, q });
    });
  }
}
