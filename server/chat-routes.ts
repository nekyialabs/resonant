import type { Express } from "express";
import { requireAuth } from "./auth.js";
import { isSessionId, sessionInfo } from "./sessions.js";
import { cleanEmoji, excerpt, MESSAGE_ID, sessionReactions, setReaction } from "./reactions.js";
import { dropNote, keepReply, queueNote, syncSession } from "./library.js";
import { storedContext } from "./context.js";
import type { Hub } from "./hub.js";
import { agentName } from "./clod-settings.js";

// Routes for the conversation's extras: reactions, the context gauge, and keeping a reply.
//
//   GET    /api/sessions/:id/reactions             every reaction in the session, by message uuid
//   POST   /api/sessions/:id/reactions             {uuid, emoji, on?, text?} the person reacts to a reply
//   GET    /api/sessions/:id/context               how full the context window was after the last turn
//   POST   /api/sessions/:id/artifacts/from-reply  {uuid, text} keep one of Claude's replies as a document

export function registerChat(app: Express, hub: Hub): void {
  app.get("/api/sessions/:id/reactions", requireAuth, async (req, res, next) => {
    try {
      const id = String(req.params.id);
      if (!isSessionId(id)) return void res.status(404).json({ error: "Unknown session" });
      res.json({ reactions: await sessionReactions(id) });
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/sessions/:id/reactions", requireAuth, async (req, res, next) => {
    try {
      const id = String(req.params.id);
      const uuid = req.body?.uuid;
      const emoji = cleanEmoji(req.body?.emoji);
      if (!isSessionId(id) || typeof uuid !== "string" || !MESSAGE_ID.test(uuid)) return void res.status(400).json({ error: "Which message?" });
      if (!emoji) return void res.status(400).json({ error: "That isn't an emoji." });
      const on = typeof req.body?.on === "boolean" ? req.body.on : undefined;
      const r = await setReaction(id, uuid, "you", emoji, on);
      if (r.changed) {
        // Claude hears about it with the next message: one note per reply, saying where it stands now.
        const key = `reaction:${uuid}`;
        const mine = r.reactions.you ?? [];
        const quote = typeof req.body?.text === "string" ? excerpt(req.body.text, 160) : "";
        if (mine.length) {
          await queueNote(id, "", `The person reacted ${mine.join(" ")} to your message (id ${uuid})${quote ? `: "${quote}"` : ""}.`, key, `${mine.join(" ")} on ${quote ? `"${excerpt(quote, 60)}"` : "your message"}`);
        } else {
          await dropNote(id, key);
        }
        hub.publishTo(id, { type: "reactions", sessionId: id, uuid, reactions: r.reactions });
      }
      res.json({ reactions: r.reactions });
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/sessions/:id/context", requireAuth, async (req, res, next) => {
    try {
      const id = String(req.params.id);
      if (!isSessionId(id)) return void res.status(404).json({ error: "Unknown session" });
      res.json({ context: hub.registry.get(id)?.context ?? (await storedContext(id)) });
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/sessions/:id/artifacts/from-reply", requireAuth, async (req, res, next) => {
    try {
      const id = String(req.params.id);
      const uuid = req.body?.uuid;
      const text = req.body?.text;
      if (!isSessionId(id) || typeof uuid !== "string" || !MESSAGE_ID.test(uuid)) return void res.status(400).json({ error: "Which reply?" });
      if (typeof text !== "string" || !text.trim()) return void res.status(400).json({ error: "That reply is empty." });
      if (text.length > 500_000) return void res.status(413).json({ error: "That reply is too long to keep." });
      const info = await sessionInfo(id).catch(() => undefined);
      await syncSession(id);
      const artifact = await keepReply(id, uuid, text, info?.cwd ?? null);
      await queueNote(
        id,
        `Told ${agentName()} you kept "${artifact.versions[0].title}"`,
        `The person kept your message ${uuid} as a document in Resonant (artifact id ${artifact.id}), so it opens beside the chat with versions. To make a new version, call the artifact tool with mode "keep", type "markdown" and id "${artifact.id}".`,
        `artifact:${artifact.id}`,
      );
      res.json({ artifact });
    } catch (err) {
      next(err);
    }
  });
}
