import fs from "node:fs";
import path from "node:path";
import type { Express, Request, Response } from "express";
import { requireAuth } from "./auth.js";
import { config } from "./config.js";

// The person's KLIPY key (Settings › General › GIFs), in data/gifs.json.
//
//   GET   /api/gifs          { key }   null when there's none
//   PUT   /api/gifs          { key }   "" forgets it
//
// Unlike the other keys, the page does get this one: KLIPY searches have to come from the page
// itself, and the key is part of their address. It can search for GIFs and nothing else, and only
// a signed-in page is given it.

const KEY = /^[\w-]{8,200}$/;
const defaultFile = () => path.join(config.dataDir, "gifs.json");

export function gifKey(file = defaultFile()): string | null {
  try {
    const { key } = JSON.parse(fs.readFileSync(file, "utf8")) as { key?: unknown };
    return typeof key === "string" && KEY.test(key) ? key : null;
  } catch {
    return null;
  }
}

export function setGifKey(raw: unknown, file = defaultFile()): string | null {
  if (typeof raw !== "string") throw new Error("Paste the key as text.");
  const key = raw.trim();
  if (key && !KEY.test(key)) throw new Error("That doesn't look like a KLIPY key. Copy it again from the KLIPY Partner Panel, under API Keys.");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ key }, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  return key || null;
}

export function registerGifs(app: Express, file?: string): void {
  app.get("/api/gifs", requireAuth, (_req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ key: gifKey(file) });
  });
  app.put("/api/gifs", requireAuth, (req: Request, res: Response) => {
    try {
      res.json({ key: setGifKey((req.body as { key?: unknown } | undefined)?.key, file) });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });
}
