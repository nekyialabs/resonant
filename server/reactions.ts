import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { config } from "./config.js";
import { getSessionMessages } from "./sdk.js";
import { withoutContextNotes } from "./hidden-notes.js";
import { gifLabel, splitGifs } from "./gif-ref.js";

// Emoji reactions on messages, both ways: the person reacts to Claude's replies, and Claude
// reacts to the person's messages with the react tool (server/artifacts.ts). Kept per
// computer in data/reactions.json, by session and by the message's uuid in the transcript.
// The person's reactions reach Claude as a note with their next message (library.ts).

export type Who = "you" | "claude";
export interface MessageReactions {
  you?: string[];
  claude?: string[];
}
type SessionReactions = Record<string, MessageReactions>;

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MESSAGE_ID = /^[\w-]{1,80}$/;
/** A few emoji per side on one message is plenty. */
const MAX_PER_SIDE = 6;
/** Sessions kept; the oldest go first. */
const MAX_SESSIONS = 2000;

const file = () => path.join(config.dataDir, "reactions.json");

let chain: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn);
  chain = next.catch(() => {});
  return next;
}

async function readAll(): Promise<Record<string, SessionReactions>> {
  try {
    return JSON.parse(await fs.promises.readFile(file(), "utf8"));
  } catch {
    return {};
  }
}

async function writeAll(all: Record<string, SessionReactions>): Promise<void> {
  const keys = Object.keys(all);
  if (keys.length > MAX_SESSIONS) for (const k of keys.slice(0, keys.length - MAX_SESSIONS)) delete all[k];
  await fs.promises.mkdir(path.dirname(file()), { recursive: true });
  const tmp = `${file()}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  await fs.promises.writeFile(tmp, JSON.stringify(all));
  await fs.promises.rename(tmp, file());
}

/**
 * One emoji: a short run of symbols, with no letters, digits or markup. Accepts flags,
 * skin tones and joined sequences (👩🏽‍💻) without trying to list every emoji there is.
 */
export function cleanEmoji(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const e = raw.trim();
  if (!e || [...e].length > 12) return null;
  if (/[\p{L}\p{N}<>&"'`\s]/u.test(e.replace(/[\u{1F1E6}-\u{1F1FF}]/gu, ""))) return null;
  if (!/\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}]|[☀-➿]/u.test(e)) return null;
  return e;
}

export async function sessionReactions(sessionId: string): Promise<SessionReactions> {
  if (!SESSION_ID.test(sessionId)) return {};
  return (await readAll())[sessionId] ?? {};
}

/**
 * Add or take back one reaction. `on` undefined toggles. Returns the message's reactions
 * afterwards and whether anything changed.
 */
export function setReaction(
  sessionId: string,
  uuid: string,
  who: Who,
  emoji: string,
  on?: boolean,
): Promise<{ reactions: MessageReactions; changed: boolean; on: boolean }> {
  if (!SESSION_ID.test(sessionId) || !MESSAGE_ID.test(uuid)) return Promise.reject(new Error("Which message?"));
  return serial(async () => {
    const all = await readAll();
    const session = (all[sessionId] ??= {});
    const message = (session[uuid] ??= {});
    const list = message[who] ?? [];
    const has = list.includes(emoji);
    const want = on ?? !has;
    let next = list;
    if (want && !has) next = [...list, emoji].slice(-MAX_PER_SIDE);
    if (!want && has) next = list.filter((e) => e !== emoji);
    const changed = next !== list;
    if (next.length) message[who] = next;
    else delete message[who];
    if (!message.you && !message.claude) delete session[uuid];
    if (!Object.keys(session).length) delete all[sessionId];
    if (changed) {
      // Most recently touched sessions last, so the trim drops the oldest.
      const keep = all[sessionId];
      delete all[sessionId];
      if (keep) all[sessionId] = keep;
      await writeAll(all);
    }
    return { reactions: { ...(all[sessionId]?.[uuid] ?? {}) }, changed, on: want };
  });
}

/** One of the person's own messages, as Claude Code saved it. */
export interface Prompt {
  uuid: string;
  text: string;
}

const NOTE = /^\s*<(resonant|clod)-note say="[^"]*">[\s\S]*?<\/\1-note>\s*/;
const REPLY = /^\s*<(resonant|clod)-reply\b[^>]*>[\s\S]*?<\/\1-reply>\s*/;
export { withoutContextNotes };

/** The person's words in a prompt, without the notes Resonant put in front or the GIFs they sent along. */
export function promptText(content: unknown): string {
  let text = "";
  if (typeof content === "string") text = content;
  else if (Array.isArray(content)) {
    if (content.some((b) => b?.type === "tool_result")) return "";
    text = content
      .filter((b) => b?.type === "text" && typeof b.text === "string")
      .map((b) => b.text)
      .join("\n\n");
  }
  text = withoutContextNotes(text);
  for (;;) {
    const m = NOTE.exec(text) ?? REPLY.exec(text);
    if (!m) break;
    text = text.slice(m[0].length);
  }
  return splitGifs(text).text.trim();
}

/** Prompts Claude Code keeps as user messages that the person didn't write. */
const INTERNAL = /^<(command-|local-command|system-reminder|bash-|task-notification)/;
/** A routine's, timer's or watcher's prompt (orchestrator.ts promptFor): Resonant sent it, not the person. */
const ROUTINE = /^\[(Resonant|Clod) · "/;
/** The words in what Resonant heard of a voice message (hearing.ts wordsText), always last. */
const HEARD_WORDS = /(?:^|\n)Words \([^\n]*?\):[ \t]*([\s\S]*)$/;

/**
 * One of the person's messages as the react tool knows it: what they typed, or for a voice
 * message (which reaches Claude only as what Resonant heard, hearing.ts hearAttachments) the words
 * in it, so "their latest message" can be one, and a quote from it finds it. Empty for what the
 * person didn't send: tool results, Claude Code's own notes, a routine's run, a restart's note.
 */
export function personsMessage(content: unknown): string {
  const typed = promptText(content);
  if (ROUTINE.test(typed) || INTERNAL.test(typed)) return "";
  const voices: string[] = [];
  if (Array.isArray(content) && !content.some((b) => b?.type === "tool_result")) {
    for (const b of content as { type?: string; title?: unknown; source?: { type?: string; data?: unknown } }[]) {
      const data = b?.type === "document" && b.source?.type === "text" && typeof b.source.data === "string" ? b.source.data : "";
      if (!data.startsWith("A voice message")) continue;
      const words = HEARD_WORDS.exec(data)?.[1]?.trim() ?? "";
      // A line per stretch of talk starts with when it starts ("0:12 ..."); the quote is just the words.
      const plain = words === "none made out." ? "" : words.replace(/^\d+:\d\d /gm, "").replace(/\s+/g, " ").trim();
      voices.push(plain ? `(voice message) ${plain}` : "(voice message)");
    }
  }
  const gifs = (Array.isArray(content) ? (content as { type?: string; text?: unknown }[]) : []).flatMap((b) => (b?.type === "text" && typeof b.text === "string" ? splitGifs(b.text).gifs : []));
  return [typed, ...voices, ...gifs.map(gifLabel)].filter(Boolean).join("\n\n");
}

/** The person's messages in a session, oldest first: what they typed or said, not tool results or routines' runs. */
export async function savedPrompts(sessionId: string, cwd?: string | null): Promise<Prompt[]> {
  const all = await getSessionMessages(sessionId, cwd ? { dir: cwd } : undefined).catch(() => []);
  const out: Prompt[] = [];
  for (const m of all) {
    const raw = m as { type?: string; uuid?: string; parent_tool_use_id?: string | null; is_meta?: boolean; isCompactSummary?: boolean; message?: { content?: unknown } };
    if (raw.type !== "user" || raw.parent_tool_use_id || raw.is_meta || raw.isCompactSummary || !raw.uuid) continue;
    const text = personsMessage(raw.message?.content);
    if (text) out.push({ uuid: raw.uuid, text });
  }
  return out;
}

/**
 * The person's messages, oldest first: the ones Claude Code saved, with the ones this process saw
 * go in that aren't saved as messages (one sent while Claude worked is kept as a note on the turn,
 * not as a message of its own) put back where they came. Each goes just after the last saved
 * message the process saw before it, not after everything saved since, so "their latest message"
 * stays the latest.
 */
export function mergePrompts(saved: Prompt[], live: Prompt[]): Prompt[] {
  const at = new Map(saved.map((p, i) => [p.uuid, i]));
  // What goes after each saved message (-1: before them all), in the order it came.
  const after = new Map<number, Prompt[]>();
  let last: number | null = null;
  const pending: Prompt[] = [];
  for (const p of live) {
    const i = at.get(p.uuid);
    if (i !== undefined) {
      // Unsaved ones seen before the first saved one this process saw go just before it.
      if (last === null && pending.length) after.set(i - 1, [...(after.get(i - 1) ?? []), ...pending.splice(0)]);
      last = i;
    } else if (last === null) pending.push(p);
    else after.set(last, [...(after.get(last) ?? []), p]);
  }
  // None of this process's messages are saved yet: they all came after the saved ones.
  const out: Prompt[] = [...(after.get(-1) ?? [])];
  saved.forEach((p, i) => out.push(p, ...(after.get(i) ?? [])));
  out.push(...pending);
  return out;
}

/**
 * Which of the person's messages Claude means: "last" (or nothing), "last-2" for the one
 * before, a message id, or a few words quoted from it. Newest matches win.
 */
export function findPrompt(prompts: Prompt[], which: string | undefined): Prompt | null {
  if (!prompts.length) return null;
  const want = (which ?? "").trim();
  if (!want || /^(last|latest)$/i.test(want)) return prompts[prompts.length - 1];
  const back = /^last-(\d{1,3})$/i.exec(want);
  if (back) return prompts[prompts.length - Number(back[1])] ?? null;
  const byId = prompts.find((p) => p.uuid === want);
  if (byId) return byId;
  const norm = (s: string) => s.toLowerCase().replace(/[\s\p{P}]+/gu, " ").trim();
  const quote = norm(want.replace(/^["“']|["”']$/g, ""));
  if (quote.length < 3) return null;
  for (let i = prompts.length - 1; i >= 0; i--) if (norm(prompts[i].text).includes(quote)) return prompts[i];
  return null;
}

/** A short excerpt of a message, for notes and quotes. */
export function excerpt(text: string, n = 160): string {
  const plain = text.replace(/```[\s\S]*?```/g, " [code] ").replace(/\s+/g, " ").trim();
  return plain.length > n ? plain.slice(0, n - 1) + "…" : plain;
}
