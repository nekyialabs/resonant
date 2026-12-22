import { test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import dgram from "node:dgram";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { tmp } from "./helpers.ts";

// Stands in for Resonant's own port, which a checked page must never reach: `reached` stays empty.
const reached: string[] = [];
const own = http.createServer((req, res) => {
  reached.push(`${req.method} ${req.url}`);
  res.end("private");
});
own.on("upgrade", (req, socket) => {
  reached.push(`WS ${req.url}`);
  socket.destroy();
});
own.listen(0, "127.0.0.1");
await new Promise((r) => own.once("listening", r));
after(() => own.close());
const ownPort = (own.address() as AddressInfo).port;
process.env.PORT = String(ownPort);

const { runPreviewCheck } = await import("../server/preview-check.ts");
const { closeBrowser, withBrowser } = await import("../server/browser.ts");

// These need a Chromium: RESONANT_BROWSER, Playwright's own, Chrome or Edge. Without one they skip.
const browser = await withBrowser(async () => true).catch((err: Error) => err.message);
const skip = browser === true ? false : `no browser here (${String(browser).slice(0, 120)})`;
after(() => closeBrowser());

const dev = http.createServer((req, res) => {
  if (req.url === "/") {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(`<h1>Dev page</h1><img src="/missing.png"><script>console.warn("careful");console.error("boom");throw new Error("kaput")</script>`);
  } else if (req.url?.startsWith("/to?")) res.writeHead(302, { Location: decodeURIComponent(req.url.slice(4)) }).end();
  else if (req.url === "/worker.js") {
    res.writeHead(200, { "Content-Type": "text/javascript" });
    res.end(`new WebSocket("ws://127.0.0.1:${ownPort}/worker").onerror=()=>postMessage("closed")`);
  } else if (req.url === "/worker") {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(`<script>new Worker("/worker.js").onmessage=(e)=>document.title=e.data</script>`);
  } else res.writeHead(404).end();
});
dev.on("upgrade", (req, socket) => {
  const accept = crypto.createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
  socket.on("error", () => {});
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
});
dev.listen(0, "127.0.0.1");
await new Promise((r) => dev.once("listening", r));
after(() => dev.close());
const devPort = (dev.address() as AddressInfo).port;

test("a preview check of a dev server returns a screenshot and what went wrong", { skip }, async () => {
  const r = await runPreviewCheck({ url: `localhost:${devPort}` }, { cwd: null });
  assert.equal(r.isError, undefined);
  assert.equal(r.image?.mimeType, "image/jpeg");
  assert.ok(Buffer.from(r.image!.data, "base64").length > 1000);
  assert.match(r.text, /Errors \(2\):/);
  assert.match(r.text, /console\.error: boom/);
  assert.match(r.text, /Uncaught Error: kaput/);
  assert.match(r.text, /Failed requests \(1\):\n- GET localhost:\d+\/missing\.png: 404/);
  assert.match(r.text, /Warnings \(1\):\n- careful/);
});

test("a preview check renders an artifact with Resonant's theme, on a phone", { skip }, async () => {
  const r = await runPreviewCheck(
    { html: `<div id="x" style="color:var(--amber);font-family:var(--font-serif)">hi</div><script>document.title=getComputedStyle(document.getElementById("x")).color</script>`, artifact: true, device: "phone" },
    { cwd: null },
  );
  assert.match(r.text, /390×844 phone/);
  assert.match(r.text, /title "rgb\(201, 168, 124\)"/, "the --amber variable resolves");
  assert.match(r.text, /No errors\./);
  assert.ok(r.image);
});

test("a preview check of a file stays inside the session's folder", { skip }, async () => {
  const folder = path.join(tmp, "checkproj");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "index.html"), "<title>Local page</title><p>ok</p>");
  const r = await runPreviewCheck({ file: "index.html", full_page: true }, { cwd: folder });
  assert.match(r.text, /title "Local page"/);
  const out = await runPreviewCheck({ file: "../secret.html" }, { cwd: folder });
  assert.equal(out.isError, true);
});

test("a preview check refuses addresses Preview wouldn't show, before starting a browser", async () => {
  assert.equal((await runPreviewCheck({ url: "example.com:3000" }, { cwd: null })).isError, true);
  assert.equal((await runPreviewCheck({ url: "localhost:3000", html: "<p>" }, { cwd: null })).isError, true);
  assert.equal((await runPreviewCheck({}, { cwd: null })).isError, true);
});

test("a stopped dev server reads as such", { skip }, async () => {
  // A port nothing listens on: open one, note it, close it.
  const probe = http.createServer().listen(0, "127.0.0.1");
  await new Promise((r) => probe.once("listening", r));
  const free = (probe.address() as AddressInfo).port;
  await new Promise((r) => probe.close(r));
  const r = await runPreviewCheck({ url: `localhost:${free}` }, { cwd: null });
  assert.equal(r.isError, true);
  assert.match(r.text, /Nothing is answering/);
});

const { previewShot } = await import("../server/preview-check.ts");

/** A JPEG's size in pixels, from its SOF marker. */
function jpegSize(b64: string): { w: number; h: number } {
  const b = Buffer.from(b64, "base64");
  for (let i = 2; i < b.length; ) {
    const marker = b[i + 1]!;
    const len = b.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xc2) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  return { w: 0, h: 0 };
}

test("a picture for Pick element is just the element, padded, at twice the size", { skip }, async () => {
  const r = await previewShot({ address: `localhost:${devPort}`, width: 600, height: 400, rect: { x: 8, y: 21, w: 200, h: 37 }, selector: "h1" });
  assert.ok(!("error" in r));
  const size = jpegSize(r.data);
  // The h1 as the fresh render lays it out, 8px round it, clipped at the page's edge.
  assert.ok(r.width > 200 && r.width <= 600 && r.height < 80, `${r.width}×${r.height}`);
  assert.equal(size.w, r.width * 2);
  const whole = await previewShot({ address: `localhost:${devPort}`, width: 500, height: 300, dark: false });
  assert.ok(!("error" in whole));
  assert.deepEqual(jpegSize(whole.data), { w: 1000, h: 600 });
});

test("a picture for Preview follows the same rules as Preview", async () => {
  const far = await previewShot({ address: "example.com:3000" });
  assert.ok("error" in far && far.status === 400);
  const none = await previewShot({});
  assert.ok("error" in none && none.status === 400);
});

const { isPrivateAddress, mayReach, openGate, reachable } = await import("../server/preview-network.ts");

test("private addresses are told apart from public ones, however they're written", () => {
  const priv = ["127.0.0.1", "0.0.0.0", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.101.102.103", "224.0.0.1", "::", "::1", "fd7a:115c:a1e0::1", "fe80::1", "fe80::1%eth0", "ff02::1"];
  // IPv4 inside IPv6: mapped (dotted, hex, written out), compatible, translated, NAT64, 6to4, Teredo.
  priv.push("::ffff:10.0.0.1", "::ffff:7f00:1", "0:0:0:0:0:ffff:7f00:1", "::FFFF:A9FE:A9FE", "::7f00:1", "::ffff:0:7f00:1");
  priv.push("64:ff9b::a9fe:a9fe", "64:ff9b::192.168.1.1", "64:ff9b::", "64:ff9b:1::a00:1", "2002:7f00:1::", "2001:0:7f00:1::");
  for (const ip of priv) assert.equal(isPrivateAddress(ip), true, ip);
  for (const ip of ["8.8.8.8", "151.101.1.1", "172.32.0.1", "100.200.0.1", "2606:4700::1111", "2001:4860:4860::8888", "::ffff:808:808", "64:ff9b::808:808"]) assert.equal(isPrivateAddress(ip), false, ip);
});

test("a checked page can't reach private addresses: the LAN, the tailnet, cloud metadata", async () => {
  const names: Record<string, string[]> = { "desk-pc": ["100.64.0.5"], "cdn.example": ["151.101.1.1"], "mixed.example": ["151.101.1.1", "::ffff:a00:1"] };
  const lookup = async (host: string) => names[host] ?? [];
  const reach = (host: string, port = 80, also: string[] = []) => reachable(host, port, also, lookup);
  // This computer's dev servers, as Preview would show them.
  assert.deepEqual(await reach("localhost", devPort), ["127.0.0.1", "::1"]);
  assert.deepEqual(await reach("127.0.0.1", devPort), ["127.0.0.1"]);
  // Resonant's own ports aren't, except the preview port for a file being checked.
  for (const host of ["localhost", "app.localhost", "127.0.0.1", "::1", "::ffff:7f00:1", "[::ffff:7f00:1]"]) assert.deepEqual(await reach(host, ownPort), [], host);
  assert.deepEqual(await reach("127.0.0.1", 3198), []);
  assert.deepEqual(await reach("127.0.0.1", 3198, ["127.0.0.1:3198"]), ["127.0.0.1"]);
  for (const host of ["169.254.169.254", "::ffff:a9fe:a9fe", "192.168.1.1", "desk-pc", "mixed.example", "nowhere.invalid"]) assert.deepEqual(await reach(host), [], host);
  assert.deepEqual(await reach("cdn.example", 443), ["151.101.1.1"]);
});

test("an address the browser rewrites is still judged by where it leads", async () => {
  const own = `127.0.0.1:${ownPort}`;
  // new URL() turns the IPv4 inside an IPv6 address into hex groups, as a browser does.
  assert.equal(new URL("http://[::ffff:127.0.0.1]/").hostname, "[::ffff:7f00:1]");
  for (const url of [
    `http://${own}/api/me`,
    `http://2130706433:${ownPort}/`,
    `http://[::ffff:127.0.0.1]:${ownPort}/api/me`,
    `ws://[::ffff:127.0.0.1]:${ownPort}/ws`,
    `http://[0:0:0:0:0:ffff:7f00:1]:${ownPort}/`,
    "http://169.254.169.254/",
    "http://[::ffff:169.254.169.254]/",
    "https://[::ffff:100.64.0.5]/",
    "http://[64:ff9b::169.254.169.254]/",
    "http://[::127.0.0.1]/",
    "http://[::ffff:0:127.0.0.1]/",
  ])
    assert.equal(await mayReach(url), false, url);
  for (const url of [`http://127.0.0.1:${devPort}/`, `ws://localhost:${devPort}/hmr`, "https://[2606:4700::1111]/", "http://[::ffff:8.8.8.8]/", "https://[64:ff9b::8.8.8.8]/"]) assert.equal(await mayReach(url), true, url);
});

test("a checked page can't get to a blocked address in a roundabout way", { skip }, async () => {
  const at = `127.0.0.1:${ownPort}`;
  const udp = dgram.createSocket("udp4").on("message", () => reached.push("UDP"));
  await new Promise<void>((r) => udp.bind(0, "127.0.0.1", r));
  after(() => udp.close());
  const r = await runPreviewCheck(
    {
      html: `<img src="http://${at}/plain"><img src="http://[::ffff:127.0.0.1]:${ownPort}/mapped">
        <img src="http://localhost:${devPort}/to?${encodeURIComponent(`http://${at}/redirected`)}">
        <link rel="prefetch" href="http://${at}/prefetch">
        <script>navigator.sendBeacon("http://${at}/beacon", "x");new WebSocket("ws://${at}/socket");
          const rtc = new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:${udp.address().port}" }] });
          rtc.createDataChannel("x");rtc.createOffer().then((o) => rtc.setLocalDescription(o))</script>`,
      wait_ms: 1000,
    },
    { cwd: null },
  );
  assert.match(r.text, /\/redirected: blocked, a checked page can't reach this address/);
  const worker = await runPreviewCheck({ url: `localhost:${devPort}/worker`, wait_ms: 500 }, { cwd: null });
  assert.match(worker.text, /title "closed"/, "the worker ran, and its WebSocket was refused");
  assert.deepEqual(reached, []);
});

test("a checked page still gets a dev server's WebSocket and redirects", { skip }, async () => {
  const r = await runPreviewCheck(
    { html: `<iframe src="http://localhost:${devPort}/to?%2Fworker"></iframe><script>new WebSocket("ws://localhost:${devPort}/hmr").onopen=()=>document.title="open"</script>`, wait_ms: 500 },
    { cwd: null },
  );
  assert.match(r.text, /title "open"/);
  assert.match(r.text, /No errors\./);
});

test("a check's way out only speaks SOCKS, and closes with the check", async () => {
  const gate = await openGate();
  const port = Number(new URL(gate.proxy.server).port);
  const send = (bytes: string | Buffer) =>
    new Promise<string>((resolve) => {
      let got = "";
      const s = net.connect(port, "127.0.0.1", () => s.write(bytes));
      s.on("data", (d) => (got += d.toString("hex")));
      s.on("error", () => {});
      s.on("close", () => resolve(got));
    });
  assert.equal(await send("GET http://localhost/ HTTP/1.1\r\n\r\n"), "");
  // The greeting and a CONNECT to Resonant's own port, in one go: refused by the rules (2).
  const connect = Buffer.from([5, 1, 0, 5, 1, 0, 1, 127, 0, 0, 1, ownPort >> 8, ownPort & 255]);
  assert.equal(await send(connect), "0500" + "05020001000000000000");
  gate.close();
  assert.equal(await send(connect), "");
  assert.deepEqual(reached, []);
});
