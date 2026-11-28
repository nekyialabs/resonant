import { getSessionMessages } from "./sdk.js";
import { findTranscript, readJsonl } from "./transcripts.js";
import { promptText, withoutContextNotes } from "./reactions.js";
import type { ContentBlock } from "./prompt.js";

// Regenerate: throw away Claude's last reply and run the prompt again. Claude Code can resume
// a session at an earlier entry (--resume-session-at), which leaves the turn after it out of
// the conversation; the old turn stays in the file as a branch nobody follows. With
// --resume-drops-turn it refuses when anything else would go too, such as a message that
// was steered into the turn.

export interface LastTurn {
  /** The prompt's uuid: the turn that goes. */
  prompt: string;
  /** The entry before the prompt, where the session restarts. Null for a session's first prompt. */
  parent: string | null;
  /** The prompt as Claude Code saved it, to send again. */
  content: string | ContentBlock[];
}

const INTERNAL = /^<(command-|local-command|system-reminder|bash-|task-notification)/;

/**
 * The session's last turn: its newest prompt from the person, when Claude has replied to it.
 * Null when there's nothing to regenerate.
 */
export async function lastTurn(sessionId: string, cwd?: string | null): Promise<LastTurn | null> {
  const chain = await getSessionMessages(sessionId, cwd ? { dir: cwd } : undefined);
  let prompt: string | null = null;
  let replied = false;
  for (let i = chain.length - 1; i >= 0; i--) {
    const m = chain[i] as { type?: string; uuid?: string; parent_tool_use_id?: string | null; is_meta?: boolean; isCompactSummary?: boolean; message?: { content?: unknown } };
    if (m.parent_tool_use_id) continue;
    if (m.type === "assistant") replied = true;
    if (m.type !== "user" || m.is_meta || m.isCompactSummary || !m.uuid) continue;
    const text = promptText(m.message?.content);
    if (!text && !hasFiles(m.message?.content)) continue; // a tool result
    if (INTERNAL.test(text)) return null; // the last turn was a "/" command
    prompt = m.uuid;
    break;
  }
  if (!prompt || !replied) return null;
  const file = await findTranscript(sessionId);
  if (!file) return null;
  let found: LastTurn | null = null;
  await readJsonl(file.file, (entry) => {
    if (entry.uuid === prompt && entry.type === "user") {
      const content = entry.message?.content;
      if (typeof content === "string" || Array.isArray(content)) found = { prompt, parent: entry.parentUuid ?? null, content: freshContent(content) };
    }
  });
  return found;
}

/**
 * The prompt without the context note it went with: that reading is out of date by now, and
 * Runner.begin puts a fresh one in front when it has one.
 */
function freshContent(content: string | ContentBlock[]): string | ContentBlock[] {
  if (typeof content === "string") return withoutContextNotes(content);
  return content
    .map((b) => (b?.type === "text" ? { ...b, text: withoutContextNotes(b.text) } : b))
    .filter((b) => b?.type !== "text" || b.text.trim());
}

function hasFiles(content: unknown): boolean {
  return Array.isArray(content) && content.some((b) => b?.type === "image" || b?.type === "document");
}

/** Claude Code turned the resume down: what it says starts like this. */
export const REWIND_REFUSED = /Resume rejected by --resume-drops-turn|would discard entries not attributable/;
