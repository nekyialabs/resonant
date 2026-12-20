import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { IncomingMessage } from "node:http";
import type { Request, Response, NextFunction } from "express";
import { config } from "./config.js";
import { peerOf } from "./peers.js";
import { deviceExists, deviceOf } from "./devices.js";

// Fail closed: with no APP_PASSWORD the server refuses to serve anything.
// A login sets a signed cookie "<expiry>.<hmac>", so restarts don't log you out.

const COOKIE = "clod_session";
const secretFile = path.join(config.dataDir, "cookie-secret");

function loadSecret(): Buffer {
  try {
    const existing = fs.readFileSync(secretFile);
    if (existing.length >= 32) return existing;
  } catch {
    // first run
  }
  const fresh = crypto.randomBytes(32);
  fs.writeFileSync(secretFile, fresh, { mode: 0o600 });
  return fresh;
}
let secret = loadSecret();

/**
 * Sign every device out: a new secret makes every cookie signed with the old one worthless
 * (preview cookies too). Called when the password changes, so a cookie someone else got hold
 * of stops working along with the old password. The caller signs its own device in again.
 */
export function signOutEverywhere(): void {
  const fresh = crypto.randomBytes(32);
  const tmp = `${secretFile}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, fresh, { mode: 0o600 });
  fs.renameSync(tmp, secretFile);
  secret = fresh;
  for (const fn of signOutListeners) fn();
}
const signOutListeners: (() => void)[] = [];
/** index.ts closes pages' open sockets, which were let in with a cookie that no longer works. */
export function onSignOutEverywhere(fn: () => void): void {
  signOutListeners.push(fn);
}

function sign(value: string): string {
  return crypto.createHmac("sha256", secret).update(value).digest("base64url");
}

/** "<value>.<hmac>", for other cookies Resonant signs (the Preview port's). */
export function sealValue(value: string): string {
  return `${value}.${sign(value)}`;
}

/** The value inside a sealValue() string, or null if it was tampered with. */
export function openSealed(sealed: string): string | null {
  const cut = sealed.lastIndexOf(".");
  if (cut <= 0) return null;
  const value = sealed.slice(0, cut);
  return safeEqual(sign(value), sealed.slice(cut + 1)) ? value : null;
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

export function passwordMatches(candidate: unknown): boolean {
  if (!config.password || typeof candidate !== "string") return false;
  // Compare digests so the comparison takes the same time whatever the length.
  const a = crypto.createHash("sha256").update(candidate).digest();
  const b = crypto.createHash("sha256").update(config.password).digest();
  return crypto.timingSafeEqual(a, b);
}

export function readCookie(header: string | undefined, name = COOKIE): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) {
      try {
        return decodeURIComponent(rest.join("="));
      } catch {
        return null;
      }
    }
  }
  return null;
}

export const SESSION_COOKIE = COOKIE;

/**
 * What a session cookie holds before its signature: "<expiry>" for a password or passkey sign-in,
 * "<expiry>~<device id>" for one the iPhone app traded its device key for (for its web views).
 * The second stops working the moment that device is revoked.
 */
function cookieValue(req: IncomingMessage): { expiry: number; device: string | null } | null {
  const token = readCookie(req.headers.cookie);
  if (!token) return null;
  const cut = token.lastIndexOf(".");
  if (cut <= 0) return null;
  const value = token.slice(0, cut);
  if (!safeEqual(sign(value), token.slice(cut + 1))) return null;
  const [expiry, device] = value.split("~");
  if (!(Number(expiry) > Date.now())) return null;
  return { expiry: Number(expiry), device: device ?? null };
}

export function isAuthenticated(req: IncomingMessage): boolean {
  if (!config.password) return false;
  // Another Resonant that paired with this machine signs in with its peer key instead,
  // and the iPhone app with its device key.
  if (peerOf(req) || deviceOf(req)) return true;
  const cookie = cookieValue(req);
  return Boolean(cookie && (!cookie.device || deviceExists(cookie.device)));
}

/** The device (iPhone app) behind a request: its key, or a cookie it traded its key for. */
export function deviceIdOf(req: IncomingMessage): string | null {
  const key = deviceOf(req);
  if (key) return key.id;
  const cookie = cookieValue(req);
  return cookie?.device && deviceExists(cookie.device) ? cookie.device : null;
}

/** A device's cookies last a day; the app trades its key for a fresh one whenever it needs. */
const DEVICE_COOKIE_MS = 24 * 60 * 60 * 1000;

export function setSessionCookie(req: Request, res: Response, device?: string): { name: string; value: string; expiresAt: number } {
  const maxAge = device ? DEVICE_COOKIE_MS : config.sessionDays * 24 * 60 * 60 * 1000;
  const expiresAt = Date.now() + maxAge;
  const value = device ? `${expiresAt}~${device}` : String(expiresAt);
  const sealed = `${value}.${sign(value)}`;
  res.cookie(COOKIE, sealed, {
    httpOnly: true,
    sameSite: "strict",
    secure: req.secure,
    maxAge,
    path: "/",
  });
  return { name: COOKIE, value: sealed, expiresAt };
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(COOKIE, { path: "/" });
}

/** Browsers send Origin on WebSocket upgrades; refuse ones from other sites. */
export function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // non-browser client; the cookie still has to be valid
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

/**
 * A page on another origin can't change anything here. Same-site pages, like the Preview
 * port's, would otherwise send Resonant's cookie with a plain form post. Browsers send Origin
 * on every such request; another machine signing in with its peer key, or the iPhone app with its
 * device key, has none to check (a browser can't send either key from another site).
 *
 * Same-site pages can't read Resonant either, or set off what a GET does (an <img> pointing at
 * /api/folder/commands starts Claude Code in a folder). Browsers say where a request comes
 * from in Sec-Fetch-Site: Resonant's own page is "same-origin", a typed address or a notification
 * is "none", and only another port or name on the same site, like the Preview port, is "same-site".
 */
export function refuseOtherOrigins(req: Request, res: Response, next: NextFunction): void {
  if (peerOf(req) || deviceOf(req)) return next();
  if (req.headers["sec-fetch-site"] === "same-site") {
    res.status(403).json({ error: "Refused a request from another page." });
    return;
  }
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return next();
  if (req.headers.origin && !sameOrigin(req)) {
    res.status(403).json({ error: "Refused a request from another page." });
    return;
  }
  next();
}

export function requirePassword(_req: Request, res: Response, next: NextFunction): void {
  if (!config.password) {
    res
      .status(503)
      .type("text/plain")
      .send("Resonant is locked: set APP_PASSWORD in .env and restart. It refuses to serve without one.");
    return;
  }
  next();
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (isAuthenticated(req)) return next();
  res.status(401).json({ error: "Not signed in" });
}

/** For machine management and the relay: a person signed in here (or their iPhone app), not another machine. */
export function requireOwner(req: Request, res: Response, next: NextFunction): void {
  if (peerOf(req)) {
    res.status(403).json({ error: "Another machine can't manage or relay through this one." });
    return;
  }
  requireAuth(req, res, next);
}

// Slow down password guessing: at most 10 failed attempts per address per 15 minutes.
const failures = new Map<string, { count: number; since: number }>();
export function loginAllowed(ip: string): boolean {
  const entry = failures.get(ip);
  if (!entry) return true;
  if (Date.now() - entry.since > 15 * 60 * 1000) {
    failures.delete(ip);
    return true;
  }
  return entry.count < 10;
}
export function recordFailure(ip: string): void {
  const entry = failures.get(ip);
  if (!entry || Date.now() - entry.since > 15 * 60 * 1000) failures.set(ip, { count: 1, since: Date.now() });
  else entry.count += 1;
}
export function clearFailures(ip: string): void {
  failures.delete(ip);
}
