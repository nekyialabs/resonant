import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Express, Request, Response } from "express";
import { config } from "./config.js";
import { deviceExists, deviceKeys, deviceOf, onDevicesRevoked, renameDevice } from "./devices.js";
import { cleanPrefs, DEFAULT_PREFS, inQuietHours, type PushDevice, type PushPayload, type PushPrefs } from "./push.js";

// Alerts for the iPhone app through Bark (https://github.com/Finb/Bark), a free App Store app that
// holds Apple's push permission, which an app signed with a free Apple ID can't have.
//
// The app gives this machine two things for its iPhone: the address and key Bark showed, and a
// lock (an AES key) it made itself and that the person pasted into Bark. Everything an alert says,
// its title, words and link, is encrypted with the lock here and opened by Bark on the iPhone, so
// Bark's server and Apple pass on text they can't read. What they do see: that something was sent
// to this iPhone, when, and an id that stands for the session (a keyed hash, not its real id).
//
// Kept in the data folder, one per device key (Settings › Devices). Revoking the device removes it.

const file = () => path.join(config.dataDir, "bark.json");
/** Bark shows it in place of its own icon; the iPhone fetches it once and keeps it. */
const ICON = "https://raw.githubusercontent.com/nekyialabs/resonant/main/web/public/icons/icon-192.png";
/** How long "this chat is on the iPhone's screen" counts without being said again. */
const LOOKING_MS = 45_000;

interface BarkTarget {
  /** The device key it belongs to. */
  device: string;
  /** Bark's server: its own public one, or the person's. */
  server: string;
  key: string;
  /** 16 letters and digits: the AES-128 key, as Bark's settings take it. */
  lock: string;
  prefs: PushPrefs;
  addedAt: number;
  lastSentAt?: number;
  /** Why the last alert didn't go, until one does. */
  error?: string;
}

let targets: BarkTarget[] | null = null;

function load(): BarkTarget[] {
  if (!targets) {
    try {
      const list = JSON.parse(fs.readFileSync(file(), "utf8")) as unknown;
      targets = Array.isArray(list) ? (list as BarkTarget[]) : [];
    } catch {
      targets = [];
    }
  }
  return targets;
}

function save(next: BarkTarget[]): void {
  targets = next;
  const tmp = `${file()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file());
}

const targetOf = (device: string) => load().find((t) => t.device === device);

/** iPhones that get alerts through Bark now (a device revoked while Resonant was off doesn't count). */
const live = () => load().filter((t) => deviceExists(t.device));
export const hasBark = (): boolean => live().length > 0;
/** What each iPhone set up here wants to hear about. */
export const barkPrefs = (): PushPrefs[] => live().map((t) => t.prefs);

/**
 * What Bark's copy button gives: "https://api.day.app/<key>", with or without the example words
 * after it, or the key alone. Null when it's neither.
 */
export function parseBarkAddress(text: unknown): { server: string; key: string } | null {
  if (typeof text !== "string") return null;
  const said = text.trim();
  const isKey = (k: string | undefined): k is string => Boolean(k && /^[A-Za-z0-9_-]{16,128}$/.test(k));
  if (isKey(said)) return { server: "https://api.day.app", key: said };
  const found = /https?:\/\/[^\s"'<>]+/i.exec(said)?.[0];
  if (!found) return null;
  try {
    const url = new URL(found);
    const parts = url.pathname.split("/").filter(Boolean);
    // A server of one's own can sit under a path, so the key is the first part that looks like one.
    const at = parts.findIndex(isKey);
    if (at < 0 || url.username || url.password) return null;
    return {
      server:
        url.origin +
        parts
          .slice(0, at)
          .map((p) => `/${p}`)
          .join(""),
      key: parts[at]!,
    };
  } catch {
    return null;
  }
}

const isLock = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9]{16}$/.test(v);

/** Encrypts the way Bark reads it: AES-128-CBC with a fresh iv, whose 16 characters go along. */
export function lockUp(lock: string, message: Record<string, string>): { ciphertext: string; iv: string } {
  const iv = crypto.randomBytes(8).toString("hex");
  const cipher = crypto.createCipheriv("aes-128-cbc", Buffer.from(lock, "utf8"), Buffer.from(iv, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(message), "utf8"), cipher.final()]).toString("base64");
  return { ciphertext, iv };
}

/** The link a tap opens: the session in the iPhone app. */
export const sessionLink = (machine: string | undefined, sessionId: string): string =>
  `resonant://session?machine=${encodeURIComponent(machine ?? "local")}&id=${encodeURIComponent(sessionId)}`;

/** One id per session, so a newer alert takes the older one's place and an answered one can be taken down. */
const alertId = (t: BarkTarget, sessionId: string) => crypto.createHmac("sha256", t.lock).update(sessionId).digest("hex").slice(0, 32);

const clip = (text: string, n: number) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

async function post(t: BarkTarget, body: Record<string, string>): Promise<void> {
  let res: globalThis.Response;
  try {
    res = await fetch(`${t.server}/push`, {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({ device_key: t.key, ...body }),
      signal: AbortSignal.timeout(10_000),
      redirect: "error",
    });
  } catch {
    throw new Error(`Couldn't reach Bark's server (${new URL(t.server).host}).`);
  }
  const answer = (await res.json().catch(() => ({}))) as { code?: number; message?: string };
  if (res.ok && (answer.code === undefined || answer.code === 200)) return;
  if (/device token|device key|not found/i.test(answer.message ?? "")) throw new Error("Bark doesn't know this key any more. Set Bark up again.");
  throw new Error(`Bark's server answered ${answer.code ?? res.status}.`);
}

// Which approval each iPhone's alert for a session is about, so answering it elsewhere takes down
// that alert and never a newer one.
const showing = new Map<string, string>();
const showingKey = (t: BarkTarget, sessionId: string) => `${t.device}/${sessionId}`;

// The chat on each iPhone's screen, said by the app while it's open (POST /api/bark/looking).
const looking = new Map<string, { chat: string; at: number }>();
const chatOf = (machine: string | undefined, sessionId: string) => `${machine ?? "local"}/${sessionId}`;

async function sendTo(t: BarkTarget, p: PushPayload): Promise<void> {
  const spot = showingKey(t, p.sessionId);
  if (p.kind === "resolved") {
    if (!p.requestId || showing.get(spot) !== p.requestId) return;
    showing.delete(spot);
    await post(t, { id: alertId(t, p.sessionId), delete: "1" });
    return;
  }
  if (p.kind !== "test") {
    if (!t.prefs[p.kind]) return;
    const now = looking.get(t.device);
    if (now && now.chat === chatOf(p.machine, p.sessionId) && Date.now() - now.at < LOOKING_MS) return;
  }
  const quiet = p.kind !== "test" && inQuietHours(t.prefs);
  const locked = lockUp(t.lock, {
    title: clip(p.title, 200),
    body: clip(p.body, 800),
    group: "Resonant",
    icon: ICON,
    // An approval shows through Focus; in quiet hours everything waits in the list without a sound.
    level: quiet ? "passive" : p.kind === "approval" ? "timeSensitive" : "active",
    // Bark keeps no copy of its own: the words are in the chat.
    isArchive: "0",
    url: p.sessionId ? sessionLink(p.machine, p.sessionId) : "resonant://open",
  });
  await post(t, { ...locked, id: alertId(t, p.sessionId || p.kind) });
  if (p.kind === "approval" && p.requestId) showing.set(spot, p.requestId);
  else showing.delete(spot);
}

/** Sends to one iPhone and notes how it went, for its Settings › Alerts. */
async function deliver(t: BarkTarget, p: PushPayload): Promise<void> {
  let error: string | undefined;
  const before = t.error;
  try {
    await sendTo(t, p);
  } catch (err) {
    error = (err as Error).message;
    console.error("[bark]", error);
  }
  const now = targetOf(t.device);
  if (now) {
    now.error = error;
    if (!error && p.kind !== "resolved") now.lastSentAt = Date.now();
    if (!error || error !== before) save(load());
  }
  if (error) throw new Error(error);
}

/** Every notification goes here too (push.ts sendPush). */
export async function sendBark(p: PushPayload): Promise<void> {
  await Promise.all(live().map((t) => deliver(t, p).catch(() => {})));
}

// ---- Settings › Notifications on the web page lists these beside the browsers ----

const LISTED = "bark-";
export const isBarkId = (id: unknown): id is string => typeof id === "string" && id.startsWith(LISTED);
const byListed = (id: string) => live().find((t) => LISTED + t.device === id);

export function listBark(): PushDevice[] {
  const names = new Map(deviceKeys().map((k) => [k.id, k.name]));
  return live().map((t) => ({
    id: LISTED + t.device,
    name: names.get(t.device) ?? "iPhone",
    device: "iPhone",
    browser: "Bark",
    addedAt: t.addedAt,
    lastSentAt: t.lastSentAt ?? null,
    prefs: t.prefs,
    current: false,
  }));
}

export function removeBark(id: string): void {
  const t = byListed(id);
  if (t) forget([t.device]);
}

/** It carries the device's own name, so this renames the device. */
export function renameBark(id: string, name: string): boolean {
  const t = byListed(id);
  return Boolean(t && renameDevice(t.device, name));
}

export async function testBark(id: string): Promise<boolean> {
  const t = byListed(id);
  if (!t) return false;
  await deliver(t, TEST);
  return true;
}

const TEST: PushPayload = { kind: "test", sessionId: "", title: "Resonant", body: "Alerts reach this iPhone, and only it can read them." };

function forget(devices: string[]): void {
  const rest = load().filter((t) => !devices.includes(t.device));
  if (rest.length !== load().length) save(rest);
  for (const d of devices) looking.delete(d);
  for (const k of showing.keys()) if (devices.some((d) => k.startsWith(`${d}/`))) showing.delete(k);
}
onDevicesRevoked(forget);

// ---- The app's own side: each iPhone sets up and reads its own ----

const state = (t: BarkTarget | undefined) => ({
  on: Boolean(t),
  server: t ? new URL(t.server).host : null,
  prefs: t?.prefs ?? DEFAULT_PREFS,
  lastSentAt: t?.lastSentAt ?? null,
  error: t?.error ?? null,
});

/** The iPhone asking, or an answer that only the app can use this. */
function asDevice(req: Request, res: Response): string | null {
  const device = deviceOf(req);
  if (!device) res.status(403).json({ error: "Only the iPhone app can set up its own alerts." });
  return device?.id ?? null;
}

export function registerBark(app: Express): void {
  app.get("/api/bark", (req, res) => {
    const device = asDevice(req, res);
    if (device) res.json(state(targetOf(device)));
  });

  app.put("/api/bark", (req, res) => {
    const device = asDevice(req, res);
    if (!device) return;
    const address = parseBarkAddress(req.body?.address);
    if (!address) {
      res.status(400).json({ error: "That isn't the address from Bark. In Bark, copy the address and key, then try again." });
      return;
    }
    if (!isLock(req.body?.lock)) {
      res.status(400).json({ error: "The lock is 16 letters and digits." });
      return;
    }
    const before = targetOf(device);
    const next: BarkTarget = {
      device,
      ...address,
      lock: req.body.lock,
      prefs: cleanPrefs(req.body?.prefs) ?? before?.prefs ?? DEFAULT_PREFS,
      addedAt: before?.addedAt ?? Date.now(),
      lastSentAt: before?.lastSentAt,
    };
    // One Bark is one iPhone: connecting again under a new device key replaces the old entry.
    save([...load().filter((t) => t.device !== device && !(t.server === next.server && t.key === next.key)), next]);
    res.json(state(next));
  });

  app.patch("/api/bark", (req, res) => {
    const device = asDevice(req, res);
    if (!device) return;
    const t = targetOf(device);
    const prefs = cleanPrefs(req.body?.prefs);
    if (!t || !prefs) {
      res.status(t ? 400 : 404).json({ error: t ? "Those settings don't look right." : "Bark isn't set up for this iPhone." });
      return;
    }
    t.prefs = prefs;
    save(load());
    res.json(state(t));
  });

  app.delete("/api/bark", (req, res) => {
    const device = asDevice(req, res);
    if (!device) return;
    forget([device]);
    res.json(state(undefined));
  });

  app.post("/api/bark/test", async (req, res) => {
    const device = asDevice(req, res);
    if (!device) return;
    const t = targetOf(device);
    if (!t) {
      res.status(404).json({ error: "Bark isn't set up for this iPhone." });
      return;
    }
    try {
      await deliver(t, TEST);
      res.json(state(targetOf(device)));
    } catch (err) {
      res.status(502).json({ error: (err as Error).message });
    }
  });

  // The app says which chat is on its screen (again every so often, and nothing when it leaves), so
  // an alert never lands on top of the words it's about.
  app.post("/api/bark/looking", (req, res) => {
    const device = asDevice(req, res);
    if (!device) return;
    const { machine, sessionId } = req.body ?? {};
    if (typeof sessionId === "string" && sessionId)
      looking.set(device, { chat: chatOf(typeof machine === "string" ? machine : undefined, sessionId), at: Date.now() });
    else looking.delete(device);
    res.json({ ok: true });
  });
}
