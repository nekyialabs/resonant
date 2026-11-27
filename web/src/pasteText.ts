// A big paste goes in as a text file instead of filling the message box (T3 Code does the same,
// at the same size). Ctrl+Shift+V (Cmd+Shift+V on a Mac) pastes it as text anyway.

/** Pastes this big or bigger become an attachment. Counted in bytes: some scripts take more. */
export const PASTE_ATTACH_BYTES = 32 * 1024;
/** The most a text attachment can hold (the server's limit too). */
export const PASTE_MAX_BYTES = 512 * 1024;

const encoder = new TextEncoder();
export const byteLength = (text: string) => encoder.encode(text).byteLength;

export function pasteGoesAsFile(text: string, asText: boolean): boolean {
  if (asText || !text) return false;
  // Every character takes at least one byte, so a long string is over without counting.
  return text.length >= PASTE_ATTACH_BYTES || byteLength(text) >= PASTE_ATTACH_BYTES;
}

/** pasted-text.txt, then pasted-text-2.txt and so on. */
export function pastedName(taken: readonly string[]): string {
  const names = new Set(taken.map((n) => n.toLowerCase()));
  if (!names.has("pasted-text.txt")) return "pasted-text.txt";
  for (let n = 2; ; n++) if (!names.has(`pasted-text-${n}.txt`)) return `pasted-text-${n}.txt`;
}

/** Ctrl+Shift+V, or Cmd+Shift+V on a Mac. Other keyboard layouts report the V key by its code. */
export function isPasteAsText(
  e: { key: string; code?: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean },
  mac: boolean,
): boolean {
  const key = e.key.toLowerCase();
  const v = /^[a-z]$/.test(key) ? key === "v" : e.code === "KeyV";
  return v && e.shiftKey && !e.altKey && (mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey);
}

/** "1,204 lines · 48 KB" */
export function pasteSize(text: string): string {
  const lines = text.split("\n").length;
  const kb = Math.max(1, Math.round(byteLength(text) / 1024));
  return `${lines.toLocaleString("en-GB")} ${lines === 1 ? "line" : "lines"} · ${kb.toLocaleString("en-GB")} KB`;
}
