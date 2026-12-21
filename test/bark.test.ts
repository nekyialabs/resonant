import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { AddressInfo } from "node:net";
import "./helpers.ts";

// Alerts for the iPhone app through Bark: what Bark's server gets is locked, what the iPhone opens
// is the alert and its link, and each iPhone sets up only its own.

const express = (await import("express")).default;
const auth = await import("../server/auth.ts");
const devices = await import("../server/devices.ts");
const push = await import("../server/push.ts");
const bark = await import("../server/bark.ts");

// A stand-in for Bark's server: keeps what it's sent, and knows one key.
const KEY = "wrenBarkKey0123456789";
const LOCK = "aB3dE5gH7jK9mN1p";
const got: Record<string, string>[] = [];
const barkServer = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const message = JSON.parse(body) as Record<string, string>;
    const known = req.url === "/push" && message.device_key === KEY;
    if (known) got.push(message);
    res.writeHead(known ? 200 : 400, { "content-type": "application/json" });
    res.end(
      JSON.stringify(
        known ? { code: 200, message: "success" } : { code: 400, message: "failed to get device token: failed to get [x] device token from database" },
      ),
    );
  });
});
barkServer.listen(0, "127.0.0.1");
await new Promise((resolve) => barkServer.once("listening", resolve));
const barkAt = `http://127.0.0.1:${(barkServer.address() as AddressInfo).port}`;

const app = express();
app.use(express.json());
app.post("/api/login", (req, res) => {
  auth.setSessionCookie(req, res);
  res.json({ ok: true });
});
push.registerPush(app);
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => {
  server.close();
  barkServer.close();
});

const cookie = (await fetch(`${base}/api/login`, { method: "POST" })).headers.get("set-cookie")!.split(";")[0]!;
const send = (route: string, method: string, headers: Record<string, string>, body?: unknown) =>
  fetch(base + route, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
const phone = devices.redeemDevicePairing(devices.createDevicePairing().code, "Wren's iPhone")!;
const asPhone = (route: string, method = "GET", body?: unknown, key = phone.key) => send(route, method, { authorization: `Bearer ${key}` }, body);
const asPage = (route: string, method = "GET", body?: unknown) => send(route, method, { cookie }, body);

const open = (m: Record<string, string>, lock = LOCK): Record<string, string> => {
  const d = crypto.createDecipheriv("aes-128-cbc", Buffer.from(lock), Buffer.from(m.iv!));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(m.ciphertext!, "base64")), d.final()]).toString("utf8"));
};
const alert = (over: Partial<Parameters<typeof push.sendPush>[0]> = {}) =>
  bark.sendBark({ kind: "done", title: "Wren replied · Watering timer", body: "Bed C waters at 06:30 now.", sessionId: "s-1", ...over });
const setUp = (body: Record<string, unknown> = {}, key = phone.key) =>
  asPhone("/api/bark", "PUT", { address: `${barkAt}/${KEY}/Example`, lock: LOCK, ...body }, key);

beforeEach(async () => {
  got.length = 0;
  await asPhone("/api/bark/looking", "POST", {});
});

test("reads what Bark's copy buttons give", () => {
  assert.deepEqual(bark.parseBarkAddress(`https://api.day.app/${KEY}`), { server: "https://api.day.app", key: KEY });
  assert.deepEqual(bark.parseBarkAddress(` https://api.day.app/${KEY}/Body%20text?group=x \n`), { server: "https://api.day.app", key: KEY });
  assert.deepEqual(bark.parseBarkAddress(`curl https://bark.example.com/push-here/${KEY}/hi`), { server: "https://bark.example.com/push-here", key: KEY });
  assert.deepEqual(bark.parseBarkAddress(KEY), { server: "https://api.day.app", key: KEY });
  for (const no of ["", "hello there", "https://example.com/", "ftp://api.day.app/x", `https://me:pw@api.day.app/${KEY}`, 5, null])
    assert.equal(bark.parseBarkAddress(no), null, String(no));
});

test("only the iPhone app sets up alerts, with an address and a lock that make sense", async () => {
  assert.equal((await send("/api/bark", "GET", {})).status, 403);
  assert.equal((await asPage("/api/bark", "PUT", { address: KEY, lock: LOCK })).status, 403);
  assert.equal((await setUp({ address: "nonsense" })).status, 400);
  assert.equal((await setUp({ lock: "short" })).status, 400);
  assert.equal((await asPhone("/api/bark/test", "POST")).status, 404);
  const res = await setUp();
  assert.equal(res.status, 200);
  const state = await res.text();
  assert.ok(!state.includes(LOCK) && !state.includes(KEY), "neither the lock nor the key comes back");
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(process.env.DATA_DIR!, "bark.json")).mode & 0o777, 0o600);
});

test("Bark's server sees nothing of an alert; the iPhone opens it, and its link leads to the chat", async () => {
  await alert({ machine: "m1" });
  assert.equal(got.length, 1);
  assert.deepEqual(Object.keys(got[0]!).sort(), ["ciphertext", "device_key", "id", "iv"]);
  assert.ok(!JSON.stringify(got[0]).includes("s-1"));
  const said = open(got[0]!);
  assert.equal(said.title, "Wren replied · Watering timer");
  assert.equal(said.url, "resonant://session?machine=m1&id=s-1");
  assert.equal(said.level, "active");
  await alert();
  assert.notEqual(got[1]!.iv, got[0]!.iv, "a fresh iv each time");
  assert.equal(got[1]!.id, got[0]!.id, "a newer alert replaces the older one for the same chat");
});

test("an approval shows through Focus, and is taken down when answered elsewhere", async () => {
  await alert({ kind: "approval", requestId: "r1", title: "Needs approval" });
  assert.equal(open(got[0]!).level, "timeSensitive");
  await alert({ kind: "resolved", requestId: "other" });
  assert.equal(got.length, 1, "another approval's answer leaves it up");
  await alert({ kind: "resolved", requestId: "r1" });
  assert.deepEqual(got[1], { device_key: KEY, id: got[0]!.id, delete: "1" });
  await alert({ kind: "approval", requestId: "r2" });
  await alert();
  await alert({ kind: "resolved", requestId: "r2" });
  assert.equal(got.length, 4, "the newer alert that took its place stays");
});

test("the switches, quiet hours, and the chat on screen", async () => {
  const quiet = { on: false, from: "00:00", to: "23:59" };
  assert.equal((await asPhone("/api/bark", "PATCH", { prefs: { approval: true, done: false, failed: true, quiet, timeZone: "UTC" } })).status, 200);
  await alert();
  assert.equal(got.length, 0, "finished turns are off");
  await asPhone("/api/bark", "PATCH", {
    prefs: { approval: true, done: true, failed: true, quiet: { on: true, from: "00:00", to: "24:00" }, timeZone: "UTC" },
  });
  // "24:00" reads as midnight, so from and to are the same and nothing is quiet.
  await alert();
  assert.equal(open(got[0]!).level, "active");
  const hour = new Date().getUTCHours();
  const at = (h: number) => `${String((h + 24) % 24).padStart(2, "0")}:00`;
  await asPhone("/api/bark", "PATCH", {
    prefs: { approval: true, done: true, failed: true, quiet: { on: true, from: at(hour - 1), to: at(hour + 2) }, timeZone: "UTC" },
  });
  await alert({ kind: "approval", requestId: "r9" });
  assert.equal(open(got[1]!).level, "passive");
  await asPhone("/api/bark", "PATCH", { prefs: { approval: true, done: true, failed: true, quiet, timeZone: "UTC" } });
  got.length = 0;
  await asPhone("/api/bark/looking", "POST", { machine: "local", sessionId: "s-1" });
  await alert();
  assert.equal(got.length, 0, "that chat is on the screen");
  await alert({ sessionId: "s-2" });
  await alert({ machine: "m1" });
  assert.equal(got.length, 2, "another chat, and the same id on another machine, still tell");
  await asPhone("/api/bark/looking", "POST", {});
  await alert();
  assert.equal(got.length, 3, "and so does this one once the app is left");
});

test("a key Bark doesn't know is said in words, and clears once an alert goes", async () => {
  await setUp({ address: `${barkAt}/someOtherKey0123456789` });
  const res = await asPhone("/api/bark/test", "POST");
  assert.equal(res.status, 502);
  assert.match(((await res.json()) as { error: string }).error, /Set Bark up again/);
  assert.match(((await (await asPhone("/api/bark")).json()) as { error: string }).error, /Set Bark up again/);
  await setUp();
  const ok = (await (await asPhone("/api/bark/test", "POST")).json()) as { error: string | null; lastSentAt: number };
  assert.equal(ok.error, null);
  assert.ok(ok.lastSentAt);
  assert.equal(open(got.at(-1)!).url, "resonant://open");
});

test("the web page lists it, can test, rename and remove it", async () => {
  type List = { devices: { id: string; name: string; browser: string }[] };
  const { devices: list } = (await (await asPage("/api/push/devices")).json()) as List;
  assert.deepEqual([list.length, list[0]!.name, list[0]!.browser], [1, "Wren's iPhone", "Bark"]);
  assert.equal((await asPage(`/api/push/devices/${list[0]!.id}/test`, "POST")).status, 200);
  assert.equal(got.length, 1);
  const renamed = (await (await asPage(`/api/push/devices/${list[0]!.id}`, "POST", { name: "Robin's iPhone" })).json()) as List;
  assert.equal(renamed.devices[0]!.name, "Robin's iPhone");
  const left = (await (await asPage(`/api/push/devices/${list[0]!.id}`, "DELETE")).json()) as List;
  assert.equal(left.devices.length, 0);
  assert.equal(bark.hasBark(), false);
});

test("connecting again keeps one entry for the same iPhone, and revoking the device ends its alerts", async () => {
  await setUp();
  const again = devices.redeemDevicePairing(devices.createDevicePairing().code, "Wren's iPhone")!;
  await setUp({}, again.key);
  await alert();
  assert.equal(got.length, 1, "not one per device key");
  devices.revokeDevice(again.id);
  await alert();
  assert.equal(got.length, 1);
  assert.equal(bark.hasBark(), false);
});
