import fs from "node:fs";
import path from "node:path";
import type { Express } from "express";
import webpush, { type PushSubscription } from "web-push";
import { config } from "./config.js";
import crypto from "node:crypto";
import { requireAuth, requireOwner } from "./auth.js";
import { sessionInfo } from "./sessions.js";
import type { ServerMessage } from "./protocol.js";
import { agentName, withAgentName } from "./clod-settings.js";
import { barkPrefs, hasBark, isBarkId, listBark, registerBark, removeBark, renameBark, sendBark, testBark } from "./bark.js";

// Web push: a phone or browser that turned notifications on gets one when a session needs
// approval, finishes a turn, or stops with an error, even with Resonant closed. The service
// worker (web/public/sw.js) skips it when that device already has the session on screen.
//
// Keys and subscriptions live in the data folder. The keys are made on first run; changing
// them would silently cut off every device, so they are never rotated automatically.

const keysFile = path.join(config.dataDir, "vapid.json");
const subsFile = path.join(config.dataDir, "push-subscriptions.json");
// Push services ask senders for a contact. A project URL keeps personal details out of it.
const CONTACT = process.env.RESONANT_PUSH_CONTACT || "https://github.com/nekyialabs/resonant";

/** What one device wants to hear about. Set from the bell card on that device. */
export interface PushPrefs {
  approval: boolean;
  done: boolean;
  failed: boolean;
  /** Notifications in this window arrive without sound or vibration, in the device's own time zone. */
  quiet: { on: boolean; from: string; to: string };
  timeZone: string;
}

export const DEFAULT_PREFS: PushPrefs = {
  approval: true,
  done: true,
  failed: true,
  quiet: { on: false, from: "22:00", to: "07:00" },
  timeZone: "UTC",
};

interface StoredSub extends PushSubscription {
  addedAt: number;
  /** "Android phone", "Windows PC": tells Apple devices apart, and helps when reading the file. */
  device: string;
  /** "Safari", "Chrome", "Edge"…: with `device`, a label that tells two phones apart. */
  browser?: string;
  /** A name given in Settings › Notifications, such as "Sam's iPhone". */
  name?: string;
  /** The last notification the push service took for this device. */
  lastSentAt?: number;
  prefs?: PushPrefs;
}

/** A device as Settings › Notifications lists it. The endpoint itself never leaves the server. */
export interface PushDevice {
  id: string;
  name: string;
  device: string;
  browser: string | null;
  addedAt: number;
  lastSentAt: number | null;
  prefs: PushPrefs;
  /** The device that asked. */
  current: boolean;
}

/** A short, stable id for a subscription, so pages can name one without its endpoint. */
export const deviceId = (endpoint: string) => crypto.createHash("sha256").update(endpoint).digest("base64url").slice(0, 16);

/** What the server around this module lets it do. index.ts passes the real ones. */
export interface PushHooks {
  /** Answer a waiting tool request. False when it is no longer waiting. */
  resolvePermission: (sessionId: string, requestId: string, allow: boolean) => boolean;
  /** Sessions waiting for an approval right now: the number on the app icon. */
  needsYou: () => number;
}
let hooks: PushHooks = { resolvePermission: () => false, needsYou: () => 0 };

// Approvals a notification went out for, and those answered from a notification. Only the
// first kind needs taking down when answered elsewhere; the second is down already.
const pushedApprovals = new Set<string>();
const answeredFromPush = new Set<string>();
function remember(set: Set<string>, id: string) {
  set.add(id);
  if (set.size > 200) set.delete(set.values().next().value!);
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

function browserLabel(ua: string | undefined): string | undefined {
  if (!ua) return undefined;
  if (/Edg\//.test(ua)) return "Edge";
  if (/OPR\//.test(ua)) return "Opera";
  if (/Firefox\/|FxiOS/.test(ua)) return "Firefox";
  if (/SamsungBrowser/.test(ua)) return "Samsung Internet";
  if (/Chrome\/|CriOS/.test(ua)) return "Chrome";
  if (/Safari\//.test(ua)) return "Safari";
  return undefined;
}

export interface PushPayload {
  /**
   * What happened. "resolved" takes down an approval notification that was answered
   * somewhere else; it shows nothing, so it never goes to Apple devices, which stop push
   * for sites that send pushes without showing anything.
   */
  kind: "approval" | "done" | "failed" | "resolved" | "test";
  title: string;
  body: string;
  sessionId: string;
  /** For approvals: lets Allow and Deny on the notification answer it. */
  requestId?: string;
  /** Claude asked a multiple-choice question: tapping opens it; there are no Allow or Deny buttons. */
  question?: boolean;
  /** Sessions waiting for approval right now, for the app icon badge. */
  needsYou?: number;
  /** Quiet hours: no sound or vibration. Set per device. */
  silent?: boolean;
  /**
   * The paired machine the session runs on, for pushes a paired machine forwards. Such
   * approvals get no Allow/Deny buttons, since the answer would have to reach that machine.
   */
  machine?: string;
}

const isApple = (s: StoredSub) => s.device === "iPhone or iPad" || s.device === "Mac";

function minutes(hhmm: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  return m ? (Number(m[1]) % 24) * 60 + (Number(m[2]) % 60) : 0;
}

/** Whether `at` falls in the device's quiet hours, which may run past midnight. */
export function inQuietHours(prefs: PushPrefs, at = new Date()): boolean {
  if (!prefs.quiet.on) return false;
  let hour = 0;
  let minute = 0;
  try {
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone: prefs.timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
    hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
    minute = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  } catch {
    hour = at.getUTCHours();
    minute = at.getUTCMinutes();
  }
  const now = hour * 60 + minute;
  const from = minutes(prefs.quiet.from);
  const to = minutes(prefs.quiet.to);
  if (from === to) return false;
  return from < to ? now >= from && now < to : now >= from || now < to;
}

function wants(s: StoredSub, kind: PushPayload["kind"]): boolean {
  const prefs = s.prefs ?? DEFAULT_PREFS;
  if (kind === "resolved") return prefs.approval && !isApple(s);
  if (kind === "test") return true;
  return prefs[kind];
}

/**
 * Where "your agent replied" lands right now, for the agent's HUD: on a phone or only on a
 * computer, and with a sound or quietly (quiet hours). Null when no device here asks for it.
 */
export function replyRings(at = new Date()): { phone: boolean; sound: boolean } | null {
  const reached = [
    ...subs.filter((s) => wants(s, "done")).map((s) => ({ phone: /phone|ipad/i.test(s.device), sound: !inQuietHours(s.prefs ?? DEFAULT_PREFS, at) })),
    ...barkPrefs().filter((p) => p.done).map((p) => ({ phone: true, sound: !inQuietHours(p, at) })),
  ];
  const phones = reached.filter((r) => r.phone);
  const those = phones.length ? phones : reached;
  return those.length ? { phone: phones.length > 0, sound: those.some((r) => r.sound) } : null;
}

export async function sendPush(payload: PushPayload, only?: StoredSub[]): Promise<void> {
  // iPhones with the Resonant app get theirs through Bark (bark.ts).
  if (!only) void sendBark(payload);
  const targets = (only ?? subs).filter((s) => wants(s, payload.kind));
  if (!targets.length) return;
  let changed = false;
  await Promise.all(
    targets.map(async (s) => {
      try {
        const data = JSON.stringify({ ...payload, silent: inQuietHours(s.prefs ?? DEFAULT_PREFS) || undefined });
        // Approvals are urgent; a finished turn can wait for the phone to wake. A newer push
        // for the same session replaces one still waiting in the push service (topic).
        await webpush.sendNotification(s, data, {
          TTL: payload.kind === "resolved" ? 10 * 60 : 60 * 60,
          urgency: payload.kind === "approval" ? "high" : "normal",
          topic: payload.sessionId ? payload.sessionId.replace(/-/g, "").slice(0, 32) : undefined,
        });
        s.lastSentAt = Date.now();
        changed = true;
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

/**
 * Turns what sessions emit into notifications. Hub calls this for every event. `forward`
 * also gets each notification, for paired machines that watch this one.
 */
export function observeForPush(sessionId: string, message: ServerMessage, forward?: (p: PushPayload) => void): void {
  const anyone = subs.length > 0 || hasBark();
  if (!anyone && !forward) return;
  void payloadFor(sessionId, message).then((p) => {
    if (!p) return;
    if (anyone) void sendPush(p);
    forward?.(p);
  });
}

/**
 * The notification an event should become, or null for most events. Exported so a paired
 * machine can work it out on its side and hand it to the main machine's sendPush.
 */
export async function payloadFor(sessionId: string, message: ServerMessage): Promise<PushPayload | null> {
  if (message.type === "permission_request") {
    const r = message.request;
    remember(pushedApprovals, r.requestId);
    // Claude's own multiple-choice question: the notification shows it, and tapping opens the
    // card. No Allow or Deny there, since Allow would answer with nothing chosen.
    if (r.questions?.length) {
      const q = r.questions[0];
      const more = r.questions.length > 1 ? ` (and ${r.questions.length - 1} more)` : "";
      return {
        kind: "approval",
        question: true,
        sessionId,
        requestId: r.requestId,
        needsYou: hooks.needsYou(),
        title: `${agentName()} asks · ${await titleOf(sessionId)}`,
        body: `${q.question}${more}\n${q.options.map((o) => o.label).join(" · ")}`,
      };
    }
    const detail = describeTool(r.toolName, r.input);
    const who = r.agent ? `${r.agent.type ?? "A subagent"}${r.agent.description ? ` (${r.agent.description})` : ""}: ` : "";
    const headline = who + (r.title ? withAgentName(r.title) : `${agentName()} wants to use ${r.toolName}`);
    return {
      kind: "approval",
      sessionId,
      requestId: r.requestId,
      needsYou: hooks.needsYou(),
      title: `Needs approval · ${await titleOf(sessionId)}`,
      body: detail && !headline.includes(detail) ? `${headline}\n${detail}` : headline,
    };
  }
  if (message.type === "permission_resolved") {
    const id = message.requestId;
    if (!pushedApprovals.delete(id) || answeredFromPush.delete(id)) return null;
    return { kind: "resolved", sessionId, requestId: id, needsYou: hooks.needsYou(), title: "", body: "" };
  }
  if (message.type === "sdk") {
    const m = message.message as { type?: string; subtype?: string; is_error?: boolean; result?: string };
    if (m?.type !== "result") return null;
    const failed = Boolean(m.is_error) || (m.subtype !== undefined && m.subtype !== "success");
    const title = await titleOf(sessionId);
    return {
      kind: failed ? "failed" : "done",
      sessionId,
      needsYou: hooks.needsYou(),
      title: failed ? `Stopped · ${title}` : `${agentName()} replied · ${title}`,
      body: failed ? stoppedReason(m.subtype) : firstLine(m.result) || "Your turn.",
    };
  }
  return null;
}

/** The part of a tool request worth seeing before tapping Allow: the command, the file, the address. */
export function describeTool(toolName: string, input: Record<string, unknown>): string {
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const short = (t: string, n = 140) => {
    const one = t.replace(/\s+/g, " ").trim();
    return one.length > n ? `${one.slice(0, n - 1)}…` : one;
  };
  const file = str(input.file_path) || str(input.notebook_path) || str(input.path);
  switch (toolName) {
    case "Bash":
      return str(input.command) ? `$ ${short(str(input.command))}` : "";
    case "Edit":
    case "MultiEdit":
    case "Write":
    case "NotebookEdit":
      return file ? `${toolName === "Write" ? "Write" : "Edit"} ${file.split(/[\\/]/).pop()}` : "";
    case "WebFetch":
      return short(str(input.url));
    case "WebSearch":
      return short(str(input.query));
    default:
      return "";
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
    if (!clean) return "Resonant";
    return clean.length > 60 ? `${clean.slice(0, 59)}…` : clean;
  } catch {
    return "Resonant";
  }
}

export function cleanPrefs(body: unknown): PushPrefs | null {
  const p = body as Partial<PushPrefs> | null;
  if (!p || typeof p !== "object") return null;
  const time = (v: unknown, fallback: string) => (typeof v === "string" && /^\d{1,2}:\d{2}$/.test(v) ? v : fallback);
  let timeZone = typeof p.timeZone === "string" ? p.timeZone.slice(0, 64) : "UTC";
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone });
  } catch {
    timeZone = "UTC";
  }
  return {
    approval: p.approval !== false,
    done: p.done !== false,
    failed: p.failed !== false,
    quiet: { on: Boolean(p.quiet?.on), from: time(p.quiet?.from, "22:00"), to: time(p.quiet?.to, "07:00") },
    timeZone,
  };
}

export function registerPush(app: Express, withHooks?: PushHooks): void {
  if (withHooks) hooks = withHooks;
  registerBark(app);
  app.get("/api/push/key", requireAuth, (_req, res) => {
    res.json({ publicKey: keys.publicKey });
  });

  app.post("/api/push/subscribe", requireAuth, (req, res) => {
    const sub = req.body?.subscription;
    if (!validSub(sub)) {
      res.status(400).json({ error: "That isn't a push subscription." });
      return;
    }
    const before = subs.find((s) => s.endpoint === sub.endpoint);
    subs = subs.filter((s) => s.endpoint !== sub.endpoint);
    subs.push({
      endpoint: sub.endpoint,
      keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth },
      addedAt: Date.now(),
      device: deviceLabel(req.get("user-agent")),
      browser: browserLabel(req.get("user-agent")),
      name: before?.name,
      lastSentAt: before?.lastSentAt,
      prefs: cleanPrefs(req.body?.prefs) ?? before?.prefs ?? DEFAULT_PREFS,
    });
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

  app.get("/api/push/prefs", requireAuth, (req, res) => {
    const target = subs.find((s) => s.endpoint === req.query.endpoint);
    if (!target) {
      res.status(404).json({ error: "This device isn't signed up for notifications." });
      return;
    }
    res.json({ prefs: target.prefs ?? DEFAULT_PREFS });
  });

  app.post("/api/push/prefs", requireAuth, (req, res) => {
    const target = subs.find((s) => s.endpoint === req.body?.endpoint);
    const prefs = cleanPrefs(req.body?.prefs);
    if (!target || !prefs) {
      res.status(target ? 400 : 404).json({ error: target ? "Those settings don't look right." : "This device isn't signed up for notifications." });
      return;
    }
    target.prefs = prefs;
    saveSubs();
    res.json({ prefs });
  });

  /** Allow or Deny tapped on a notification. The service worker sends it with the login cookie. */
  app.post("/api/push/answer", requireAuth, (req, res) => {
    const { sessionId, requestId, allow } = req.body ?? {};
    if (typeof sessionId !== "string" || typeof requestId !== "string" || typeof allow !== "boolean") {
      res.status(400).json({ error: "Bad answer" });
      return;
    }
    remember(answeredFromPush, requestId);
    if (!hooks.resolvePermission(sessionId, requestId, allow)) {
      answeredFromPush.delete(requestId);
      res.status(409).json({ error: "That request is no longer waiting." });
      return;
    }
    res.json({ ok: true });
  });

  // Every device that gets notifications, for Settings › Notifications. The one asking
  // passes its own endpoint (if it has one) so the list can say "This device".
  // iPhones that hear through Bark are in it too.
  const listDevices = (mine: unknown): PushDevice[] =>
    subs
      .map((s) => ({
        id: deviceId(s.endpoint),
        name: s.name || (s.browser ? `${s.browser} on ${s.device.replace(/^(Android|Windows) .*/, "$1")}` : s.device),
        device: s.device,
        browser: s.browser ?? null,
        addedAt: s.addedAt,
        lastSentAt: s.lastSentAt ?? null,
        prefs: s.prefs ?? DEFAULT_PREFS,
        current: typeof mine === "string" && s.endpoint === mine,
      }))
      .concat(listBark())
      .sort((a, b) => b.addedAt - a.addedAt);
  app.get("/api/push/devices", requireOwner, (req, res) => {
    res.json({ devices: listDevices(req.query.endpoint) });
  });
  const byId = (id: unknown) => subs.find((s) => deviceId(s.endpoint) === id);
  app.post("/api/push/devices/:id", requireOwner, (req, res) => {
    const name = req.body?.name;
    if (isBarkId(req.params.id) && typeof name === "string") {
      if (!renameBark(req.params.id, name)) res.status(404).json({ error: "That iPhone isn't signed up any more." });
      else res.json({ devices: listDevices(req.body?.endpoint) });
      return;
    }
    const target = byId(req.params.id);
    if (!target || typeof name !== "string") {
      res.status(target ? 400 : 404).json({ error: target ? "A name is needed." : "That device isn't signed up any more." });
      return;
    }
    target.name = name.replace(/\s+/g, " ").trim().slice(0, 60) || undefined;
    saveSubs();
    res.json({ devices: listDevices(req.body?.endpoint) });
  });
  app.delete("/api/push/devices/:id", requireOwner, (req, res) => {
    if (isBarkId(req.params.id)) removeBark(req.params.id);
    const before = subs.length;
    subs = subs.filter((s) => deviceId(s.endpoint) !== req.params.id);
    if (subs.length !== before) saveSubs();
    res.json({ devices: listDevices(req.query.endpoint) });
  });
  app.post("/api/push/devices/:id/test", requireOwner, async (req, res) => {
    if (isBarkId(req.params.id)) {
      try {
        if (await testBark(req.params.id)) res.json({ ok: true });
        else res.status(404).json({ error: "That iPhone isn't signed up any more." });
      } catch (err) {
        res.status(502).json({ error: (err as Error).message });
      }
      return;
    }
    const target = byId(req.params.id);
    if (!target) {
      res.status(404).json({ error: "That device isn't signed up any more." });
      return;
    }
    try {
      await webpush.sendNotification(
        target,
        JSON.stringify({ kind: "test", sessionId: "", title: "Resonant", body: "A test from Settings › Notifications." } satisfies PushPayload),
        { TTL: 60 },
      );
      target.lastSentAt = Date.now();
      saveSubs();
      res.json({ ok: true });
    } catch (err) {
      res.status(502).json({ error: `The push service refused it: ${(err as Error).message}` });
    }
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
      await webpush.sendNotification(
        target,
        JSON.stringify({ kind: "test", sessionId: "", title: "Resonant", body: "Notifications work on this device." } satisfies PushPayload),
        { TTL: 60 },
      );
      res.json({ ok: true });
    } catch (err) {
      res.status(502).json({ error: `The push service refused it: ${(err as Error).message}` });
    }
  });
}
