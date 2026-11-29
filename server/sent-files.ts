import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import type { Express, Response } from "express";
import { requireAuth } from "./auth.js";
import { config } from "./config.js";

// Files Claude sends the person with the send_file tool (server/artifacts.ts): a PDF, a picture,
// a zip, a song. Resonant copies the file into data/sent-files/<id>/ the moment Claude sends it, so
// the card in the conversation keeps working when the original is moved, changed or deleted,
// and only files Claude chose to send can ever be served. The id is random and unguessable,
// and every route still needs the person signed in.
//
//   GET /api/sent/:id/:name?            the file, inline (pictures, audio, video and PDFs open in place)
//   GET /api/sent/:id/:name?download=1  the same file as a download
//
// The name on the end only makes saved files keep their name; the id alone picks the file.

/** A file a little bigger than a long voice memo or a short video. */
export const MAX_SENT_BYTES = 100 * 1024 * 1024;
const ID = /^[a-f0-9]{24}$/;

export interface SentFile {
  id: string;
  /** The name the person sees and saves it as. */
  name: string;
  mime: string;
  bytes: number;
  /** Where it was on this computer when Claude sent it. */
  from: string;
  sessionId: string | null;
  sentAt: string;
}

const MIME: Record<string, string> = {
  // pictures
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
  ".avif": "image/avif", ".heic": "image/heic", ".heif": "image/heif", ".bmp": "image/bmp", ".ico": "image/x-icon",
  ".svg": "image/svg+xml", ".tif": "image/tiff", ".tiff": "image/tiff",
  // sound
  ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".wav": "audio/wav", ".ogg": "audio/ogg",
  ".oga": "audio/ogg", ".opus": "audio/ogg", ".flac": "audio/flac", ".weba": "audio/webm", ".aif": "audio/aiff", ".aiff": "audio/aiff",
  ".mid": "audio/midi", ".midi": "audio/midi",
  // video
  ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".mkv": "video/x-matroska",
  // documents
  ".pdf": "application/pdf", ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint", ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".odt": "application/vnd.oasis.opendocument.text", ".ods": "application/vnd.oasis.opendocument.spreadsheet",
  ".rtf": "application/rtf", ".epub": "application/epub+zip", ".pages": "application/vnd.apple.pages",
  ".key": "application/vnd.apple.keynote", ".numbers": "application/vnd.apple.numbers",
  // text
  ".txt": "text/plain", ".md": "text/markdown", ".csv": "text/csv", ".tsv": "text/tab-separated-values", ".json": "application/json",
  ".log": "text/plain", ".html": "text/html", ".htm": "text/html", ".xml": "application/xml", ".yaml": "text/yaml", ".yml": "text/yaml",
  ".ics": "text/calendar", ".vcf": "text/vcard", ".srt": "text/plain", ".vtt": "text/vtt",
  // archives and fonts
  ".zip": "application/zip", ".gz": "application/gzip", ".tgz": "application/gzip", ".tar": "application/x-tar",
  ".7z": "application/x-7z-compressed", ".rar": "application/vnd.rar",
  ".ttf": "font/ttf", ".otf": "font/otf", ".woff": "font/woff", ".woff2": "font/woff2",
};

/** What kind of file a name looks like. Unknown kinds are plain bytes, offered as a download. */
export function mimeOf(name: string): string {
  return MIME[path.extname(name).toLowerCase()] ?? "application/octet-stream";
}

export class SendError extends Error {}

const dirOf = (root: string, id: string) => path.join(root, id);
const defaultRoot = () => path.join(config.dataDir, "sent-files");

/**
 * Copies a file on this computer into the sent store and returns what the page needs to show
 * it. `file` is absolute, starts with ~, or is relative to the session's folder.
 */
export async function sendFile(
  input: { path: string; name?: string; sessionId?: string | null; cwd?: string | null },
  root: string = defaultRoot(),
): Promise<SentFile> {
  const raw = input.path.trim();
  if (!raw) throw new SendError("Which file? Give its path.");
  const expanded = raw === "~" || /^~[/\\]/.test(raw) ? path.join(os.homedir(), raw.slice(1)) : raw;
  const full = path.resolve(input.cwd || os.homedir(), expanded);
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(full);
  } catch {
    throw new SendError(`There's no file at ${full}.`);
  }
  if (stat.isDirectory()) throw new SendError(`${full} is a folder. Zip it first, then send the zip.`);
  if (!stat.isFile()) throw new SendError(`${full} isn't a regular file.`);
  if (stat.size > MAX_SENT_BYTES) throw new SendError(`${path.basename(full)} is ${formatBytes(stat.size)}. Files can be at most ${formatBytes(MAX_SENT_BYTES)}.`);
  if (stat.size === 0) throw new SendError(`${path.basename(full)} is empty.`);

  const name = cleanName(input.name) || cleanName(path.basename(full)) || "file";
  // The kind comes from the name the person sees, falling back to the original's.
  const mime = mimeOf(name) !== "application/octet-stream" ? mimeOf(name) : mimeOf(full);
  const id = randomBytes(12).toString("hex");
  const dir = dirOf(root, id);
  await fs.promises.mkdir(dir, { recursive: true });
  try {
    await fs.promises.copyFile(full, path.join(dir, "data"));
    const sent: SentFile = { id, name, mime, bytes: stat.size, from: full, sessionId: input.sessionId ?? null, sentAt: new Date().toISOString() };
    await fs.promises.writeFile(path.join(dir, "meta.json"), JSON.stringify(sent, null, 2));
    return sent;
  } catch (err) {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
    throw new SendError(`Couldn't copy ${path.basename(full)}: ${(err as Error).message}`);
  }
}

export async function sentInfo(id: string, root: string = defaultRoot()): Promise<SentFile | null> {
  if (!ID.test(id)) return null;
  try {
    return JSON.parse(await fs.promises.readFile(path.join(dirOf(root, id), "meta.json"), "utf8")) as SentFile;
  } catch {
    return null;
  }
}

/** A file name safe to show and to save as: no folders, no control characters. */
export function cleanName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return path
    .basename(raw.replace(/\\/g, "/"))
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "")
    .trim()
    .slice(0, 160);
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

/** What the tool says back. The last line is for the page, which draws the card from it. */
export function sentResultText(f: SentFile): string {
  return `Sent ${f.name} (${formatBytes(f.bytes)}) to the person. They see it as a card in the conversation and can open or download it.\n${SENT_MARK}${JSON.stringify({ id: f.id, name: f.name, mime: f.mime, bytes: f.bytes })}`;
}
export const SENT_MARK = "[resonant-file] ";

/** Kinds a browser shows safely in place. Anything else is served, but as a download only. */
const INLINE = /^(image\/(png|jpeg|gif|webp|avif|bmp|x-icon|svg\+xml)|audio\/|video\/|application\/pdf$|text\/plain$|text\/csv$|text\/markdown$|application\/json$)/;

export function registerSentFiles(app: Express, root: string = defaultRoot()): void {
  app.get(["/api/sent/:id", "/api/sent/:id/:name"], requireAuth, async (req, res, next) => {
    try {
      const f = await sentInfo(String(req.params.id), root);
      if (!f) {
        res.status(404).json({ error: "That file isn't here any more." });
        return;
      }
      serveSent(res, path.join(dirOf(root, f.id), "data"), f, req.query.download === "1" || !INLINE.test(f.mime));
    } catch (err) {
      next(err);
    }
  });
}

function serveSent(res: Response, file: string, f: SentFile, download: boolean): void {
  // Text shows as text, never as a page; and nothing served here may run script as Resonant.
  const type = /^text\/|^application\/json$/.test(f.mime) ? `${f.mime === "text/html" ? "text/plain" : f.mime}; charset=utf-8` : f.mime;
  res.setHeader("Content-Type", type);
  res.setHeader("X-Content-Type-Options", "nosniff");
  // Chrome's PDF viewer won't draw in a sandboxed page, and a PDF can't reach this page's
  // script anyway, so PDFs are the one kind served without the sandbox.
  // The viewer shows a PDF in a frame on Resonant's own page, so PDFs may be framed by Resonant alone.
  if (f.mime !== "application/pdf") res.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox");
  else res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Content-Disposition", disposition(download ? "attachment" : "inline", f.name));
  // The bytes behind an id never change.
  res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
  // sendFile answers Range requests, which Safari needs to play audio and video.
  res.sendFile(file, { dotfiles: "allow", acceptRanges: true, lastModified: true, etag: true }, (err) => {
    if (err && !res.headersSent) res.status(404).json({ error: "That file isn't here any more." });
  });
}

function disposition(kind: "inline" | "attachment", name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/**
 * Audio sent in chat (a voice message or an audio file), as Resonant saved it for listening
 * (server/hearing.ts hearAttachments): data/chat-audio/<12 random characters><.ext>. The
 * conversation plays it back from here. Only names Resonant makes are served.
 *
 *   GET /api/chat-audio/:file
 */
const CHAT_AUDIO = /^[0-9a-f-]{12}(\.[a-z0-9]{1,5})?$/;
const CHAT_AUDIO_MIME: Record<string, string> = { ".webm": "audio/webm", ".mp4": "audio/mp4", ".mov": "video/quicktime" };

export function registerChatAudio(app: Express, dir: string = path.join(config.dataDir, "chat-audio")): void {
  app.get("/api/chat-audio/:file", requireAuth, (req, res) => {
    const name = String(req.params.file);
    if (!CHAT_AUDIO.test(name)) {
      res.status(404).json({ error: "That recording isn't here." });
      return;
    }
    const ext = path.extname(name).toLowerCase();
    const mime = CHAT_AUDIO_MIME[ext] ?? MIME[ext] ?? "application/octet-stream";
    res.setHeader("Content-Type", mime);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; media-src 'self'; sandbox");
    res.setHeader("Content-Disposition", disposition("inline", name));
    res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
    // Range requests: Safari won't play audio without them.
    res.sendFile(path.join(dir, name), { acceptRanges: true, lastModified: true, etag: true }, (err) => {
      if (err && !res.headersSent) res.status(404).json({ error: "That recording isn't here any more." });
    });
  });
}
