import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { tmp, SESSION_A } from "./helpers.ts";

// The side panel's real terminal: shells run by node-pty, behind the sign-in, off for paired
// machines until switched on here, with the scrollback replayed to a page that comes back.

const express = (await import("express")).default;
const { WebSocket } = await import("ws");
const auth = await import("../server/auth.ts");
const peers = await import("../server/peers.ts");
const settings = await import("../server/clod-settings.ts");
const terminal = await import("../server/terminal.ts");

const work = fs.realpathSync.native(fs.mkdtempSync(path.join(tmp, "term-")));

const app = express();
app.use(express.json());
app.post("/api/login", (req, res) => {
  auth.setSessionCookie(req, res);
  res.json({ ok: true });
});
terminal.registerTerminal(app);
settings.registerSettings(app);
const server = http.createServer(app);
// As index.ts does: sign-in and origin first, then the terminal's own checks.
server.on("upgrade", (req, socket, head) => {
  if (!auth.isAuthenticated(req) || !auth.sameOrigin(req)) {
    socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }
  terminal.attachTerminalSocket(req, socket, head);
});
server.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const port = (server.address() as AddressInfo).port;
const base = `http://127.0.0.1:${port}`;
after(() => {
  terminal.closeAllTerminals();
  server.close();
  // On Windows, node-pty keeps a ConPTY output thread alive after a shell is gone, so this file's
  // process would never end by itself (CI waited 28 minutes). Resonant never waits on that: it stops
  // with process.exit. The test does the same once the results are in, keeping their exit code.
  if (process.platform === "win32") setTimeout(() => process.exit(), 2000).unref();
});

const cookie = (await fetch(`${base}/api/login`, { method: "POST" })).headers.get("set-cookie")!.split(";")[0]!;
const { code } = peers.createPairingCode();
const peerKey = peers.redeemPairingCode(code, "VPS")!.key;
const asPage = { cookie, "content-type": "application/json" };
const asPeer = { authorization: `Bearer ${peerKey}`, "content-type": "application/json" };

const call = (p: string, headers: Record<string, string>, method = "GET", body?: object) =>
  fetch(base + p, { method, headers, body: body ? JSON.stringify(body) : undefined });

/** A socket on a shell's screen, collecting what it shows. */
function screen(id: string, headers: Record<string, string>) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/terminal?id=${id}`, { headers });
  const got = { text: "", first: null as null | { t: string; d?: string }, exit: null as number | null, closed: null as number | null, status: 0 };
  ws.on("message", (raw) => {
    const msg = JSON.parse(String(raw)) as { t: string; d?: string; code?: number };
    got.first ??= msg;
    if (msg.t === "out" || msg.t === "reset") got.text += msg.d ?? "";
    if (msg.t === "exit") got.exit = msg.code ?? 0;
  });
  ws.on("error", () => {});
  ws.on("close", (c) => {
    got.closed = c;
  });
  const open = new Promise<void>((resolve) => {
    ws.once("open", () => resolve());
    ws.once("close", () => resolve());
    // Refused at the door: note the answer and stop there.
    ws.once("unexpected-response", (req, res) => {
      got.status = res.statusCode ?? 0;
      req.destroy();
      resolve();
    });
  });
  return { ws, got, open, type: (d: string) => ws.send(JSON.stringify({ t: "in", d })) };
}

async function until(check: () => boolean, what: string, ms = 20_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

// What the screen says, without colours and cursor moves (ConPTY on Windows redraws a lot).
const plain = (text: string) => text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[=>()][0-9A-Za-z]?/g, "");
const count = (text: string, word: string) => plain(text).split(word).length - 1;

test("without a sign-in there's no terminal", async () => {
  assert.equal((await call("/api/terminals", {})).status, 401);
  assert.equal((await call("/api/terminals", { "content-type": "application/json" }, "POST", { sessionId: SESSION_A })).status, 401);
});

test("a signed-in page opens a shell in the folder, types in it, and gets the scrollback back", async () => {
  const state = (await (await call("/api/terminals", asPage)).json()) as { available: boolean; allowed: boolean; shells: unknown[]; peers: boolean };
  assert.equal(state.available, true, "node-pty loads");
  assert.equal(state.allowed, true);
  assert.equal(state.peers, false, "off for other machines by default");
  assert.ok(state.shells.length > 0);

  const res = await call("/api/terminals", asPage, "POST", { sessionId: SESSION_A, cwd: work, cols: 100, rows: 30 });
  assert.equal(res.status, 200);
  const { terminal: t } = (await res.json()) as { terminal: { id: string; cwd: string; title: string } };
  assert.equal(t.cwd, work, "no transcript yet, so the folder the page named");

  const a = screen(t.id, { cookie });
  await a.open;
  a.type("echo clod-ok\r");
  // Once as typed, once as printed.
  await until(() => count(a.got.text, "clod-ok") >= 2, "the echo");
  a.ws.close();

  // A page that comes back sees what was there.
  const b = screen(t.id, { cookie });
  await b.open;
  await until(() => b.got.first !== null, "the replay");
  assert.equal(b.got.first!.t, "reset");
  assert.ok(count(b.got.first!.d ?? "", "clod-ok") >= 2);

  // The shell ending is shown, and closing it closes the screen.
  b.type("exit\r");
  await until(() => b.got.exit !== null, "the exit");
  const listed = (await (await call(`/api/terminals?session=${SESSION_A}`, asPage)).json()) as { terminals: { id: string; exitCode: number | null }[] };
  assert.equal(listed.terminals.find((x) => x.id === t.id)?.exitCode, b.got.exit);
  assert.equal((await call(`/api/terminals/${t.id}`, asPage, "DELETE")).status, 200);
  await until(() => b.got.closed !== null, "the close");
  assert.equal(terminal.listTerminals().length, 0);
});

test("a paired machine can't open shells until someone signed in here allows it", async () => {
  const state = (await (await call("/api/terminals", asPeer)).json()) as { allowed: boolean; viaPeer: boolean; terminals: unknown[] };
  assert.equal(state.allowed, false);
  assert.equal(state.viaPeer, true);
  assert.equal((await call("/api/terminals", asPeer, "POST", { sessionId: SESSION_A, cwd: work })).status, 403);

  // Its own shell, opened by the page here, stays out of reach too.
  const { terminal: t } = (await (await call("/api/terminals", asPage, "POST", { sessionId: SESSION_A, cwd: work })).json()) as { terminal: { id: string } };
  const peer = screen(t.id, { authorization: `Bearer ${peerKey}` });
  await peer.open;
  assert.equal(peer.got.status, 403);

  // It can't switch itself in, by either door.
  assert.equal((await call("/api/terminals/settings", asPeer, "PATCH", { peers: true })).status, 403);
  await call("/api/settings", asPeer, "PATCH", { terminalPeers: true, terminal: true });
  assert.equal(settings.terminalSettings().peers, false);

  // Someone signed in here can.
  assert.equal((await call("/api/terminals/settings", asPage, "PATCH", { peers: true })).status, 200);
  const allowed = screen(t.id, { authorization: `Bearer ${peerKey}` });
  await allowed.open;
  await until(() => allowed.got.first !== null, "the peer's replay");

  // Switching it off again closes the peer's screen, and the peer may do that itself.
  assert.equal((await call("/api/terminals/settings", asPeer, "PATCH", { peers: false })).status, 200);
  await until(() => allowed.got.closed !== null, "the peer's screen closing");
  assert.equal(allowed.got.closed, 4403);
  terminal.closeAllTerminals();
});

test("switched off, no shells open and the open ones close", async () => {
  const { terminal: t } = (await (await call("/api/terminals", asPage, "POST", { sessionId: SESSION_A, cwd: work })).json()) as { terminal: { id: string } };
  const s = screen(t.id, { cookie });
  await s.open;
  assert.equal((await call("/api/terminals/settings", asPage, "PATCH", { enabled: false })).status, 200);
  await until(() => s.got.closed !== null, "the screen closing");
  assert.equal(terminal.listTerminals().length, 0);
  assert.equal((await call("/api/terminals", asPage, "POST", { sessionId: SESSION_A, cwd: work })).status, 403);
  assert.equal((await call("/api/terminals/settings", asPage, "PATCH", { enabled: true })).status, 200);
});

test("a shell setting names one of this machine's shells, not any program", async () => {
  assert.equal((await call("/api/terminals/settings", asPage, "PATCH", { shell: "/usr/bin/python3" })).status, 400);
  const first = terminal.shellChoices()[0]!;
  assert.equal((await call("/api/terminals/settings", asPage, "PATCH", { shell: first.id })).status, 200);
  assert.equal(settings.terminalSettings().shell, first.id);
});

test("the shell doesn't get Resonant's password", async () => {
  const { terminal: t } = (await (await call("/api/terminals", asPage, "POST", { sessionId: SESSION_A, cwd: work })).json()) as { terminal: { id: string } };
  const s = screen(t.id, { cookie });
  await s.open;
  s.type(process.platform === "win32" ? 'echo "pw=$env:APP_PASSWORD-done"\r' : 'echo "pw=$APP_PASSWORD-done"\r');
  await until(() => count(s.got.text, "-done") >= 2, "the echo");
  assert.ok(!s.got.text.includes("test-password"));
  terminal.closeAllTerminals();
});
