import type { Attachment, ReplyTo } from "./protocol.js";
import { agentName } from "./clod-settings.js";
import { cleanGif, gifTag } from "./gif-ref.js";
export type { ReplyTo };

// What a person sends: their words plus any files, turned into the content of one user message.

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
/** The API takes images up to 5 MB and PDFs up to 32 MB; stay under both. */
const MAX_IMAGE = 5 * 1024 * 1024;
const MAX_PDF = 20 * 1024 * 1024;
const MAX_TEXT = 512 * 1024;
/** Audio isn't sent to Claude; Resonant listens to it here and sends what it heard. */
const MAX_AUDIO = 15 * 1024 * 1024;
const MAX_TOTAL = 24 * 1024 * 1024;
export const MAX_FILES = 10;

/** Bytes in a base64 string. */
const decodedSize = (b64: string) => Math.floor((b64.length * 3) / 4) - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);

/** Check the files a page sent. Throws a message for the person when one can't go. */
export function cleanAttachments(raw: unknown): Attachment[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new Error("Bad attachments");
  if (raw.length > MAX_FILES) throw new Error(`Attach up to ${MAX_FILES} files at a time.`);
  let total = 0;
  return raw.map((a: unknown) => {
    const { kind, name, mediaType, data, voice, seconds, ranFor, micEnded, rescued } = (a ?? {}) as Record<string, unknown>;
    if (typeof data !== "string" || typeof mediaType !== "string") throw new Error("Bad attachment");
    const label = typeof name === "string" && name.trim() ? name.trim().slice(0, 200) : "file";
    let size: number;
    if (kind === "image") {
      if (!IMAGE_TYPES.has(mediaType)) throw new Error(`${label}: ${agentName()} reads PNG, JPEG, GIF and WebP images.`);
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw new Error(`${label}: the image didn't arrive whole.`);
      size = decodedSize(data);
      if (size > MAX_IMAGE) throw new Error(`${label} is over 5 MB, the most ${agentName()} takes for an image.`);
    } else if (kind === "pdf") {
      if (mediaType !== "application/pdf") throw new Error(`${label}: not a PDF.`);
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw new Error(`${label}: the PDF didn't arrive whole.`);
      size = decodedSize(data);
      if (size > MAX_PDF) throw new Error(`${label} is over 20 MB.`);
    } else if (kind === "audio") {
      if (!/^(audio|video)\/[\w.+-]+$/i.test(mediaType)) throw new Error(`${label}: not an audio file.`);
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw new Error(`${label}: the audio didn't arrive whole.`);
      size = decodedSize(data);
      if (size > MAX_AUDIO) throw new Error(`${label} is over 15 MB. Save it in the project and ask Claude to listen to it there.`);
    } else if (kind === "text") {
      size = Buffer.byteLength(data);
      if (size > MAX_TEXT) throw new Error(`${label} is over 512 KB. Mention it with @ instead, so ${agentName()} reads it from disk.`);
    } else if (kind === "gif") {
      const gif = gifIn(data);
      if (!gif) throw new Error("That GIF can't be sent. Pick it again.");
      return { kind, name: gif.title, mediaType: "image/gif", data: JSON.stringify(gif) };
    } else {
      throw new Error(`${label}: ${agentName()} can't read this kind of file.`);
    }
    total += size;
    if (total > MAX_TOTAL) throw new Error("These files are over 24 MB together. Send fewer at a time.");
    const out: Attachment = { kind, name: label, mediaType: kind === "text" ? "text/plain" : mediaType, data };
    if (kind === "audio" && voice === true) {
      out.voice = true;
      const length = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(Math.round(v * 10) / 10, 3600) : undefined);
      if (length(seconds)) out.seconds = length(seconds);
      if (length(ranFor)) out.ranFor = length(ranFor);
      if (micEnded === true) out.micEnded = true;
      if (length(rescued) !== undefined) out.rescued = length(rescued);
    }
    return out;
  });
}

/** The GIF in an attachment of kind "gif". */
function gifIn(data: string) {
  try {
    return cleanGif(JSON.parse(data));
  } catch {
    return null;
  }
}

/** Content blocks the Messages API takes in a user message. */
export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; source: { type: "base64"; media_type: string; data: string } }
  | { type: "document"; source: { type: "base64"; media_type: "application/pdf"; data: string } | { type: "text"; media_type: "text/plain"; data: string }; title?: string };

/**
 * The prompt as Claude Code takes it. Plain text stays a string, so "/" commands and
 * @file mentions work as in the terminal; files make it a list of blocks, words first.
 */
export function toContent(text: string, files: Attachment[]): string | ContentBlock[] {
  if (!files.length) return text;
  const blocks: ContentBlock[] = [];
  if (text.trim()) blocks.push({ type: "text", text });
  for (const f of files) {
    if (f.kind === "image") blocks.push({ type: "image", source: { type: "base64", media_type: f.mediaType, data: f.data } });
    else if (f.kind === "pdf") blocks.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: f.data }, title: f.name });
    else if (f.kind === "text") blocks.push({ type: "document", source: { type: "text", media_type: "text/plain", data: f.data }, title: f.name });
    else if (f.kind === "gif") {
      const gif = gifIn(f.data);
      if (gif) blocks.push({ type: "text", text: gifTag(gif) });
    }
    // Audio is turned into text (what Resonant heard) before it gets here; anything left is dropped.
  }
  return blocks;
}

/**
 * Put side panel notes ahead of a prompt. A "/" command must stay first to run, so its notes
 * go as a message of their own just before it, which Claude Code merges into the command's turn.
 */
export function withNotes(notes: string, content: string | ContentBlock[]): { before: string | null; content: string | ContentBlock[] } {
  if (!notes) return { before: null, content };
  const first = typeof content === "string" ? content : content[0]?.type === "text" ? content[0].text : "";
  if (first.trimStart().startsWith("/")) return { before: notes.trimEnd(), content };
  if (typeof content === "string") return { before: null, content: notes + content };
  if (content[0]?.type === "text") return { before: null, content: [{ type: "text", text: notes + content[0].text }, ...content.slice(1)] };
  return { before: null, content: [{ type: "text", text: notes.trimEnd() }, ...content] };
}

/**
 * Put a note ahead of a prompt as a text block of its own (the Keep line, keep-note.ts). Claude Code
 * names a session from its prompts, passing over any text that opens with a tag, so a block of its
 * own leaves the person's words to name it. A "/" command must stay first, so there the note joins
 * the message that goes just before it.
 */
export function withNoteBlock(note: string, prompt: { before: string | null; content: string | ContentBlock[] }): { before: string | null; content: string | ContentBlock[] } {
  if (!note) return prompt;
  const { before, content } = prompt;
  const first = typeof content === "string" ? content : content[0]?.type === "text" ? content[0].text : "";
  if (first.trimStart().startsWith("/")) return { before: [note.trimEnd(), before].filter(Boolean).join("\n\n"), content };
  const blocks: ContentBlock[] = typeof content === "string" ? [{ type: "text", text: content }] : content;
  return { before, content: [{ type: "text", text: note.trimEnd() }, ...blocks] };
}

const esc = (s: string) => s.replace(/[&"<>]/g, (c) => ({ "&": "&amp;", '"': "&quot;", "<": "&lt;", ">": "&gt;" })[c] ?? c);

/** Checks a reply-to the page sent. */
export function cleanReplyTo(raw: unknown): ReplyTo | undefined {
  const r = raw as Partial<ReplyTo> | null | undefined;
  if (!r || typeof r.uuid !== "string" || !/^[\w-]{1,80}$/.test(r.uuid)) return undefined;
  const text = typeof r.text === "string" ? r.text.replace(/\s+/g, " ").trim().slice(0, 300) : "";
  return { uuid: r.uuid, role: r.role === "user" ? "user" : "assistant", text, ...(r.part === true && text ? { part: true } : {}) };
}

/**
 * Mark a prompt as a reply to an earlier message, the way a chat app quotes it. Claude reads
 * <resonant-reply to="id" of="your message">quote</resonant-reply> (or of="their message" for one of the
 * person's own; "part of your message" when they selected those words in it); the page shows the
 * quote above the person's message. A "/" command stays as it is, since it must come first to run.
 */
export function withReply(content: string | ContentBlock[], reply: ReplyTo | undefined): string | ContentBlock[] {
  if (!reply) return content;
  const first = typeof content === "string" ? content : content[0]?.type === "text" ? content[0].text : "";
  if (first.trimStart().startsWith("/")) return content;
  const of = (reply.part ? "part of " : "") + (reply.role === "user" ? "their message" : "your message");
  const tag = `<resonant-reply to="${esc(reply.uuid)}" of="${of}">${esc(reply.text)}</resonant-reply>\n`;
  if (typeof content === "string") return tag + content;
  if (content[0]?.type === "text") return [{ type: "text", text: tag + content[0].text }, ...content.slice(1)];
  return [{ type: "text", text: tag.trimEnd() }, ...content];
}
