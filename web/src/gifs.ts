// Searching KLIPY for GIFs, from this page: for the GIF button in the message box, and for the
// agent when it looks for one (server/gif-search.ts asks an open page to do it). KLIPY's rules:
// searches and pictures go straight from the person's browser to KLIPY, results keep its order,
// addresses stay as given, and nothing is stored.

import { useSyncExternalStore } from "react";
import { cleanGif, type Gif } from "../../server/gif-ref";
import { apiFor, LOCAL, type Socket } from "./api";

export * from "../../server/gif-ref";

// ---- The key ----
// Each machine keeps its own (Settings › General › GIFs). A machine without one borrows the key
// of the Resonant this page is from, so one key covers every machine you reach from here.

/** undefined: that machine's Resonant doesn't know GIFs yet (or hasn't answered). */
const keys = new Map<string, string | null>();
const links = new Map<string, Socket>();
const watchers = new Set<() => void>();

const keyFor = (machine: string): string | null => {
  const own = keys.get(machine);
  return own === undefined ? null : (own ?? keys.get(LOCAL) ?? null);
};

/** Tell every machine whether this page can search for its agent. */
function announce(): void {
  for (const [machine, socket] of links) if (keys.has(machine)) socket.transmit({ type: "gif_ready", ready: keyFor(machine) !== null });
  for (const fn of watchers) fn();
}

export function noteGifKey(machine: string, key: string | null): void {
  keys.set(machine, key);
  announce();
}

/** The key to search with in a session on this machine, or null: no GIF button then. */
export const useGifKey = (machine: string): string | null =>
  useSyncExternalStore(
    (fn) => {
      watchers.add(fn);
      return () => void watchers.delete(fn);
    },
    () => keyFor(machine),
  );

/** Called once per machine's socket (machines.ts): fetches its key and answers the agent's searches. */
export function attachGifs(socket: Socket): void {
  const { machine } = socket;
  links.set(machine, socket);
  socket.on((msg) => {
    if (msg.type === "hello") {
      apiFor(machine)
        .gifs()
        .then((r) => noteGifKey(machine, r.key))
        .catch(() => {}); // an older Resonant there: no GIFs
    } else if (msg.type === "gif_search") {
      const key = keyFor(machine);
      const answer = key ? searchGifs(key, msg.q, { perPage: 12 }).then((r) => ({ gifs: r.gifs.map(({ thumb: _, ...g }) => g) })) : Promise.reject(new Error("there's no KLIPY key any more."));
      answer.catch((e: Error) => ({ error: e.message })).then((r) => socket.transmit({ type: "gif_results", id: msg.id, ...r }));
    }
  });
}

// ---- KLIPY ----

/** A GIF as the picker shows it: with a small moving copy for its tile. */
export interface FoundGif extends Gif {
  thumb: string;
}
export interface GifPage {
  gifs: FoundGif[];
  more: boolean;
}

type Media = { url?: unknown; width?: unknown; height?: unknown };
type Sizes = Partial<Record<"hd" | "md" | "sm" | "xs", Partial<Record<"gif" | "webp" | "jpg", Media>>>>;

/** One of KLIPY's results, or null for anything else in the list (an ad, a shape we don't know). */
export function readGif(raw: unknown): FoundGif | null {
  const r = raw as { id?: unknown; slug?: unknown; title?: unknown; file?: Sizes } | null;
  const f = r?.file;
  if (!f || typeof f !== "object") return null;
  const full = f.hd?.webp ?? f.hd?.gif ?? f.md?.webp ?? f.md?.gif;
  const gif = cleanGif({ id: r.id ?? r.slug, title: r.title, url: full?.url, still: (f.hd?.jpg ?? f.md?.jpg ?? f.sm?.jpg)?.url, w: full?.width, h: full?.height });
  if (!gif) return null;
  const small = f.sm?.webp ?? f.sm?.gif ?? f.xs?.webp ?? f.xs?.gif;
  return { ...gif, thumb: cleanGif({ ...gif, url: small?.url })?.url ?? gif.url };
}

const API = "https://api.klipy.com/api/v1";
const PER_PAGE = 24;

async function ask(key: string, path: string, query: Record<string, string>, signal?: AbortSignal): Promise<GifPage> {
  const q = new URLSearchParams({ ...query, content_filter: "medium", format_filter: "webp,gif,jpg" });
  // One stop for both: the picker closing or typing on, and KLIPY taking too long.
  const stop = new AbortController();
  const onStop = () => stop.abort();
  signal?.addEventListener("abort", onStop);
  const timer = setTimeout(onStop, 8000);
  let res: Response;
  try {
    res = await fetch(`${API}/${encodeURIComponent(key)}/gifs/${path}?${q}`, {
      credentials: "omit",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      signal: stop.signal,
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new Error("KLIPY couldn't be reached.", { cause: e });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onStop);
  }
  if (res.status === 429) throw new Error("KLIPY's limit for this hour is used up. Try again later.");
  if (res.status === 401 || res.status === 403) throw new Error("KLIPY didn't accept the key. Check it in Settings › General › GIFs.");
  const body = (await res.json().catch(() => null)) as { result?: unknown; data?: { data?: unknown; has_next?: unknown } } | null;
  // A wrong key can come back as a plain 404, since the key is part of the address.
  if (!res.ok || body?.result === false || !Array.isArray(body?.data?.data)) {
    throw new Error(res.status === 404 ? "KLIPY didn't accept the key. Check it in Settings › General › GIFs." : `KLIPY didn't answer as expected (${res.status}).`);
  }
  return { gifs: body.data.data.map(readGif).filter((g): g is FoundGif => g !== null), more: body.data.has_next === true };
}

export const searchGifs = (key: string, q: string, { page = 1, perPage = PER_PAGE, signal }: { page?: number; perPage?: number; signal?: AbortSignal } = {}) =>
  ask(key, "search", { q: q.trim().slice(0, 50), page: String(page), per_page: String(perPage) }, signal);

export const trendingGifs = (key: string, { page = 1, perPage = PER_PAGE, signal }: { page?: number; perPage?: number; signal?: AbortSignal } = {}) =>
  ask(key, "trending", { page: String(page), per_page: String(perPage) }, signal);

/** The device asks for less movement: GIFs wait for a tap. */
export const lessMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
