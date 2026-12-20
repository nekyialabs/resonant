// Files Claude sent with the send_file or voice_note tool (sent-files.ts). The tool's result ends
// with a line the conversation reads the card from; the file itself is served at /api/sent/<id>/<name>.
//
// Shared with the page (web/src/sentFiles.ts) and the message feed (feed.ts). No Node or browser imports.

import type { ToolItem } from "./transcript-items.js";

const MARK = "[resonant-file] ";
/** What the mark was before v4, in older transcripts. */
const OLD_MARK = "[clod-file] ";
const isMark = (l: string) => l.startsWith(MARK) || l.startsWith(OLD_MARK);

export interface SentRef {
  id: string;
  name: string;
  mime: string;
  bytes: number;
  /** A picture that's already in the page (a data: URL, like one you attached): shown as is. */
  src?: string;
}

/** A finished send_file call that sent a picture. */
export const isSentPicture = (tool: ToolItem) => tool.name === "mcp__resonant__send_file" && kindOf(sentOf(tool)?.mime ?? "") === "image";

export type SentKind = "image" | "audio" | "video" | "pdf" | "text" | "other";

/** The file a finished send_file call sent. Null while it runs, or when it failed. */
export function sentOf(tool: ToolItem): SentRef | null {
  if (!tool.result || tool.result.isError) return null;
  const line = tool.result.text.split("\n").find(isMark);
  if (!line) return null;
  try {
    const f = JSON.parse(line.slice(line.indexOf("] ") + 2)) as Partial<SentRef>;
    if (typeof f.id !== "string" || !/^[a-f0-9]{24}$/.test(f.id) || typeof f.name !== "string") return null;
    return { id: f.id, name: f.name, mime: typeof f.mime === "string" ? f.mime : "application/octet-stream", bytes: Number(f.bytes) || 0 };
  } catch {
    return null;
  }
}

/** The tool's own words, without the line meant for the page. */
export const sentText = (text: string) =>
  text
    .split("\n")
    .filter((l) => !isMark(l))
    .join("\n");

export function kindOf(mime: string): SentKind {
  // Browsers can't draw these pictures, so they're offered like any other file.
  if (/^image\/(png|jpeg|gif|webp|avif|bmp|x-icon|svg\+xml)$/.test(mime)) return "image";
  if (mime.startsWith("audio/") && mime !== "audio/midi" && mime !== "audio/aiff") return "audio";
  if (/^video\/(mp4|webm|quicktime)$/.test(mime)) return "video";
  if (mime === "application/pdf") return "pdf";
  if (/^text\/(plain|csv|markdown)$|^application\/json$/.test(mime)) return "text";
  return "other";
}

/** Where the file is, on the machine whose API is at `base` ("/api" or "/api/m/<id>"). */
export function sentUrl(base: string, f: Pick<SentRef, "id" | "name" | "src">, download = false): string {
  if (f.src) return f.src;
  return `${base}/sent/${f.id}/${encodeURIComponent(f.name)}${download ? "?download=1" : ""}`;
}
