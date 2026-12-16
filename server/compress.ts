import zlib from "node:zlib";
import compression from "compression";
import type { Request, Response } from "express";

// Answers are sent packed (gzip, or brotli where the browser takes it) when they are text:
// the session list, a conversation's messages, the page's scripts and styles. A long
// conversation's messages are megabytes of JSON, which pack to a fraction of that; on a phone
// over the internet, or relayed through another machine, that is most of the wait.
//
// Left as they are: files Claude sent and voice notes (the page asks for byte ranges to play
// and seek them, and the relay passes their length on), anything asked for in ranges, pictures,
// audio and video, and answers that stream as they go.

/** Paths whose answers are never packed, here or relayed from another machine. */
const AS_IS = /^\/api\/(?:m\/[^/]+\/)?(?:sent|chat-audio)(?:\/|$)/;

export function shouldPack(req: Request, res: Response): boolean {
  if (AS_IS.test(req.path)) return false;
  if (req.headers.range) return false;
  if (/^text\/event-stream/i.test(String(res.getHeader("Content-Type") ?? ""))) return false;
  return compression.filter(req, res);
}

/** Packs text answers over 1 KB. Brotli at a quick level, so packing costs less time than it saves. */
export const compressText = () =>
  compression({
    filter: shouldPack,
    threshold: 1024,
    brotli: { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } },
  });
