import crypto from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage } from "node:http";

// Long random keys traded once for a one-time pairing code, kept only as hashes. Two kinds use
// this: peer keys (another machine reaching this one, peers.ts) and device keys (the iPhone app,
// devices.ts). Each kind has its own files and its own key prefix, so one is never taken for the other.

export interface StoredKey {
  id: string;
  /** What holds the key, as it named itself when pairing (or as renamed since). */
  name: string;
  hash: string;
  createdAt: number;
  lastUsedAt: number | null;
}

interface PairingCode {
  hash: string;
  expiresAt: number;
}

export const sha256 = (value: string) => crypto.createHash("sha256").update(value).digest("hex");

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

function hashesMatch(a: string, b: string): boolean {
  return a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

export class KeyStore {
  // The key list is read on every request that carries a key, so keep it in memory and
  // reload only when the file changes (npm run pair -- revoke edits it directly).
  private cache: { mtimeMs: number; keys: StoredKey[] } | null = null;

  constructor(
    private readonly opts: {
      keysFile: () => string;
      pairingFile: () => string;
      prefix: string;
      /** Codes are hashed after this, so "k7qx m2pd" and "K7QX-M2PD" are the same code. */
      normalizeCode?: (code: string) => string;
      fallbackName: string;
    },
  ) {}

  private normalize(code: string): string {
    return this.opts.normalizeCode ? this.opts.normalizeCode(code) : code.trim();
  }

  keys(): StoredKey[] {
    let mtimeMs: number;
    try {
      mtimeMs = fs.statSync(this.opts.keysFile()).mtimeMs;
    } catch {
      return [];
    }
    if (!this.cache || this.cache.mtimeMs !== mtimeMs) {
      const data = readJson<{ keys?: StoredKey[] }>(this.opts.keysFile(), {});
      this.cache = { mtimeMs, keys: Array.isArray(data.keys) ? data.keys : [] };
    }
    return this.cache.keys;
  }

  private save(keys: StoredKey[]): void {
    writeJson(this.opts.keysFile(), { keys });
    this.cache = null;
  }

  /** Keep a new pairing code (hashed) until it's used or `minutes` pass. */
  addCode(code: string, minutes: number): number {
    const expiresAt = Date.now() + minutes * 60 * 1000;
    const live = readJson<{ codes?: PairingCode[] }>(this.opts.pairingFile(), {}).codes?.filter((c) => c.expiresAt > Date.now()) ?? [];
    writeJson(this.opts.pairingFile(), { codes: [...live, { hash: sha256(this.normalize(code)), expiresAt }] });
    return expiresAt;
  }

  /** Use up a pairing code. True if it was valid. */
  consumeCode(code: string): boolean {
    const wanted = sha256(this.normalize(code));
    const codes = readJson<{ codes?: PairingCode[] }>(this.opts.pairingFile(), {}).codes ?? [];
    const live = codes.filter((c) => c.expiresAt > Date.now());
    const match = live.find((c) => hashesMatch(c.hash, wanted));
    const rest = live.filter((c) => c !== match);
    if (rest.length !== codes.length) writeJson(this.opts.pairingFile(), { codes: rest });
    return Boolean(match);
  }

  /** Trade a pairing code for a new key. Null if the code is wrong, used or expired. */
  redeem(code: unknown, name: unknown): { id: string; key: string; name: string } | null {
    if (typeof code !== "string" || !code || !this.consumeCode(code)) return null;
    const key = this.opts.prefix + crypto.randomBytes(32).toString("base64url");
    const id = crypto.randomBytes(4).toString("hex");
    const label = typeof name === "string" && name.trim() ? name.trim().slice(0, 80) : this.opts.fallbackName;
    this.save([...this.keys(), { id, name: label, hash: sha256(key), createdAt: Date.now(), lastUsedAt: null }]);
    return { id, key, name: label };
  }

  rename(id: string, name: string): boolean {
    const keys = this.keys();
    if (!keys.some((k) => k.id === id)) return false;
    this.save(keys.map((k) => (k.id === id ? { ...k, name: name.trim().slice(0, 80) || k.name } : k)));
    return true;
  }

  revoke(id: string): boolean {
    const keys = this.keys();
    const rest = keys.filter((k) => k.id !== id);
    if (rest.length === keys.length) return false;
    this.save(rest);
    return true;
  }

  /** Revoke every key but `keep`. Returns the ids revoked. */
  revokeAll(keep?: string): string[] {
    const keys = this.keys();
    const gone = keys.filter((k) => k.id !== keep).map((k) => k.id);
    if (gone.length) this.save(keys.filter((k) => k.id === keep));
    return gone;
  }

  /** The key a request carries as "Authorization: Bearer <prefix>...", if it is a valid one. */
  of(req: IncomingMessage): StoredKey | null {
    const header = req.headers.authorization;
    if (typeof header !== "string") return null;
    const match = /^Bearer\s+(\S+)$/i.exec(header);
    const token = match?.[1];
    if (!token || !token.startsWith(this.opts.prefix)) return null;
    const hash = sha256(token);
    const found = this.keys().find((k) => hashesMatch(k.hash, hash));
    if (!found) return null;
    // Note when it was last used, at most once a minute so busy sessions don't keep writing.
    if (!found.lastUsedAt || Date.now() - found.lastUsedAt > 60_000) {
      found.lastUsedAt = Date.now();
      try {
        this.save(this.keys().map((k) => (k.id === found.id ? { ...k, lastUsedAt: found.lastUsedAt } : k)));
      } catch {
        // not worth failing a request over
      }
    }
    return found;
  }

  has(id: string): boolean {
    return this.keys().some((k) => k.id === id);
  }
}
