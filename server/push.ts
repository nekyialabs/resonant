import fs from "node:fs";
import path from "node:path";
import type { Express } from "express";
import webpush, { type PushSubscription } from "web-push";
import { config } from "./config.js";
import { requireAuth } from "./auth.js";
import { sessionInfo } from "./sessions.js";
import type { ServerMessage } from "./protocol.js";

// Web push: a phone or browser that turned notifications on gets one when a session needs
// approval, finishes a turn, or stops with an error, even with Clod closed. The service
// worker (web/public/sw.js) skips it when that device already has the session on screen.
//
// Keys and subscriptions live in the data folder. The keys are made on first run; changing
// them would silently cut off every device, so they are never rotated automatically.

const keysFile = path.join(config.dataDir, "vapid.json");
const subsFile = path.join(config.dataDir, "push-subscriptions.json");
// Push services ask senders for a contact. A project URL keeps personal details out of it.
const CONTACT = process.env.CLOD_PUSH_CONTACT || "https://github.com/codependentai/clod";

interface StoredSub extends PushSubscription {
  addedAt: number;
  /** "Android phone", "Windows PC": shown nowhere yet, but helps when reading the file. */
  device: string;
}

function loadKeys(): { publicKey: string; privateKey: string } {
  try {
    const k = JSON.parse(fs.readFileSync(keysFile, "utf8"));
    if (k.publicKey && k.privateKey) return k;
  } catch {
    // first run
  }
  const fresh = webpush.generateVAPIDKeys();
  fs.writeFileSync(keysFile, JSON.stringify(fresh), { mode: 0o600 });
  return fresh;
}

function loadSubs(): StoredSub[] {
  try {
    const list = JSON.parse(fs.readFileSync(subsFile, "utf8"));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

const keys = loadKeys();
webpush.setVapidDetails(CONTACT, keys.publicKey, keys.privateKey);
let subs = loadSubs();

function saveSubs() {
  fs.writeFileSync(subsFile, JSON.stringify(subs, null, 2), { mode: 0o600 });
}

function validSub(body: unknown): body is PushSubscription {
  const s = body as PushSubscription;
  return Boolean(
    s &&
      typeof s.endpoint === "string" &&
      /^https:\/\//.test(s.endpoint) &&
      s.endpoint.length < 2048 &&
      typeof s.keys?.p256dh === "string" &&
      typeof s.keys?.auth === "string",
  );
}

function deviceLabel(ua: string | undefined): string {
  if (!ua) return "Unknown device";
  if (/iPhone|iPad/.test(ua)) return "iPhone or iPad";
  if (/Android/.test(ua)) return "Android phone";
  if (/Windows/.test(ua)) return "Windows PC";
  if (/Macintosh/.test(ua)) return "Mac";
  return "Browser";
}

export interface PushPayload {
  /** What happened, for the icon and for skipping a device that is looking. */
  kind: "approval" | "done" | "failed";
  title: string;
  body: string;
  sessionId: string;
}

export async function sendPush(payload: PushPayload): Promise<void> {
  if (!subs.length) return;
  const data = JSON.stringify(payload);
  let changed = false;
  await Promise.all(
    subs.map(async (s) => {
      try {
        // Approvals are urgent; a finished turn can wait for the phone to wake.
        await webpush.sendNotification(s, data, { TTL: 60 * 60, urgency: payload.kind === "approval" ? "high" : "normal", topic: payload.sessionId.replace(/-/g, "").slice(0, 32) });
      } catch (err) {
        const code = (err as { statusCode?: number }).statusCode;
        // Gone: the device unsubscribed or the browser dropped it.
        if (code === 404 || code === 410) {
          subs = subs.filter((x) => x.endpoint !== s.endpoint);
          changed = true;
        } else {
          console.error("[push]", code ?? "", (err as Error).message);
        }
      }
    }),
  );
  if (changed) saveSubs();
}

/** Turns what sessions emit into notifications. Hub calls this for every event. */
export function observeForPush(sessionId: string, message: ServerMessage): void {
  if (!subs.length) return;
  if (message.type === "permission_request") {
    const r = message.request;
    void titleOf(sessionId).then((title) =>
      sendPush({ kind: "approval", sessionId, title: `Needs approval · ${title}`, body: r.title ?? `Claude wants to use ${r.toolName}` }),
    );
    return;
  }
  if (message.type === "sdk") {
    const m = message.message as { type?: string; subtype?: string; is_error?: boolean; result?: string; duration_ms?: number };
    if (m?.type !== "result") return;
    const failed = Boolean(m.is_error) || (m.subtype !== undefined && m.subtype !== "success");
    void titleOf(sessionId).then((title) =>
      sendPush({
        kind: failed ? "failed" : "done",
        sessionId,
        title: failed ? `Stopped · ${title}` : `Claude replied · ${title}`,
        body: failed ? stoppedReason(m.subtype) : firstLine(m.result) || "Your turn.",
      }),
    );
  }
}

function stoppedReason(subtype: string | undefined) {
  if (subtype === "error_max_turns") return "Reached the turn limit.";
  if (subtype === "error_during_execution") return "The turn ended early. It may have been stopped.";
  return "Something went wrong. Open the session to see what happened.";
}

function firstLine(text: string | undefined) {
  const line = (text ?? "")
    .split("\n")
    .map((l) => l.replace(/^[#>*\-\s`]+/, "").trim())
    .find(Boolean);
  if (!line) return "";
  return line.length > 140 ? `${line.slice(0, 139)}…` : line;
}

async function titleOf(sessionId: string): Promise<string> {
  try {
    const info = await sessionInfo(sessionId);
    const t = info?.customTitle || info?.summary || info?.firstPrompt || "";
    const clean = t.replace(/\s+/g, " ").trim();
    if (!clean) return "Clod";
    return clean.length > 60 ? `${clean.slice(0, 59)}…` : clean;
  } catch {
    return "Clod";
  }
}

export function registerPush(app: Express): void {
  app.get("/api/push/key", requireAuth, (_req, res) => {
    res.json({ publicKey: keys.publicKey });
  });

  app.post("/api/push/subscribe", requireAuth, (req, res) => {
    const sub = req.body?.subscription;
    if (!validSub(sub)) {
      res.status(400).json({ error: "That isn't a push subscription." });
      return;
    }
    subs = subs.filter((s) => s.endpoint !== sub.endpoint);
    subs.push({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, addedAt: Date.now(), device: deviceLabel(req.get("user-agent")) });
    // A handful of devices is plenty; drop the oldest past that.
    if (subs.length > 20) subs = subs.slice(-20);
    saveSubs();
    res.json({ ok: true });
  });

  app.post("/api/push/unsubscribe", requireAuth, (req, res) => {
    const endpoint = req.body?.endpoint;
    if (typeof endpoint === "string") {
      subs = subs.filter((s) => s.endpoint !== endpoint);
      saveSubs();
    }
    res.json({ ok: true });
  });

  /** Sends a test notification to the device that asked, so it can be checked from a phone. */
  app.post("/api/push/test", requireAuth, async (req, res) => {
    const endpoint = req.body?.endpoint;
    const target = subs.find((s) => s.endpoint === endpoint);
    if (!target) {
      res.status(404).json({ error: "This device isn't signed up for notifications." });
      return;
    }
    try {
      await webpush.sendNotification(target, JSON.stringify({ kind: "done", sessionId: "", title: "Clod", body: "Notifications work on this device." } satisfies PushPayload), { TTL: 60 });
      res.json({ ok: true });
    } catch (err) {
      res.status(502).json({ error: `The push service refused it: ${(err as Error).message}` });
    }
  });
}
