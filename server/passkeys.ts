import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Express, Request, Response } from "express";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticatorTransportFuture,
} from "@simplewebauthn/server";
import { config } from "./config.js";
import { clearFailures, loginAllowed, recordFailure, requireOwner, setSessionCookie } from "./auth.js";

// Passkeys: sign in with Face ID, Touch ID, Windows Hello or a password manager, as well as
// with the password (which keeps working on its own).
//
// A passkey belongs to the address it was made on (its "relying party", the host name), so
// one made at the Tailscale address won't offer itself at a LAN address. They're
// discoverable: the browser lists the ones it has for this address, no user name needed.
// Stored in data/passkeys.json (public keys only; nothing secret).

const file = path.join(config.dataDir, "passkeys.json");

interface StoredPasskey {
  /** The credential id, base64url. */
  id: string;
  publicKey: string;
  counter: number;
  transports?: AuthenticatorTransportFuture[];
  /** The host name it works on. */
  rpID: string;
  name: string;
  createdAt: number;
  lastUsedAt?: number;
  /** Synced through a password manager or iCloud, rather than kept on one device. */
  backedUp?: boolean;
}

interface Store {
  /** Who the passkeys belong to, as the authenticator sees it. One person per Resonant. */
  userId: string;
  passkeys: StoredPasskey[];
}

/** A passkey as Settings lists it. */
export interface PasskeyInfo {
  id: string;
  name: string;
  host: string;
  createdAt: number;
  lastUsedAt: number | null;
  synced: boolean;
}

function load(): Store {
  try {
    const s = JSON.parse(fs.readFileSync(file, "utf8")) as Store;
    if (typeof s.userId === "string" && Array.isArray(s.passkeys)) return s;
  } catch {
    // none yet
  }
  return { userId: crypto.randomBytes(16).toString("base64url"), passkeys: [] };
}
let store = load();
function save() {
  fs.writeFileSync(file, JSON.stringify(store, null, 2), { mode: 0o600 });
}

const info = (p: StoredPasskey): PasskeyInfo => ({
  id: p.id,
  name: p.name,
  host: p.rpID,
  createdAt: p.createdAt,
  lastUsedAt: p.lastUsedAt ?? null,
  synced: Boolean(p.backedUp),
});

// Challenges are single use and short lived.
const CHALLENGE_MS = 5 * 60_000;
const challenges = new Map<string, { kind: "register" | "login"; expires: number }>();
function issue(challenge: string, kind: "register" | "login") {
  const now = Date.now();
  for (const [c, v] of challenges) if (v.expires < now) challenges.delete(c);
  if (challenges.size > 200) challenges.delete(challenges.keys().next().value!);
  challenges.set(challenge, { kind, expires: now + CHALLENGE_MS });
}
function consume(challenge: string, kind: "register" | "login"): boolean {
  const c = challenges.get(challenge);
  challenges.delete(challenge);
  return Boolean(c && c.kind === kind && c.expires > Date.now());
}

/**
 * The page's address, from the Origin header browsers send with every POST. Passkeys need a
 * secure address: https, or localhost while testing. Null when the request can't use one.
 */
export function originOf(req: Request): { origin: string; rpID: string } | null {
  const origin = req.get("origin");
  if (!origin) return null;
  try {
    const url = new URL(origin);
    // Same site only: the address the browser shows must be the one it asked.
    if (url.host !== req.get("host")) return null;
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol !== "https:" && !local) return null;
    // 127.0.0.1 is not a valid relying party id; browsers treat localhost as secure instead.
    if (url.hostname === "127.0.0.1") return null;
    return { origin: url.origin, rpID: url.hostname };
  } catch {
    return null;
  }
}

/** Whether this address has any passkeys, so the sign-in page can offer the button. */
export function hasPasskeys(host: string | undefined): boolean {
  if (!host) return false;
  const name = host.replace(/:\d+$/, "");
  return store.passkeys.some((p) => p.rpID === name);
}

// Who made the passkey, from the authenticator's AAGUID, for a readable default name.
const PROVIDERS: Record<string, string> = {
  "fbfc3007-154e-4ecc-8c0b-6e020557d7bd": "iCloud Keychain",
  "dd4ec289-e01d-41c9-bb89-70fa845d4bf2": "iCloud Keychain",
  "08987058-cadc-4b81-b6e1-30de50dcbe96": "Windows Hello",
  "9ddd1817-af5a-4672-a2b9-3e3dd95000a9": "Windows Hello",
  "6028b017-b1d4-4c02-b4b3-afcdafc96bb2": "Windows Hello",
  "ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4": "Google Password Manager",
  "bada5566-a7aa-401f-bd96-45619a55120d": "1Password",
  "d548826e-79b4-db40-a3d8-11116f7e8349": "Bitwarden",
};

function deviceOf(ua: string | undefined): string {
  if (!ua) return "a browser";
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua)) return "iPad";
  if (/Android/.test(ua)) return "Android";
  if (/Windows/.test(ua)) return "Windows";
  if (/Macintosh/.test(ua)) return "Mac";
  if (/Linux/.test(ua)) return "Linux";
  return "a browser";
}

export function defaultName(aaguid: string, ua: string | undefined): string {
  const provider = PROVIDERS[aaguid];
  const device = deviceOf(ua);
  return provider ? `${provider} on ${device}` : `Passkey on ${device}`;
}

const cleanName = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, 60) : "");

function refuse(res: Response, status: number, error: string) {
  res.status(status).json({ error });
}

export function registerPasskeys(app: Express): void {
  // --- Signing in (no login needed) ---------------------------------------------------

  app.post("/api/login/passkey/options", async (req, res) => {
    const at = originOf(req);
    if (!at) return refuse(res, 400, "Passkeys need Resonant's https address.");
    const options = await generateAuthenticationOptions({ rpID: at.rpID, userVerification: "preferred", timeout: CHALLENGE_MS });
    issue(options.challenge, "login");
    res.json(options);
  });

  app.post("/api/login/passkey", async (req, res) => {
    const ip = req.ip ?? "unknown";
    if (!loginAllowed(ip)) return refuse(res, 429, "Too many attempts. Try again in a few minutes.");
    const at = originOf(req);
    const response = req.body?.response;
    const found = at && typeof response?.id === "string" ? store.passkeys.find((p) => p.id === response.id && p.rpID === at.rpID) : undefined;
    if (!at || !found) {
      recordFailure(ip);
      return refuse(res, 401, "That passkey isn't set up for Resonant here. Sign in with the password, then add it in Settings › General.");
    }
    try {
      const result = await verifyAuthenticationResponse({
        response,
        expectedChallenge: (c) => consume(c, "login"),
        expectedOrigin: at.origin,
        expectedRPID: at.rpID,
        credential: { id: found.id, publicKey: Buffer.from(found.publicKey, "base64url"), counter: found.counter, transports: found.transports },
        requireUserVerification: false,
      });
      if (!result.verified) throw new Error("not verified");
      found.counter = result.authenticationInfo.newCounter;
      found.lastUsedAt = Date.now();
      found.backedUp = result.authenticationInfo.credentialBackedUp;
      save();
      clearFailures(ip);
      setSessionCookie(req, res);
      res.json({ ok: true });
    } catch {
      recordFailure(ip);
      refuse(res, 401, "The passkey didn't check out. Try again, or use the password.");
    }
  });

  // --- Managing passkeys (signed in, in person: not another machine) ------------------

  app.get("/api/passkeys", requireOwner, (req, res) => {
    const at = originOf(req) ?? { rpID: (req.get("host") ?? "").replace(/:\d+$/, "") };
    res.json({ passkeys: store.passkeys.map(info), host: at.rpID });
  });

  app.post("/api/passkeys/register/options", requireOwner, async (req, res) => {
    const at = originOf(req);
    if (!at) return refuse(res, 400, "Passkeys only work at Resonant's https address (or localhost). Open Resonant there to add one.");
    const options = await generateRegistrationOptions({
      rpName: "Resonant",
      rpID: at.rpID,
      userID: Buffer.from(store.userId, "base64url"),
      userName: `resonant@${os.hostname()}`,
      userDisplayName: `Resonant (${os.hostname()})`,
      attestationType: "none",
      timeout: CHALLENGE_MS,
      excludeCredentials: store.passkeys.filter((p) => p.rpID === at.rpID).map((p) => ({ id: p.id, transports: p.transports })),
      authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
    });
    issue(options.challenge, "register");
    res.json(options);
  });

  app.post("/api/passkeys/register", requireOwner, async (req, res) => {
    const at = originOf(req);
    if (!at) return refuse(res, 400, "Passkeys only work at Resonant's https address (or localhost).");
    try {
      const result = await verifyRegistrationResponse({
        response: req.body?.response,
        expectedChallenge: (c) => consume(c, "register"),
        expectedOrigin: at.origin,
        expectedRPID: at.rpID,
        requireUserVerification: false,
      });
      if (!result.verified) throw new Error("not verified");
      const { credential, aaguid, credentialBackedUp } = result.registrationInfo;
      store.passkeys = store.passkeys.filter((p) => p.id !== credential.id);
      store.passkeys.push({
        id: credential.id,
        publicKey: Buffer.from(credential.publicKey).toString("base64url"),
        counter: credential.counter,
        transports: credential.transports,
        rpID: at.rpID,
        name: cleanName(req.body?.name) || defaultName(aaguid, req.get("user-agent")),
        createdAt: Date.now(),
        backedUp: credentialBackedUp,
      });
      save();
      res.json({ passkeys: store.passkeys.map(info) });
    } catch (err) {
      refuse(res, 400, `Couldn't add the passkey: ${(err as Error).message}`);
    }
  });

  app.post("/api/passkeys/:id", requireOwner, (req, res) => {
    const found = store.passkeys.find((p) => p.id === req.params.id);
    const name = cleanName(req.body?.name);
    if (!found || !name) return refuse(res, found ? 400 : 404, found ? "A name is needed." : "No such passkey.");
    found.name = name;
    save();
    res.json({ passkeys: store.passkeys.map(info) });
  });

  app.delete("/api/passkeys/:id", requireOwner, (req, res) => {
    store.passkeys = store.passkeys.filter((p) => p.id !== req.params.id);
    save();
    res.json({ passkeys: store.passkeys.map(info) });
  });
}

/** For tests: start again from what's on disk. */
export function reloadPasskeys() {
  store = load();
}
