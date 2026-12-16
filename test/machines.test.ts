import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { assistant, SESSION_A, user, writeSession } from "./helpers.ts";

const express = (await import("express")).default;
const { WebSocket, WebSocketServer } = await import("ws");
const auth = await import("../server/auth.ts");
const { registerExtras } = await import("../server/extras.ts");
const machines = await import("../server/machines.ts");
const peers = await import("../server/peers.ts");

writeSession("C--work-machines", SESSION_A, [
  user("machine test about otters"),
  assistant("m1", "claude-sonnet-5-5", { output_tokens: 10 }, "otters hold hands"),
]);

// One app plays both sides: it pairs with itself over HTTP, which runs the same
// code a second machine would. The data folder is shared, which is fine here.
const app = express();
app.use(express.json());
app.post("/api/login", (req, res) => {
  if (!auth.passwordMatches(req.body?.password)) {
    res.status(401).json({ error: "Wrong password" });
    return;
  }
  auth.setSessionCookie(req, res);
  res.json({ ok: true });
});
const { registerVersions } = await import("../server/versions.ts");
let busy = false;
registerVersions(app, { busy: () => busy, name: () => "test-box" });
app.get("/api/info", auth.requireAuth, (_req, res) => res.json({ hostname: "test-box", platform: "linux" }));
registerExtras(app);
const { Backdrops } = await import("../server/backdrops.ts");
const { registerBackdrops } = await import("../server/backdrop-routes.ts");
const backdropStore = new Backdrops((await import("node:fs")).mkdtempSync((await import("node:path")).join(process.env.DATA_DIR!, "..", "machine-backdrops-")));
registerBackdrops(app, backdropStore);
machines.registerMachines(app);
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (!auth.isAuthenticated(req)) {
    socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
    socket.destroy();
    return;
  }
  const machine = url.searchParams.get("machine");
  if (machine && machine !== machines.LOCAL) {
    if (peers.peerOf(req)) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }
    machines.bridgeSocket(wss, req, socket, head, machine);
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.send(JSON.stringify({ type: "hello" }));
    ws.on("message", (data) => {
      // A machine watching this one hears about its notifications.
      if (String(data) === JSON.stringify({ type: "watch" })) {
        ws.send(JSON.stringify({ type: "notice", notice: { kind: "done", title: "Claude replied · otters", body: "Done.", sessionId: SESSION_A } }));
        return;
      }
      ws.send(JSON.stringify({ type: "echo", data: String(data) }));
    });
  });
});
server.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());

const login = await fetch(`${base}/api/login`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ password: "test-password" }),
});
const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
const owner = (p: string, init: RequestInit = {}) =>
  fetch(base + p, { ...init, headers: { cookie, "content-type": "application/json", ...(init.headers as object) } });

test("relayed requests get time for slow work: files and speaking a long reply", () => {
  assert.equal(machines.relayTimeout(["sessions"], "GET"), 60_000);
  assert.equal(machines.relayTimeout(["sent", "x"], "GET"), 10 * 60_000);
  assert.equal(machines.relayTimeout(["speak"], "GET"), 60_000, "asking whether it can speak is quick");
  assert.ok(machines.relayTimeout(["speak"], "POST") >= 18 * 60_000, "a 4000-character reply can take a voice server minutes");
});

test("pairing links parse in the forms people paste", () => {
  assert.deepEqual(machines.parsePairingLink("https://vps.tail1.ts.net/#pair=K7QX-M2PD"), { url: "https://vps.tail1.ts.net", code: "K7QX-M2PD" });
  assert.deepEqual(machines.parsePairingLink("  vps.tail1.ts.net K7QXM2PD "), { url: "https://vps.tail1.ts.net", code: "K7QXM2PD" });
  assert.deepEqual(machines.parsePairingLink("http://100.64.0.2:3199#pair=K7QX-M2PD"), { url: "http://100.64.0.2:3199", code: "K7QX-M2PD" });
  assert.equal(machines.parsePairingLink("https://vps.tail1.ts.net/"), null);
  assert.equal(machines.parsePairingLink("javascript:alert(1)#pair=K7QX-M2PD"), null);
});

test("a wrong pairing code gets no key", async () => {
  const res = await fetch(`${base}/api/pair`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: "AAAA-AAAA", name: "intruder" }),
  });
  assert.equal(res.status, 401);
  assert.equal(peers.peerKeys().length, 0);
});

test("machine management needs a login", async () => {
  assert.equal((await fetch(`${base}/api/machines`)).status, 401);
  assert.equal((await fetch(`${base}/api/m/x/search?q=otters`)).status, 401);
});

let machineId = "";

test("adding a machine with its pairing link stores a key and shows it online", async () => {
  const { code } = peers.createPairingCode();
  const res = await owner("/api/machines", { method: "POST", body: JSON.stringify({ link: `${base}/#pair=${code}` }) });
  const body = (await res.json()) as { machine: { id: string; online: boolean; hostname: string } };
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.machine.online, true);
  assert.equal(body.machine.hostname, "test-box");
  machineId = body.machine.id;
  assert.equal(peers.peerKeys().length, 1);

  // The code works once.
  const again = await owner("/api/machines", { method: "POST", body: JSON.stringify({ link: `${base}/#pair=${code}` }) });
  assert.equal(again.status, 502);

  const list = (await (await owner("/api/machines")).json()) as { machines: { id: string; local: boolean; online: boolean }[] };
  assert.deepEqual(
    list.machines.map((m) => [m.id === machines.LOCAL, m.online]),
    [
      [true, true],
      [false, true],
    ],
  );
  // The key never reaches the page.
  assert.ok(!JSON.stringify(list).includes("clodk_"));
});

test("requests to /api/m/:id/ reach that machine's API", async () => {
  const res = await owner(`/api/m/${machineId}/search?q=otters&limit=5`);
  const body = (await res.json()) as { results: { sessionId: string }[] };
  assert.equal(res.status, 200);
  assert.equal(body.results[0]?.sessionId, SESSION_A);
  // What another machine answers can never run as this page.
  assert.match(res.headers.get("content-security-policy") ?? "", /sandbox/);
  assert.equal((await owner(`/api/m/nope/search?q=otters`)).status, 404);
});

test("a session's background picture is set, moved and shown through another machine", async () => {
  // A tiny real PNG (1×1, transparent).
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
  const at = `/api/m/${machineId}/sessions/${SESSION_A}/backdrop`;
  const put = await owner(`${at}?name=sea.png`, { method: "PUT", headers: { "content-type": "image/png" }, body: png });
  assert.equal(put.status, 200);
  const { backdrop } = (await put.json()) as { backdrop: { file: string } };
  assert.equal(backdropStore.get(SESSION_A)?.file, backdrop.file);
  const moved = await owner(at, { method: "PATCH", body: JSON.stringify({ position: { x: 10, y: 90 } }) });
  assert.deepEqual(((await moved.json()) as { backdrop: { position: unknown } }).backdrop.position, { x: 10, y: 90 });
  const pic = await owner(`/api/m/${machineId}/backdrops/${backdrop.file}`);
  assert.equal(pic.status, 200);
  assert.equal(pic.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await pic.arrayBuffer()), png);
  assert.equal((await owner(at, { method: "DELETE" })).status, 200);
  assert.equal(backdropStore.get(SESSION_A), null);
});

test("a peer key opens sessions but can't manage machines or relay further", async () => {
  const key = (await import("node:fs")).readFileSync((await import("node:path")).join(process.env.DATA_DIR!, "machines.json"), "utf8");
  const token = (JSON.parse(key) as { machines: { key: string }[] }).machines[0]!.key;
  const headers = { authorization: `Bearer ${token}` };
  assert.equal((await fetch(`${base}/api/search?q=otters`, { headers })).status, 200);
  assert.equal((await fetch(`${base}/api/machines`, { headers })).status, 403);
  assert.equal((await fetch(`${base}/api/m/${machineId}/search?q=otters`, { headers })).status, 403);
  assert.equal((await fetch(`${base}/api/peers`, { headers })).status, 403);
  assert.equal((await fetch(`${base}/api/search?q=otters`, { headers: { authorization: "Bearer clodk_wrong" } })).status, 401);
});

test("a page's WebSocket is piped through to the other machine", async () => {
  const ws = new WebSocket(`${base.replace("http", "ws")}/ws?machine=${machineId}`, { headers: { cookie } });
  const got: unknown[] = [];
  await new Promise<void>((resolve, reject) => {
    ws.on("message", (data) => {
      got.push(JSON.parse(String(data)));
      if (got.length === 1) ws.send("ping");
      if (got.length === 2) resolve();
    });
    ws.on("error", reject);
    setTimeout(() => reject(new Error("timed out")), 5000);
  });
  ws.close();
  assert.deepEqual(got, [{ type: "hello" }, { type: "echo", data: "ping" }]);
});

test("notifications from a paired machine reach this one, named after it", async () => {
  const got = await new Promise<{ machine: { id: string; name: string }; notice: { kind: string; sessionId: string } }>((resolve, reject) => {
    machines.startWatchers((machine, notice) => resolve({ machine, notice }));
    setTimeout(() => reject(new Error("no notice")), 5000);
  });
  assert.equal(got.machine.id, machineId);
  assert.equal(got.notice.kind, "done");
  assert.equal(got.notice.sessionId, SESSION_A);
});

test("renaming: a paired machine, and this one", async () => {
  assert.equal((await owner(`/api/machines/${machineId}`, { method: "PATCH", body: JSON.stringify({ name: "  vps  " }) })).status, 200);
  assert.equal((await owner(`/api/machines/${machineId}`, { method: "PATCH", body: JSON.stringify({ name: " " }) })).status, 400);
  assert.equal((await owner(`/api/machines/${machines.LOCAL}`, { method: "PATCH", body: JSON.stringify({ name: "desk-pc" }) })).status, 200);
  const list = (await (await owner("/api/machines")).json()) as { machines: { id: string; name: string }[] };
  assert.deepEqual(
    list.machines.map((m) => m.name),
    ["desk-pc", "vps"],
  );
  assert.equal(machines.localName(), "desk-pc");
  // An empty name goes back to the hostname.
  await owner(`/api/machines/${machines.LOCAL}`, { method: "PATCH", body: JSON.stringify({ name: "" }) });
  assert.notEqual(machines.localName(), "");
});

test("updating Claude Code says no while a session works, and to unknown targets", async () => {
  assert.equal((await owner("/api/versions/update", { method: "POST", body: JSON.stringify({ target: "nope" }) })).status, 400);
  busy = true;
  const res = await owner("/api/versions/update", { method: "POST", body: JSON.stringify({ target: "builtin" }) });
  busy = false;
  assert.equal(res.status, 409);
  assert.match(((await res.json()) as { error: string }).error, /session is working/);
});

test("a machine that's restarting is said in words, and its socket waits until it's back", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const file = path.join(process.env.DATA_DIR!, "machines.json");
  const saved = fs.readFileSync(file, "utf8");
  // Tailscale in front of a machine whose Resonant is down answers 502 with a page of its own.
  const proxy = http.createServer((_req, res) => res.writeHead(502, { "content-type": "text/html" }).end("<h1>502 Bad Gateway</h1>"));
  proxy.on("upgrade", (_req, socket) => socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"));
  proxy.listen(0, "127.0.0.1");
  await new Promise((resolve) => proxy.once("listening", resolve));
  // And one with nothing listening at all.
  const closed = http.createServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => closed.once("listening", resolve));
  const closedPort = (closed.address() as AddressInfo).port;
  await new Promise((resolve) => closed.close(resolve));
  const list = JSON.parse(saved) as { machines: object[] };
  const at = (port: number) => `http://127.0.0.1:${port}`;
  list.machines.push(
    { id: "restarting", name: "VPS", url: at((proxy.address() as AddressInfo).port), key: "clodk_x", addedAt: 0 },
    { id: "gone", name: "Laptop", url: at(closedPort), key: "clodk_y", addedAt: 0 },
  );
  fs.writeFileSync(file, JSON.stringify(list));
  try {
    for (const [id, name] of [
      ["restarting", "VPS"],
      ["gone", "Laptop"],
    ]) {
      const res = await owner(`/api/m/${id}/sessions`);
      assert.equal(res.status, 502);
      const body = (await res.json()) as { error: string; unreachable?: boolean };
      assert.equal(body.error, `${name} isn't answering right now. It may be restarting.`);
      assert.equal(body.unreachable, true);
      // The page's socket isn't opened while the machine can't be reached: it keeps retrying.
      const status = await new Promise<number | string>((resolve) => {
        const ws = new WebSocket(`${base.replace("http", "ws")}/ws?machine=${id}`, { headers: { cookie } });
        ws.on("open", () => {
          ws.close();
          resolve("opened");
        });
        ws.on("unexpected-response", (_req, r) => resolve(r.statusCode ?? 0));
        ws.on("error", () => resolve("error"));
      });
      assert.equal(status, 502);
    }
  } finally {
    fs.writeFileSync(file, saved);
    proxy.close();
  }
});

test("forgetting a machine revokes its key there too", async () => {
  const res = await owner(`/api/machines/${machineId}`, { method: "DELETE" });
  assert.deepEqual(await res.json(), { ok: true, revoked: true });
  assert.equal(peers.peerKeys().length, 0);
  const list = (await (await owner("/api/machines")).json()) as { machines: unknown[] };
  assert.equal(list.machines.length, 1);
});
