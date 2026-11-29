import type { Express } from "express";
import { requireAuth } from "./auth.js";
import { search } from "./search.js";
import { isSessionId } from "./sessions.js";
import { sessionUsage, usageOverview } from "./usage.js";

// Usage and search routes. index.ts calls registerExtras(app) before its /api 404 handler.
//
//   GET /api/sessions/:id/usage   token and cost totals for one session
//   GET /api/usage?days=7         totals across sessions changed in the last N days
//   GET /api/search?q=...         full-text search across sessions (&cwd=folder, &limit=N)

export function registerExtras(app: Express): void {
  // The first read of every transcript takes a few seconds; do it in the background
  // shortly after start so the first search and usage view are quick.
  setTimeout(() => {
    void search("\u0000").catch(() => {});
    void usageOverview(Date.now() - 30 * 24 * 60 * 60 * 1000).catch(() => {});
  }, 10_000).unref();

  app.get("/api/sessions/:id/usage", requireAuth, async (req, res, next) => {
    try {
      const id = String(req.params.id);
      const usage = isSessionId(id) ? await sessionUsage(id) : null;
      if (!usage) {
        res.status(404).json({ error: "Unknown session" });
        return;
      }
      res.json({ usage });
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/usage", requireAuth, async (req, res, next) => {
    try {
      const days = Math.min(Math.max(Number(req.query.days) || 7, 1), 365);
      res.json(await usageOverview(Date.now() - days * 24 * 60 * 60 * 1000));
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/search", requireAuth, async (req, res, next) => {
    try {
      const q = typeof req.query.q === "string" ? req.query.q.slice(0, 200) : "";
      const cwd = typeof req.query.cwd === "string" && req.query.cwd ? req.query.cwd : undefined;
      const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
      res.json({ query: q, results: q.trim() ? await search(q, { cwd, limit }) : [] });
    } catch (err) {
      next(err);
    }
  });
}
