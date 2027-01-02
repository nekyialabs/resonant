import { execFile } from "node:child_process";
import type { Express, Request } from "express";
import { clearFailures, loginAllowed, recordFailure, requireOwner, setSessionCookie } from "./auth.js";
import { cancelDevicePairing, createDevicePairing, deviceKeys, deviceOf, devicesListed, redeemDevicePairing, renameDevice, revokeDevice } from "./devices.js";
import { localName } from "./machines.js";

// Settings › Devices: connect the iPhone app with a QR code, list devices, rename, revoke.
// What the app itself calls: /api/devices/pair (the code for a key), /api/devices/session (the key
// for a cookie its web views can use), /api/devices/forget (sign out, giving the key back).

/** The link the QR code holds. The app opens it, and only it knows the resonant:// scheme. */
export const pairingLink = (server: string, code: string) => `resonant://pair?v=1&server=${encodeURIComponent(server)}&code=${encodeURIComponent(code)}`;

const isLoopback = (host: string) => /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i.test(host);

/** This machine's Tailscale HTTPS name, if Tailscale is up. */
function tailscaleName(): Promise<string | null> {
  return new Promise((resolve) => {
    execFile("tailscale", ["status", "--json"], { encoding: "utf8", timeout: 5000 }, (err, out) => {
      if (err) return resolve(null);
      try {
        const name = (JSON.parse(out) as { Self?: { DNSName?: string } }).Self?.DNSName;
        resolve(name ? `https://${name.replace(/\.$/, "")}` : null);
      } catch {
        resolve(null);
      }
    });
  });
}

/**
 * The address the iPhone should use: the one this page was opened at, unless that is
 * localhost, which means nothing on the phone. Then RESONANT_PUBLIC_URL or the Tailscale name.
 */
export async function phoneAddress(pageOrigin: unknown, fallback: () => Promise<string | null> = tailscaleName): Promise<string | null> {
  if (typeof pageOrigin === "string") {
    try {
      const url = new URL(pageOrigin);
      if ((url.protocol === "https:" || url.protocol === "http:") && !isLoopback(url.hostname)) return url.origin;
    } catch {
      // not an address
    }
  }
  if (process.env.RESONANT_PUBLIC_URL) return process.env.RESONANT_PUBLIC_URL.replace(/\/+$/, "");
  return fallback();
}

const listFor = (req: Request) => {
  const current = deviceOf(req)?.id ?? null;
  return deviceKeys().map(({ hash: _hash, ...rest }) => ({ ...rest, current: rest.id === current }));
};

export function registerDevices(app: Express, opts: { address?: (pageOrigin: unknown) => Promise<string | null> } = {}): void {
  const address = opts.address ?? phoneAddress;

  app.get("/api/devices", requireOwner, (req, res) => {
    res.json({ devices: listFor(req), listed: devicesListed() });
  });

  // A new QR code. The page says where it was opened, so the phone gets the same address.
  app.post("/api/devices/pairing", requireOwner, async (req, res) => {
    const server = await address(req.body?.origin);
    if (!server) {
      res.status(409).json({ error: "This page is open at localhost, which an iPhone can't reach. Open Resonant at its Tailscale address and try again." });
      return;
    }
    const { code, expiresAt } = createDevicePairing();
    res.setHeader("Cache-Control", "no-store");
    res.json({ link: pairingLink(server, code), code, server, expiresAt, machine: localName() });
  });

  app.delete("/api/devices/pairing", requireOwner, (req, res) => {
    if (typeof req.body?.code === "string") cancelDevicePairing(req.body.code);
    res.json({ ok: true });
  });

  // The app trades the code from the QR code for its key. No sign-in: the code is the proof.
  app.post("/api/devices/pair", (req, res) => {
    const ip = req.ip ?? "unknown";
    if (!loginAllowed(ip)) {
      res.status(429).json({ error: "Too many attempts. Try again in a few minutes." });
      return;
    }
    const issued = redeemDevicePairing(req.body?.code, req.body?.name);
    if (!issued) {
      recordFailure(ip);
      res.status(401).json({ error: "That code is used or expired. Show a new one in Settings › Devices." });
      return;
    }
    clearFailures(ip);
    res.setHeader("Cache-Control", "no-store");
    res.json({ id: issued.id, key: issued.key, name: issued.name, machine: localName() });
  });

  // A sign-in cookie for the app's web views (Preview, artifacts), which can't send the key.
  // It lasts a day and stops working when the device is revoked.
  app.post("/api/devices/session", (req, res) => {
    const device = deviceOf(req);
    if (!device) {
      res.status(401).json({ error: "Not signed in" });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.json({ cookie: setSessionCookie(req, res, device.id) });
  });

  // Signing out in the app gives its key back.
  app.post("/api/devices/forget", (req, res) => {
    const device = deviceOf(req);
    if (!device) {
      res.status(401).json({ error: "Not signed in" });
      return;
    }
    revokeDevice(device.id);
    res.json({ ok: true });
  });

  app.patch("/api/devices/:id", requireOwner, (req, res) => {
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    if (!name) {
      res.status(400).json({ error: "Give it a name" });
      return;
    }
    if (!renameDevice(String(req.params.id), name)) {
      res.status(404).json({ error: "No such device" });
      return;
    }
    res.json({ devices: listFor(req) });
  });

  app.delete("/api/devices/:id", requireOwner, (req, res) => {
    if (!revokeDevice(String(req.params.id))) {
      res.status(404).json({ error: "No such device" });
      return;
    }
    res.json({ devices: listFor(req) });
  });
}
