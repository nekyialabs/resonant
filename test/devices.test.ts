import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import "./helpers.ts";

// The iPhone app's device keys: a QR code from Settings › Devices, traded once for a key that
// counts as you (machines, relay), unlike another machine's peer key. Revoking it stops it at once.

const express = (await import("express")).default;
const auth = await import("../server/auth.ts");
const devices = await import("../server/devices.ts");
const peers = await import("../server/peers.ts");
const { registerDevices, phoneAddress, pairingLink } = await import("../server/device-routes.ts");

const app = express();
app.use(express.json());
app.use("/api", auth.refuseOtherOrigins);
app.post("/api/login", (req, res) => {
  auth.setSessionCookie(req, res);
  res.json({ ok: true });
});
// Stand-ins for an owner-only route (machines, the relay) and one any signed-in caller may use.
app.get("/api/owner-only", auth.requireOwner, (_req, res) => res.json({ ok: true }));
app.get("/api/signed-in", auth.requireAuth, (_req, res) => res.json({ ok: true }));
registerDevices(app, { address: async (origin) => (origin === "http://localhost:3199" ? null : "https://studio-pc.example.ts.net") });
const server = http.createServer(app);
server.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());

const cookie = (await fetch(`${base}/api/login`, { method: "POST" })).headers.get("set-cookie")!.split(";")[0]!;
const call = (p: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) =>
  fetch(base + p, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", ...init.headers },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
const asOwner = (p: string, init: { method?: string; body?: unknown } = {}) => call(p, { ...init, headers: { cookie } });
const asKey = (key: string, p: string, init: { method?: string; body?: unknown } = {}) => call(p, { ...init, headers: { authorization: `Bearer ${key}` } });

const newQr = async (origin = "https://studio-pc.example.ts.net") => {
  const res = await asOwner("/api/devices/pairing", { method: "POST", body: { origin } });
  assert.equal(res.status, 200);
  return (await res.json()) as { link: string; code: string; server: string; expiresAt: number };
};
const pair = (code: string, name = "Wren's iPhone") => call("/api/devices/pair", { method: "POST", body: { code, name } });

const listed = async () => ((await (await asOwner("/api/devices")).json()) as { listed: boolean }).listed;

test("Settings lists Devices only where the iPhone app is in use, or when .env asks for it", async () => {
  assert.equal(await listed(), false, "no iPhone was ever connected here");
  process.env.RESONANT_IPHONE_APP = "1";
  assert.equal(await listed(), true);
  delete process.env.RESONANT_IPHONE_APP;
  assert.equal(await listed(), false);
});

test("the QR code holds a resonant:// link with the address and a long one-time code", async () => {
  const qr = await newQr();
  const link = new URL(qr.link);
  assert.equal(link.protocol, "resonant:");
  assert.equal(link.searchParams.get("server"), "https://studio-pc.example.ts.net");
  assert.equal(link.searchParams.get("code"), qr.code);
  assert.ok(qr.code.length >= 32, "nobody types it, so it can be long");
  assert.ok(qr.expiresAt - Date.now() <= 10 * 60 * 1000 && qr.expiresAt - Date.now() > 9 * 60 * 1000, "it lasts 10 minutes");
  assert.equal(pairingLink("https://a.example", "x y"), "resonant://pair?v=1&server=https%3A%2F%2Fa.example&code=x%20y");
});

test("only a signed-in person can make a QR code or see devices", async () => {
  assert.equal((await call("/api/devices/pairing", { method: "POST", body: {} })).status, 401);
  assert.equal((await call("/api/devices")).status, 401);
  // Another machine's peer key can't either.
  const { code } = peers.createPairingCode();
  const peer = peers.redeemPairingCode(code, "studio-pc")!;
  assert.equal((await asKey(peer.key, "/api/devices")).status, 403);
  assert.equal((await asKey(peer.key, "/api/devices/pairing", { method: "POST", body: {} })).status, 403);
  peers.revokePeerKey(peer.id);
});

test("a page open at localhost can't make a code the phone could use", async () => {
  const res = await asOwner("/api/devices/pairing", { method: "POST", body: { origin: "http://localhost:3199" } });
  assert.equal(res.status, 409);
  assert.match(((await res.json()) as { error: string }).error, /Tailscale/);
});

test("the address: the page's own unless it's localhost, then the configured or Tailscale one", async () => {
  const none = async () => null;
  assert.equal(await phoneAddress("https://studio-pc.example.ts.net", none), "https://studio-pc.example.ts.net");
  assert.equal(await phoneAddress("https://studio-pc.example.ts.net/some/page", none), "https://studio-pc.example.ts.net");
  assert.equal(await phoneAddress("http://localhost:3199", none), null);
  assert.equal(await phoneAddress("http://127.0.0.1:3199", async () => "https://tail.example"), "https://tail.example");
  assert.equal(await phoneAddress("javascript:alert(1)", none), null);
  process.env.RESONANT_PUBLIC_URL = "https://vps.example.ts.net/";
  try {
    assert.equal(await phoneAddress("http://localhost:3199", none), "https://vps.example.ts.net");
  } finally {
    delete process.env.RESONANT_PUBLIC_URL;
  }
});

test("a wrong code gets no key", async () => {
  const res = await pair("not-a-real-code");
  assert.equal(res.status, 401);
  assert.equal(devices.deviceKeys().length, 0);
});

let deviceKey = "";
let deviceId = "";

test("the code works once and gives a device key that counts as you", async () => {
  const qr = await newQr();
  const res = await pair(qr.code);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const body = (await res.json()) as { id: string; key: string; name: string };
  assert.match(body.key, /^resdev_/);
  assert.equal(body.name, "Wren's iPhone");
  deviceKey = body.key;
  deviceId = body.id;
  assert.equal((await pair(qr.code)).status, 401, "used once already");

  // Owner-level: machines and the relay, which a peer key can't reach.
  assert.equal((await asKey(deviceKey, "/api/owner-only")).status, 200);
  assert.equal((await asKey(deviceKey, "/api/signed-in")).status, 200);
  // A POST with no Origin, as a native app sends, gets through.
  assert.equal((await asKey(deviceKey, "/api/devices/session", { method: "POST" })).status, 200);

  // The list never shows the key or its hash; the app sees which entry is itself.
  const list = (await (await asKey(deviceKey, "/api/devices")).json()) as { devices: Record<string, unknown>[] };
  assert.equal(list.devices.length, 1);
  assert.equal(list.devices[0]!.current, true);
  assert.equal(list.devices[0]!.hash, undefined);
  assert.ok(!JSON.stringify(list).includes(deviceKey));
  assert.ok(typeof list.devices[0]!.lastUsedAt === "number", "last used is noted");
  const fromPage = (await (await asOwner("/api/devices")).json()) as { devices: { current: boolean }[] };
  assert.equal(fromPage.devices[0]!.current, false);
  assert.equal(await listed(), true, "an iPhone is connected now");
});

test("a peer key never passes for a device key, or the other way round", async () => {
  const swapped = deviceKey.replace(/^resdev_/, "clodk_");
  assert.equal((await asKey(swapped, "/api/signed-in")).status, 401);
  const { code } = peers.createPairingCode();
  assert.equal((await pair(code)).status, 401, "a machine pairing code isn't a device code");
});

test("closing the QR dialog throws its code away", async () => {
  const qr = await newQr();
  assert.equal((await asOwner("/api/devices/pairing", { method: "DELETE", body: { code: qr.code } })).status, 200);
  assert.equal((await pair(qr.code)).status, 401);
});

test("rename from Settings", async () => {
  const res = await asOwner(`/api/devices/${deviceId}`, { method: "PATCH", body: { name: "Wren's phone" } });
  assert.equal(res.status, 200);
  assert.equal(devices.deviceKeys()[0]!.name, "Wren's phone");
  assert.equal((await asOwner(`/api/devices/${deviceId}`, { method: "PATCH", body: { name: " " } })).status, 400);
  assert.equal((await asOwner("/api/devices/nope", { method: "PATCH", body: { name: "x" } })).status, 404);
});

test("the key trades for a day's cookie, and revoking stops both at once", async () => {
  const res = await asKey(deviceKey, "/api/devices/session", { method: "POST" });
  const body = (await res.json()) as { cookie: { name: string; value: string; expiresAt: number } };
  const fromHeader = res.headers.get("set-cookie")!.split(";")[0]!;
  assert.equal(fromHeader, `${body.cookie.name}=${encodeURIComponent(body.cookie.value)}`);
  assert.ok(body.cookie.expiresAt - Date.now() <= 24 * 60 * 60 * 1000);
  const viaCookie = () => call("/api/signed-in", { headers: { cookie: fromHeader } }).then((r) => r.status);
  assert.equal(await viaCookie(), 200);
  // Only a device key trades; a person's cookie doesn't.
  assert.equal((await asOwner("/api/devices/session", { method: "POST" })).status, 401);

  const revoked: string[][] = [];
  devices.onDevicesRevoked((ids) => revoked.push(ids));
  assert.equal((await asOwner(`/api/devices/${deviceId}`, { method: "DELETE" })).status, 200);
  assert.deepEqual(revoked, [[deviceId]], "open sockets are told to close");
  assert.equal((await asKey(deviceKey, "/api/signed-in")).status, 401);
  assert.equal(await viaCookie(), 401, "its cookie stops with it");
  assert.equal((await call("/api/signed-in", { headers: { cookie } })).status, 200, "a person's sign-in is untouched");
  assert.equal((await asOwner(`/api/devices/${deviceId}`, { method: "DELETE" })).status, 404);
});

test("signing out in the app gives its key back", async () => {
  const { key } = (await (await pair((await newQr()).code)).json()) as { key: string };
  assert.equal((await asKey(key, "/api/devices/forget", { method: "POST" })).status, 200);
  assert.equal((await asKey(key, "/api/signed-in")).status, 401);
  assert.equal((await call("/api/devices/forget", { method: "POST" })).status, 401);
});

test("a new password disconnects every iPhone app but the one that changed it", async () => {
  const a = (await (await pair((await newQr()).code, "one")).json()) as { id: string; key: string };
  const b = (await (await pair((await newQr()).code, "two")).json()) as { id: string; key: string };
  devices.revokeAllDevices(a.id);
  assert.equal((await asKey(a.key, "/api/signed-in")).status, 200);
  assert.equal((await asKey(b.key, "/api/signed-in")).status, 401);
  devices.revokeAllDevices();
  assert.equal(devices.deviceKeys().length, 0);
});
