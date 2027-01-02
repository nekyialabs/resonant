// What Resonant adds to the person's messages for the agent only: its HUD (hud.ts). Before the HUD
// there were three lines, on the context window, the day in Keep and Home gone stale: older
// conversations still hold them. The agent reads them; the person never sees them.
//
// The page takes them out too (web/src/transcript.ts), but a page can be older than this machine:
// a phone holding last week's page, or another machine's Resonant showing this one's sessions
// (server/machines.ts passes requests and the WebSocket straight through, so the page there is
// that machine's). So this machine takes them out of what it sends, and a line added later stays
// hidden on every page, however old.

/** Every hidden line, wherever it sits in a message. A new hidden line is added here and in web/src/transcript.ts. */
export const HIDDEN_NOTE = /<(resonant|clod)-(hud|context|keep|home)\b[^>]*>[\s\S]*?<\/\1-\2>\s*/g;

/** Text without the hidden lines. */
export const withoutContextNotes = (text: string): string => text.replace(HIDDEN_NOTE, "");

const hasNote = (text: string): boolean => {
  HIDDEN_NOTE.lastIndex = 0;
  return HIDDEN_NOTE.test(text);
};

/**
 * A Claude Code message as a page may see it: a user message's hidden lines taken out, a text
 * block that held only them dropped. Anything else comes back as it was (the same object).
 */
export function forPage<T>(message: T): T {
  const m = message as { type?: unknown; message?: { content?: unknown } } | null;
  if (!m || typeof m !== "object" || m.type !== "user" || !m.message || typeof m.message !== "object") return message;
  const content = m.message.content;
  if (typeof content === "string") {
    if (!hasNote(content)) return message;
    return { ...m, message: { ...m.message, content: withoutContextNotes(content) } } as T;
  }
  if (!Array.isArray(content)) return message;
  if (!content.some((b) => b?.type === "text" && typeof b.text === "string" && hasNote(b.text))) return message;
  const blocks = content
    .map((b) => (b?.type === "text" && typeof b.text === "string" && hasNote(b.text) ? { ...b, text: withoutContextNotes(b.text) } : b))
    .filter((b, i) => !(b?.type === "text" && typeof b.text === "string" && !b.text.trim() && content[i].text.trim()));
  return { ...m, message: { ...m.message, content: blocks } } as T;
}
