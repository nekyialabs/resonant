import type { Express, NextFunction, Request, Response } from "express";
import { requireAuth } from "./auth.js";
import { checkCron, Invalid, NotFound, type Orchestrator } from "./orchestrator.js";

// Routines, timers and watchers. index.ts calls registerRoutines before its /api 404 handler.
//
//   GET    /api/routines              everything, with next runs, recent runs and presence
//   POST   /api/routines              add one
//   PATCH  /api/routines/:id          change one (any fields; enabled to pause or resume)
//   DELETE /api/routines/:id          remove one
//   POST   /api/routines/:id/run      run one now
//   GET    /api/routines/cron?expr=   check a cron expression and show its next runs

export function registerRoutines(app: Express, orchestrator: Orchestrator): void {
  const handle =
    (fn: (req: Request, res: Response) => unknown | Promise<unknown>) =>
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        await fn(req, res);
      } catch (err) {
        if (err instanceof Invalid) res.status(400).json({ error: err.message });
        else if (err instanceof NotFound) res.status(404).json({ error: err.message });
        else next(err);
      }
    };

  app.get(
    "/api/routines",
    requireAuth,
    handle((_req, res) => res.json(orchestrator.overview())),
  );

  app.get(
    "/api/routines/cron",
    requireAuth,
    handle((req, res) => {
      const expr = typeof req.query.expr === "string" ? req.query.expr.trim().replace(/\s+/g, " ") : "";
      try {
        const next = checkCron(expr, orchestrator.timeZone).map((d) => d.toISOString());
        res.json({ ok: true, next });
      } catch (err) {
        res.json({ ok: false, error: (err as Error).message, next: [] });
      }
    }),
  );

  app.post(
    "/api/routines",
    requireAuth,
    handle((req, res) => res.status(201).json({ routine: orchestrator.create(req.body) })),
  );

  app.patch(
    "/api/routines/:id",
    requireAuth,
    handle((req, res) => res.json({ routine: orchestrator.update(String(req.params.id), req.body) })),
  );

  app.delete(
    "/api/routines/:id",
    requireAuth,
    handle((req, res) => {
      orchestrator.remove(String(req.params.id));
      res.json({ ok: true });
    }),
  );

  app.post(
    "/api/routines/:id/run",
    requireAuth,
    handle(async (req, res) => {
      const run = await orchestrator.runNow(String(req.params.id));
      res.json({ run: run ?? null });
    }),
  );
}
