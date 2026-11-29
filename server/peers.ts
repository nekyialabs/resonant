import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { IncomingMessage } from "node:http";
import { config } from "./config.js";

// This machine, seen from another Resonant. Another machine gets in with a peer key:
// a long random secret it received once, by trading a one-time pairing code.
//
//   npm run pair     writes a pairing code (10 minutes, one use) to data/pairing.json
//   POST /api/pair   trades that code for a peer key, kept here only as a hash
//
// A peer key is sent as "Authorization: Bearer clodk_...". It opens this machine's
// sessions, but not its machine list or its relay, so links never chain.

const KEY_PREFIX = "clodk_";
const PAIRING_MINUTES = 10;
const peersFile = () => path.join(config.dataDir, "peers.json");
const pairingFile = () => path.join(config.dataDir, "pairing.json");

export interface PeerKey {
  id: string;
  /** The machine that holds the key, as it named itself when pairing. */
  name: string;
  hash: string;
  createdAt: number;
  lastUsedAt: number | null;
}

interface PairingCode {
  hash: string;
  expiresAt: number;
}

const sha256 = (value: string) => crypto.createHash("sha256").update(value).digest("hex");

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}

function writeJson(file: string, value: unknown): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

// The key list is read on every peer request, so keep it in memory and
// reload only when the file changes (npm run pair -- revoke edits it directly).
let cache: { mtimeMs: number; keys: PeerKey[] } | null = null;
export function peerKeys(): PeerKey[] {
  let mtimeMs = 0;
  try {
    mtimeMs = fs.statSync(peersFile()).mtimeMs;
  } catch {
    return [];
  }
  if (!cache || cache.mtimeMs !== mtimeMs) {
    const data = readJson<{ keys?: PeerKey[] }>(peersFile(), {});
    cache = { mtimeMs, keys: Array.isArray(data.keys) ? data.keys : [] };
  }
  return cache.keys;
}

function saveKeys(keys: PeerKey[]): void {
  writeJson(peersFile(), { keys });
  cache = null;
}

/** Readable code with no look-alike letters, like "K7QX-M2PD". */
function newCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.randomBytes(8);
  const chars = [...bytes].map((b) => alphabet[b % alphabet.length]);
  return `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
}

const normalizeCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Make a pairing code. Called by the pair command, not over HTTP. */
export function createPairingCode(): { code: string; expiresAt: number } {
  const code = newCode();
  const expiresAt = Date.now() + PAIRING_MINUTES * 60 * 1000;
  const live = readJson<{ codes?: PairingCode[] }>(pairingFile(), {}).codes?.filter((c) => c.expiresAt > Date.now()) ?? [];
  writeJson(pairingFile(), { codes: [...live, { hash: sha256(normalizeCode(code)), expiresAt }] });
  return { code, expiresAt };
}

/** Use up a pairing code. True if it was valid. */
function consumePairingCode(code: string): boolean {
  const wanted = sha256(normalizeCode(code));
  const codes = readJson<{ codes?: PairingCode[] }>(pairingFile(), {}).codes ?? [];
  const live = codes.filter((c) => c.expiresAt > Date.now());
  const match = live.find((c) => c.hash.length === wanted.length && crypto.timingSafeEqual(Buffer.from(c.hash), Buffer.from(wanted)));
  const rest = live.filter((c) => c !== match);
  if (rest.length !== codes.length) writeJson(pairingFile(), { codes: rest });
  return Boolean(match);
}

/** Trade a pairing code for a new peer key. Returns null if the code is wrong or used. */
export function redeemPairingCode(code: unknown, name: unknown): { id: string; key: string } | null {
  if (typeof code !== "string" || !consumePairingCode(code)) return null;
  const key = KEY_PREFIX + crypto.randomBytes(32).toString("base64url");
  const id = crypto.randomBytes(4).toString("hex");
  const label = typeof name === "string" && name.trim() ? name.trim().slice(0, 80) : "another machine";
  saveKeys([...peerKeys(), { id, name: label, hash: sha256(key), createdAt: Date.now(), lastUsedAt: null }]);
  return { id, key };
}

export function revokePeerKey(id: string): boolean {
  const keys = peerKeys();
  const rest = keys.filter((k) => k.id !== id);
  if (rest.length === keys.length) return false;
  saveKeys(rest);
  return true;
}

function bearer(req: IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (typeof header !== "string") return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match && match[1]!.startsWith(KEY_PREFIX) ? match[1]! : null;
}

/** The peer key a request carries, if it is a valid one. */
export function peerOf(req: IncomingMessage): PeerKey | null {
  const token = bearer(req);
  if (!token) return null;
  const hash = sha256(token);
  const found = peerKeys().find((k) => k.hash.length === hash.length && crypto.timingSafeEqual(Buffer.from(k.hash), Buffer.from(hash)));
  if (!found) return null;
  // Note when it was last used, at most once a minute so busy sessions don't keep writing.
  if (!found.lastUsedAt || Date.now() - found.lastUsedAt > 60_000) {
    found.lastUsedAt = Date.now();
    try {
      saveKeys(peerKeys().map((k) => (k.id === found.id ? { ...k, lastUsedAt: found.lastUsedAt } : k)));
    } catch {
      // not worth failing a request over
    }
  }
  return found;
}
