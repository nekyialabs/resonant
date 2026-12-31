import path from "node:path";
import express, { type Express, type Request, type Response } from "express";
import { requireAuth } from "./auth.js";
import { cloudVoice, MAX_SAMPLE_BYTES, type CloudVoice, type CloudVoiceInfo } from "./cloud-voice.js";
import { speaking as thisSpeaking, type Speaking } from "./speak.js";

// Settings › Hearing (Keys, Heard by, API only): the person's OpenRouter key, which voice jobs go to the cloud, and
// "API only", which sends all of them there at once (and back again).
//
//   GET    /api/cloud-voice          the settings, this month's use and the models offered (never the key)
//   PATCH  /api/cloud-voice          { key?, words?, listening?, songs?, speaking?, hereToo?, capUsd?, apiOnly? }
//   POST   /api/cloud-voice/test     is the key good? (no audio is sent)
//   POST   /api/cloud-voice/sample   the audio as the body, ?name=&transcript=  a voice to copy, for models that clone
//   DELETE /api/cloud-voice/sample   forget it
//
// "apiOnly": true switches writing down and listening to the cloud, and Speaking to Cloud unless it
// already uses an API (ElevenLabs), remembering the choice before; false switches the cloud jobs
// off and puts Speaking back.

export function cloudVoiceInfo(cloud: CloudVoice, speaking: Speaking): CloudVoiceInfo {
  const choice = speaking.info().choice;
  return { ...cloud.info(), apiOnly: cloud.apiOnly(choice), speakingChoice: choice };
}

/**
 * Everything through APIs, or back to how it was. Writing down and listening go to the cloud.
 * Speaking stays as it is when it already uses an API (ElevenLabs with a key and a voice, or
 * Cloud); otherwise it moves to Cloud, and switching off puts it back.
 */
export function setApiOnly(on: boolean, cloud: CloudVoice, speaking: Speaking): void {
  const now = speaking.info();
  const elevenReady = now.choice === "elevenlabs" && now.elevenlabs.hasKey && Boolean(now.elevenlabs.voiceId);
  if (on) {
    if (!cloud.settings.key) throw new Error("Add an OpenRouter key first.");
    if (now.choice === "cloud") cloud.setAll(true);
    else if (elevenReady) cloud.setAll(true, null);
    else {
      cloud.setAll(true, now.choice);
      speaking.update({ choice: "cloud" });
    }
  } else {
    const before = cloud.settings.speakingBefore;
    cloud.setAll(false, null);
    if (now.choice === "cloud" && before) speaking.update({ choice: before === "cloud" ? "voice-server" : before });
  }
}

export function registerCloudVoice(app: Express, opts: { cloud?: CloudVoice; speaking?: Speaking } = {}): void {
  const cloud = opts.cloud ?? cloudVoice;
  const speaking = () => opts.speaking ?? thisSpeaking;
  const info = () => cloudVoiceInfo(cloud, speaking());
  const fail = (res: Response, e: unknown) => res.status(400).json({ error: (e as Error).message || "That didn't work." });

  app.get("/api/cloud-voice", requireAuth, (_req: Request, res: Response) => {
    res.json(info());
  });

  app.patch("/api/cloud-voice", requireAuth, (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Parameters<CloudVoice["update"]>[0] & { apiOnly?: unknown };
    try {
      const { apiOnly, ...rest } = body;
      if (Object.keys(rest).length) cloud.update(rest);
      if (apiOnly !== undefined) {
        if (typeof apiOnly !== "boolean") throw new Error("apiOnly is true or false");
        setApiOnly(apiOnly, cloud, speaking());
      }
      res.json(info());
    } catch (e) {
      fail(res, e);
    }
  });

  app.post("/api/cloud-voice/test", requireAuth, async (_req: Request, res: Response) => {
    res.json({ ...(await cloud.test()), info: info() });
  });

  // The audio itself is the body (audio/wav, audio/mpeg...); ?name= gives its file name, ?transcript= what it says.
  const raw = express.raw({ type: () => true, limit: MAX_SAMPLE_BYTES + 1024 });
  app.post("/api/cloud-voice/sample", requireAuth, raw, (req: Request, res: Response) => {
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const name = typeof req.query.name === "string" ? req.query.name : "";
    const transcript = typeof req.query.transcript === "string" ? req.query.transcript : "";
    try {
      cloud.setSample(body, path.extname(name), transcript);
      res.json(info());
    } catch (e) {
      fail(res, e);
    }
  });

  app.delete("/api/cloud-voice/sample", requireAuth, (_req: Request, res: Response) => {
    cloud.clearSample();
    res.json(info());
  });
}
