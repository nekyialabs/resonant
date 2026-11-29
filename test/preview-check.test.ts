import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { tmp } from "./helpers.ts";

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
  } else res.writeHead(404).end();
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

const { isPrivateAddress, mayReach } = await import("../server/preview-check.ts");

test("a checked page can't reach private addresses: the LAN, the tailnet, cloud metadata", async () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.101.102.103", "::1", "fd7a:115c:a1e0::1", "fe80::1", "::ffff:10.0.0.1"]) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  for (const ip of ["8.8.8.8", "151.101.1.1", "2606:4700::1111", "100.200.0.1"]) assert.equal(isPrivateAddress(ip), false, ip);
  const lookup = async (host: string) => (host === "desk-pc" ? ["100.64.0.5"] : host === "cdn.example" ? ["151.101.1.1"] : []);
  // This computer's dev servers, as Preview would show them.
  assert.equal(await mayReach(`http://localhost:${devPort}/api`, [], lookup), true);
  assert.equal(await mayReach(`ws://127.0.0.1:${devPort}/hmr`, [], lookup), true);
  // Resonant's own ports, unless named (the preview port, for a file).
  assert.equal(await mayReach("http://127.0.0.1:3199/api/pair", [], lookup), false);
  assert.equal(await mayReach("http://127.0.0.1:3198/x", [], lookup), false);
  assert.equal(await mayReach("http://127.0.0.1:3198/x", ["127.0.0.1:3198"], lookup), true);
  // The rest of the private world, by address or by name.
  assert.equal(await mayReach("http://169.254.169.254/latest/meta-data/", [], lookup), false);
  assert.equal(await mayReach("http://192.168.1.1/", [], lookup), false);
  assert.equal(await mayReach("https://desk-pc/", [], lookup), false);
  assert.equal(await mayReach("http://nowhere.invalid/", [], lookup), false);
  // The public internet (fonts, CDNs) and data: stay open.
  assert.equal(await mayReach("https://cdn.example/lib.js", [], lookup), true);
  assert.equal(await mayReach("data:image/png;base64,AAAA", [], lookup), true);
});

test("a checked page's request to a private address is blocked and listed", { skip }, async () => {
  const r = await runPreviewCheck({ html: `<img src="http://169.254.169.254/latest/meta-data/x.png"><img src="http://localhost:${devPort}/missing.png">` }, { cwd: null });
  assert.match(r.text, /169\.254\.169\.254\/latest\/meta-data\/x\.png: net::ERR_BLOCKED_BY_CLIENT/);
  assert.match(r.text, /localhost:\d+\/missing\.png: 404/, "this computer's dev server still answers");
});
