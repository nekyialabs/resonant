import os from "node:os";
import type { Express } from "express";
import { requireAuth } from "./auth.js";
import { clientErrorList, lastCrashInfo, lastStopInfo, logLines, recordClientError, startedAt } from "./diagnostics.js";
import { sessionInfo } from "./sessions.js";
import { runningVersions } from "./versions.js";
import type { CarriedTurn } from "./hub.js";
import type { Runner } from "./runner.js";
import type { RunningTurn } from "./turns.js";

// Settings › Diagnostics: what a person needs to see when something went wrong.
//
//   GET  /api/diagnostics       versions, how the last Resonant stopped, the sessions Claude Code
//                               runs in now, turns the last restart picked up, recent errors
//                               from pages, and the last 500 log lines
//   POST /api/diagnostics/stop  { sessionId }  close one session's Claude Code (it ends its turn)
//   POST /api/client-errors     { where, message, stack?, url? }  a page hit an error

export interface DiagnosticsDeps {
  runners: () => Runner[];
  running: () => RunningTurn[];
  carried: () => CarriedTurn[];
  name: () => string;
}

export function registerDiagnostics(app: Express, deps: DiagnosticsDeps): void {
  app.get("/api/diagnostics", requireAuth, async (_req, res, next) => {
    try {
      const turns = new Map(deps.running().map((t) => [t.sessionId, t]));
      const sessions = await Promise.all(
        deps.runners().map(async (r) => {
          const info = r.sessionId ? await sessionInfo(r.sessionId).catch(() => null) : null;
          return {
            sessionId: r.sessionId,
            title: info ? info.customTitle || info.summary || info.firstPrompt || "Untitled session" : "A new session",
            cwd: r.cwd,
            status: r.status,
            mode: r.mode,
            model: r.settings.model ?? null,
            lastActivity: r.lastActivity,
            turnSince: (r.sessionId && turns.get(r.sessionId)?.since) || null,
            waiting: r.permissions.size,
          };
        }),
      );
      res.json({
        machine: deps.name(),
        hostname: os.hostname(),
        pid: process.pid,
        startedAt,
        now: Date.now(),
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        ...runningVersions(),
        lastStop: lastStopInfo(),
        lastCrash: lastCrashInfo(),
        carried: await Promise.all(
          deps.carried().map(async (c) => {
            const info = await sessionInfo(c.sessionId).catch(() => null);
            return { ...c, title: info ? info.customTitle || info.summary || info.firstPrompt || "Untitled session" : "A session" };
          }),
        ),
        sessions,
        clientErrors: clientErrorList(),
        log: logLines(),
      });
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/diagnostics/stop", requireAuth, async (req, res) => {
    const id = req.body?.sessionId;
    const runner = typeof id === "string" ? deps.runners().find((r) => r.sessionId === id) : undefined;
    if (!runner) {
      res.status(404).json({ error: "That session isn't running here any more." });
      return;
    }
    console.log(`[diagnostics] Stopping Claude Code in ${id} from Settings.`);
    runner.close();
    await Promise.race([runner.closed, new Promise((r) => setTimeout(r, 5000))]);
    res.json({ ok: true });
  });

  app.post("/api/client-errors", requireAuth, (req, res) => {
    recordClientError(req.body);
    res.json({ ok: true });
  });
}
