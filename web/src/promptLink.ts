// Prompt links: an address that opens New session with a message already written, for you to
// read and send yourself. They never send anything. The idea, the 8,000-character cap and the
// hidden-character check come from T3 Code's prompt links.
//
//   https://<clod>/new?prompt=Fix%20the%20login%20page&folder=C:%5CAI%5Cclod&machine=<id>
//
// The page reads the link once, as it loads, and swaps the address for #new, so the prompt
// isn't left in the address bar or the browser's history (and survives signing in).

export const PROMPT_LINK_MAX = 8000;

export interface LinkedPrompt {
  text: string;
  /** Characters taken out because they don't show: they can hide instructions from you. */
  hidden: number;
  folder: string | null;
  machine: string | null;
}

export type PromptLinkRead = { ok: true; prompt: LinkedPrompt } | { ok: false; error: string };

// Control characters, zero-width and joiner marks, direction overrides, variation selectors,
// tag characters and other characters that print nothing.
// (Code-point ranges rather than a character class: several of these are combining marks.)
const HIDDEN_RANGES: [number, number][] = [
  [0x0000, 0x0008],
  [0x000b, 0x000c],
  [0x000e, 0x001f],
  [0x007f, 0x009f],
  [0x00ad, 0x00ad],
  [0x034f, 0x034f],
  [0x061c, 0x061c],
  [0x115f, 0x1160],
  [0x17b4, 0x17b5],
  [0x180b, 0x180f],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x206f],
  [0x3164, 0x3164],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
  [0xfff0, 0xfffb],
  [0x1bca0, 0x1bca3],
  [0x1d173, 0x1d17a],
  [0xe0000, 0xe0fff],
];
const isHidden = (ch: string) => {
  const c = ch.codePointAt(0) ?? 0;
  return HIDDEN_RANGES.some(([a, b]) => c >= a && c <= b);
};
const EMOJI = /\p{Extended_Pictographic}/u;

/**
 * The prompt without characters that print nothing, and how many there were. An emoji keeps
 * the joiner between its parts (U+200D) and its emoji-style marker (U+FE0F).
 */
export function cleanPrompt(raw: string): { text: string; hidden: number } {
  let hidden = 0;
  const chars = Array.from(raw.replace(/\r\n?|[\u2028\u2029]/g, "\n"));
  const before = (i: number) => {
    let j = i - 1;
    while (j >= 0 && chars[j] === "\uFE0F") j--;
    return chars[j] ?? "";
  };
  const kept = chars.filter((ch, i) => {
    let keep: boolean;
    if (ch === "\u200D") keep = EMOJI.test(before(i)) && EMOJI.test(chars[i + 1] ?? "");
    else if (ch === "\uFE0F") keep = EMOJI.test(chars[i - 1] ?? "") || /^[0-9#*]$/.test(chars[i - 1] ?? "");
    else keep = !isHidden(ch);
    if (!keep) hidden++;
    return keep;
  });
  return { text: kept.join("").trim(), hidden };
}

/** Read a prompt link's query (`?prompt=…&folder=…&machine=…`). */
export function readPromptLink(search: string): PromptLinkRead | null {
  const params = new URLSearchParams(search);
  const raw = params.get("prompt");
  if (raw === null) return null;
  if (raw.length > PROMPT_LINK_MAX)
    return { ok: false, error: `That link's prompt is over ${PROMPT_LINK_MAX.toLocaleString("en-GB")} characters, so Resonant didn't open it.` };
  const { text, hidden } = cleanPrompt(raw);
  if (!text && hidden)
    return { ok: false, error: "That link's prompt was only hidden characters, so Resonant didn't open it. It may have been made to trick you." };
  if (!text) return null;
  const folder = params.get("folder")?.trim() || null;
  const machine = params.get("machine")?.trim() || null;
  return { ok: true, prompt: { text, hidden, folder, machine } };
}

/** A link that opens New session with this prompt written in (on this Resonant). */
export function promptLink(text: string, folder?: string | null, origin = location.origin): string {
  const params = new URLSearchParams({ prompt: text.slice(0, PROMPT_LINK_MAX) });
  if (folder) params.set("folder", folder);
  return `${origin}/new?${params}`;
}

const KEY = "clod.linkedPrompt";

/**
 * Called once as the page loads: if the address is a prompt link, keep what it says for the
 * New session page and put #new in the address instead. Returns true when it was one.
 */
export function capturePromptLink(): boolean {
  if (location.pathname.replace(/\/+$/, "") !== "/new") return false;
  const read = readPromptLink(location.search);
  pending = read;
  try {
    if (read) sessionStorage.setItem(KEY, JSON.stringify(read));
  } catch {
    /* a private window: kept in memory for this visit */
  }
  history.replaceState(null, "", "/#new");
  return true;
}

let pending: PromptLinkRead | null = null;

/** The prompt link the page opened with, until the New session page has shown it. */
export function peekPromptLink(): PromptLinkRead | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (raw) return JSON.parse(raw) as PromptLinkRead;
  } catch {
    /* a private window: the copy in memory will do */
  }
  return pending;
}

/** The New session page has the prompt now; a reload won't put it in again. */
export function forgetPromptLink(): void {
  pending = null;
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* nothing kept */
  }
}
