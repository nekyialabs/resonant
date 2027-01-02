// GIFs in the conversation, both ways. They come from KLIPY (klipy.com), and its rules shape how:
// the search runs in the person's own page, never on this server (gif-search.ts asks an open page),
// and a GIF is never stored or passed on: the conversation keeps its address and title, and the
// page loads it from KLIPY itself.
//
//   the agent's   the gif tool's result ends with a "[resonant-gif] {…}" line (gif-tool.ts)
//   the person's  a <resonant-gif …>title</resonant-gif> block in their message (prompt.ts)
//
// Shared with the page (web/src/gifs.ts) and the message feed (feed.ts). No Node or browser imports.

import type { ToolItem } from "./transcript-items.js";

export interface Gif {
  id: string;
  /** KLIPY's title for it: all the agent knows of a GIF, since Claude can't watch one. */
  title: string;
  /** The moving picture. */
  url: string;
  /** Its first frame, for when it's paused. */
  still?: string;
  w: number;
  h: number;
}

export const GIF_TOOL = "mcp__resonant__gif";
const MARK = "[resonant-gif] ";

/** KLIPY's own media hosts: the only ones a GIF loads from, since it loads without asking. */
const HOST = /^static\d{0,2}\.klipy\.com$/;
function media(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 600) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && HOST.test(u.hostname) && !u.port && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}

const side = (v: unknown) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 1 && n <= 4000 ? n : 0;
};

/** One line of plain words: a title is anyone's text, so no tags and no line breaks. */
export const cleanTitle = (raw: unknown): string =>
  (typeof raw === "string" ? raw : "")
    .replace(/[\u0000-\u001f\u007f<>[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120) || "GIF";

/** A GIF from a page, a transcript or a tool result, checked. Null when it isn't one of KLIPY's. */
export function cleanGif(raw: unknown): Gif | null {
  const g = raw as Partial<Record<keyof Gif, unknown>> | null;
  if (!g || typeof g !== "object") return null;
  const id = typeof g.id === "number" ? String(g.id) : g.id;
  if (typeof id !== "string" || !/^[\w-]{1,160}$/.test(id)) return null;
  const url = media(g.url);
  const w = side(g.w);
  const h = side(g.h);
  if (!url || !w || !h) return null;
  const still = media(g.still);
  return { id, title: cleanTitle(g.title), url, ...(still ? { still } : {}), w, h };
}

/** How a GIF reads where only words fit: a file list, a search, an export. */
export const gifLabel = (g: Pick<Gif, "title">) => `GIF: ${g.title}`;

// ---- The agent's ----

export const gifResultText = (g: Gif) =>
  `Sent the GIF "${g.title}". It plays in the conversation.\n${MARK}${JSON.stringify(g)}`;

/** The GIF a finished gif call sent. Null for a search, while it runs, or when it failed. */
export function gifOf(tool: ToolItem): Gif | null {
  if (tool.name !== GIF_TOOL || !tool.result || tool.result.isError) return null;
  const line = tool.result.text.split("\n").find((l) => l.startsWith(MARK));
  if (!line) return null;
  try {
    return cleanGif(JSON.parse(line.slice(MARK.length)));
  } catch {
    return null;
  }
}

// ---- The person's ----

const esc = (s: string) => s.replace(/[&"<>]/g, (c) => ({ "&": "&amp;", '"': "&quot;", "<": "&lt;", ">": "&gt;" })[c] ?? c);
const unesc = (s: string) => s.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/** A GIF in the person's message, as the agent reads it. */
export const gifTag = (g: Gif) =>
  `<resonant-gif id="${esc(g.id)}" size="${g.w}x${g.h}" url="${esc(g.url)}"${g.still ? ` still="${esc(g.still)}"` : ""}>${esc(g.title)}</resonant-gif>`;

const TAG = /\s*<resonant-gif id="([^"]*)" size="(\d+)x(\d+)" url="([^"]*)"(?: still="([^"]*)")?>([^<]*)<\/resonant-gif>\s*/g;

/** A prompt as plain words: each GIF as "GIF: title", one cut off halfway (a session's short title) left out. */
export const gifsAsWords = (text: string): string =>
  !text.includes("<resonant-gif")
    ? text
    : text
        .replace(/<resonant-gif\b[^>]*>([^<]*)<\/resonant-gif>/g, (_, title: string) => gifLabel({ title: unesc(title) }))
        .replace(/<resonant-gif\b[\s\S]*$/, "");

/** Takes the GIFs out of the person's message: the words, and what they sent. */
export function splitGifs(text: string): { text: string; gifs: Gif[] } {
  if (!text.includes("<resonant-gif ")) return { text, gifs: [] };
  const gifs: Gif[] = [];
  const rest = text.replace(TAG, (whole, id, w, h, url, still, title) => {
    const g = cleanGif({ id: unesc(id), w, h, url: unesc(url), still: still ? unesc(still) : undefined, title: unesc(title) });
    if (!g) return whole;
    gifs.push(g);
    return "\n\n";
  });
  return gifs.length ? { text: rest.trim(), gifs } : { text, gifs };
}
