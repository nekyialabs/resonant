import crypto from "node:crypto";
import path from "node:path";
import type { IncomingMessage } from "node:http";
import { config } from "./config.js";
import { KeyStore, type StoredKey } from "./key-store.js";

// This machine, seen from another Resonant. Another machine gets in with a peer key:
// a long random secret it received once, by trading a one-time pairing code.
//
//   npm run pair     writes a pairing code (10 minutes, one use) to data/pairing.json
//   POST /api/pair   trades that code for a peer key, kept here only as a hash
//
// A peer key is sent as "Authorization: Bearer clodk_...". It opens this machine's
// sessions, but not its machine list or its relay, so links never chain.

const PAIRING_MINUTES = 10;

export type PeerKey = StoredKey;

const store = new KeyStore({
  keysFile: () => path.join(config.dataDir, "peers.json"),
  pairingFile: () => path.join(config.dataDir, "pairing.json"),
  prefix: "clodk_",
  normalizeCode: (code) => code.toUpperCase().replace(/[^A-Z0-9]/g, ""),
  fallbackName: "another machine",
});

export const peerKeys = (): PeerKey[] => store.keys();

/** Readable code with no look-alike letters, like "K7QX-M2PD". */
function newCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.randomBytes(8);
  const chars = [...bytes].map((b) => alphabet[b % alphabet.length]);
  return `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
}

/** Make a pairing code. Called by the pair command, not over HTTP. */
export function createPairingCode(): { code: string; expiresAt: number } {
  const code = newCode();
  return { code, expiresAt: store.addCode(code, PAIRING_MINUTES) };
}

/** Trade a pairing code for a new peer key. Returns null if the code is wrong or used. */
export function redeemPairingCode(code: unknown, name: unknown): { id: string; key: string } | null {
  const issued = store.redeem(code, name);
  return issued && { id: issued.id, key: issued.key };
}

export const revokePeerKey = (id: string): boolean => store.revoke(id);

/** The peer key a request carries, if it is a valid one. */
export const peerOf = (req: IncomingMessage): PeerKey | null => store.of(req);
