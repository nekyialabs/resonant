import path from "node:path";
import type { Express, Request, Response } from "express";
import { requireAuth } from "./auth.js";
import { config } from "./config.js";
import { VoiceServer } from "./listen/remote.js";
import { localName } from "./machines.js";
import type { VoiceServerInfo } from "./protocol.js";

// Settings › Hearing › Voice server: connect this machine to a Resonant Voice (a voice server on
// a machine with a graphics card) by pasting the link its page gives, see how it's doing, test
// it, switch it off for a while, or disconnect.
//
//   GET    /api/voice-server           what's connected and how it was last found (?check=1 asks it now)
//   POST   /api/voice-server/connect   { link }  trade a connect link for a key, and keep it
//   PATCH  /api/voice-server           { on }    hear on it when it's on, or not
//   POST   /api/voice-server/test      a check and a short test sound, timed
//   DELETE /api/voice-server           forget the key here, and ask the voice server to drop it
//
// The key stays in data/voice-server.json on this machine; the page never sees it.

/** The one connection this machine has (none until a link is pasted). */
export const voiceServer = new VoiceServer(path.join(config.dataDir, "voice-server.json"));

export function voiceServerInfo(v: VoiceServer = voiceServer): VoiceServerInfo {
  const c = v.connection;
  if (!c) return { connected: false };
  const last = v.last;
  const status: VoiceServerInfo["status"] = last
    ? last.state === "on"
      ? { state: "on", jobs: last.jobs, card: last.card, at: last.at }
      : last.state === "paused"
        ? { state: "paused", at: last.at }
        : { state: last.state, why: last.why, at: last.at }
    : null;
  return { connected: true, ...c, status };
}

export function registerVoiceServer(app: Express, v: VoiceServer = voiceServer): void {
  const fail = (res: Response, e: unknown) => res.status(400).json({ error: (e as Error).message || "That didn't work." });

  app.get("/api/voice-server", requireAuth, async (req: Request, res: Response) => {
    if (v.connection && (req.query.check === "1" || !v.last)) await v.check(req.query.check === "1");
    res.json(voiceServerInfo(v));
  });

  app.post("/api/voice-server/connect", requireAuth, async (req: Request, res: Response) => {
    const link = (req.body as { link?: unknown } | undefined)?.link;
    if (typeof link !== "string" || !link.trim()) return void res.status(400).json({ error: "Paste the connect link from the voice server's page." });
    try {
      await v.connect(link, localName());
      res.json(voiceServerInfo(v));
    } catch (e) {
      fail(res, e);
    }
  });

  app.patch("/api/voice-server", requireAuth, (req: Request, res: Response) => {
    const on = (req.body as { on?: unknown } | undefined)?.on;
    if (typeof on !== "boolean") return void res.status(400).json({ error: "on is true or false" });
    try {
      v.setOn(on);
      res.json(voiceServerInfo(v));
    } catch (e) {
      fail(res, e);
    }
  });

  app.post("/api/voice-server/test", requireAuth, async (_req: Request, res: Response) => {
    const result = await v.test();
    res.json({ ...result, info: voiceServerInfo(v) });
  });

  app.delete("/api/voice-server", requireAuth, async (_req: Request, res: Response) => {
    await v.disconnect();
    res.json(voiceServerInfo(v));
  });
}
