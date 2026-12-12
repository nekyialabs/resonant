import fs from "node:fs";
import path from "node:path";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { requireAuth } from "./auth.js";
import { isSessionId } from "./sessions.js";
import { queueNote } from "./library.js";
import { agentName } from "./clod-settings.js";
import { BackdropError, MAX_BACKDROP_BYTES, isStrength, parsePosition, type Backdrops } from "./backdrops.js";

// A conversation's background picture, from the page (Session details › Background).
//
//   GET    /api/sessions/:id/backdrop        {backdrop} or {backdrop: null}
//   PUT    /api/sessions/:id/backdrop?name=  the picture's bytes (image/*): set it
//   PATCH  /api/sessions/:id/backdrop        {strength?, position?} faint, soft or clear; {x, y} in percent
//   DELETE /api/sessions/:id/backdrop        take it away
//   GET    /api/backdrops/:file              the picture itself
//
// Every page on the session hears about a change over its socket (hub.ts), and the agent finds
// a note with the person's next message, with the picture's path so it can look at it.

const NOTE = "backdrop";

export function registerBackdrops(app: Express, store: Backdrops): void {
  const raw = express.raw({ type: () => true, limit: MAX_BACKDROP_BYTES + 1024 });
  const handle =
    (fn: (req: Request, res: Response) => Promise<void> | void) =>
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const id = String(req.params.id ?? "");
        if ("id" in req.params && !isSessionId(id)) return void res.status(404).json({ error: "Unknown session" });
        await fn(req, res);
      } catch (err) {
        if (err instanceof BackdropError) res.status(400).json({ error: err.message });
        else next(err);
      }
    };

  app.get("/api/sessions/:id/backdrop", requireAuth, handle((req, res) => void res.json({ backdrop: store.get(String(req.params.id)) })));

  app.put(
    "/api/sessions/:id/backdrop",
    requireAuth,
    raw,
    handle(async (req, res) => {
      const id = String(req.params.id);
      const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const strength = isStrength(req.query.strength) ? req.query.strength : undefined;
      const b = await store.fromBytes(id, bytes, String(req.headers["content-type"] ?? ""), String(req.query.name ?? "picture"), strength);
      const where = path.join(store.filesDir, b.file);
      await queueNote(
        id,
        `Told ${agentName()} you set a background picture`,
        `The person set a picture as this conversation's background in Resonant (${b.name}; you can look at it: ${where}). It shows behind the chat, softened. You can change it, soften it or take it away with mcp__resonant__background, but it's theirs: only if they'd like that.`,
        NOTE,
      );
      res.json({ backdrop: b });
    }),
  );

  app.patch(
    "/api/sessions/:id/backdrop",
    requireAuth,
    handle((req, res) => {
      const id = String(req.params.id);
      const strength = req.body?.strength;
      const position = req.body?.position === undefined ? undefined : parsePosition(req.body.position);
      if (strength !== undefined && !isStrength(strength)) return void res.status(400).json({ error: "How strongly? faint, soft or clear." });
      if (position === null) return void res.status(400).json({ error: "Where? x and y in percent." });
      if (strength === undefined && position === undefined) return void res.status(400).json({ error: "Nothing to change." });
      if (!store.get(id)) return void res.status(404).json({ error: "This conversation has no background picture." });
      if (strength) store.setStrength(id, strength);
      if (position) store.setPosition(id, position);
      res.json({ backdrop: store.get(id) });
    }),
  );

  app.delete(
    "/api/sessions/:id/backdrop",
    requireAuth,
    handle(async (req, res) => {
      const id = String(req.params.id);
      // Replaces a note about setting it that hasn't gone yet.
      if (store.clear(id)) await queueNote(id, `Told ${agentName()} you took the background away`, "The person took this conversation's background picture away.", NOTE);
      res.json({ backdrop: null });
    }),
  );

  app.get(
    "/api/backdrops/:file",
    requireAuth,
    handle((req, res) => {
      const file = String(req.params.file);
      const p = store.filePath(file);
      const mime = store.mimeOf(file);
      if (!p || !mime) return void res.status(404).json({ error: "No such picture" });
      res.setHeader("Content-Type", mime);
      res.setHeader("Content-Length", String(fs.statSync(p).size));
      // A file's id is new for every picture, so it never changes under the same address.
      res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
      fs.createReadStream(p).pipe(res);
    }),
  );
}
