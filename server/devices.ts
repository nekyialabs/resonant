import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { IncomingMessage } from "node:http";
import { config } from "./config.js";
import { KeyStore, type StoredKey } from "./key-store.js";

// Your own devices that aren't a browser: the iPhone app. A device key is yours, like a
// signed-in page: it can manage machines and relay through this one to the others, which a
// peer key (another machine, peers.ts) can't.
//
//   Settings › Devices › Add iPhone app   makes a pairing code (10 minutes, one use) shown as a QR code
//   POST /api/devices/pair               trades that code for a device key, kept here only as a hash
//
// The app sends it as "Authorization: Bearer resdev_...". Revoking it in Settings stops it at once.

const PAIRING_MINUTES = 10;

export type DeviceKey = StoredKey;

const store = new KeyStore({
  keysFile: () => path.join(config.dataDir, "devices.json"),
  pairingFile: () => path.join(config.dataDir, "device-pairing.json"),
  prefix: "resdev_",
  fallbackName: "iPhone",
});

export const deviceKeys = (): DeviceKey[] => store.keys();

/**
 * Whether Settings lists Devices. The iPhone app isn't ready for everyone yet, so its page stays
 * out of the menu until an iPhone has been connected here once (it stays listed after a revoke
 * or a new password, to connect it again), or RESONANT_IPHONE_APP=1 is set in .env.
 */
export const devicesListed = (): boolean => process.env.RESONANT_IPHONE_APP === "1" || fs.existsSync(path.join(config.dataDir, "devices.json"));

/** A pairing code for the QR code. Nobody types it, so it's long and random. */
export function createDevicePairing(): { code: string; expiresAt: number } {
  const code = crypto.randomBytes(24).toString("base64url");
  return { code, expiresAt: store.addCode(code, PAIRING_MINUTES) };
}

/** Throw away a code that wasn't used (the dialog showing it was closed). */
export const cancelDevicePairing = (code: string): boolean => store.consumeCode(code);

export const redeemDevicePairing = (code: unknown, name: unknown) => store.redeem(code, name);

export const renameDevice = (id: string, name: string): boolean => store.rename(id, name);

const revokedListeners: ((ids: string[]) => void)[] = [];
/** index.ts closes a revoked device's open sockets. */
export function onDevicesRevoked(fn: (ids: string[]) => void): void {
  revokedListeners.push(fn);
}
const revoked = (ids: string[]) => {
  if (ids.length) for (const fn of revokedListeners) fn(ids);
};

export function revokeDevice(id: string): boolean {
  if (!store.revoke(id)) return false;
  revoked([id]);
  return true;
}

/** Every device but `keep` (when the password changes). */
export function revokeAllDevices(keep?: string): string[] {
  const ids = store.revokeAll(keep);
  revoked(ids);
  return ids;
}

/** The device key a request carries, if it is a valid one. */
export const deviceOf = (req: IncomingMessage): DeviceKey | null => store.of(req);

export const deviceExists = (id: string): boolean => store.has(id);
