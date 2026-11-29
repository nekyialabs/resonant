import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { WebSocket, WebSocketServer } from "ws";
import { tmp, writeSession } from "./helpers.ts";

const express = (await import("express")).default;
const auth = await import("../server/auth.ts");
const preview = await import("../server/preview.ts");
const { THEME_TOKENS } = await import("../server/artifact-theme.ts");
const { registerWorkbench } = await import("../server/workbench.ts");

const rules = { hosts: ["192.168.1.20"], ports: "1024-65535", own: [3199, 3198] };

test("Preview only shows this computer's servers on allowed ports", () => {
  const ok = preview.checkAddress("localhost:5173/app?x=1", rules);
  assert.ok(ok.ok);
  if (ok.ok) {
    assert.deepEqual(ok.target, { kind: "server", protocol: "http:", host: "localhost", port: 5173 });
    assert.equal(ok.path, "/app?x=1");
    assert.equal(ok.url, "http://localhost:5173/app?x=1");
  }
  assert.ok(preview.checkAddress(":3000", rules).ok, "a bare port means localhost");
  assert.ok(preview.checkAddress("http://127.0.0.1:8080", rules).ok);
  assert.ok(preview.checkAddress("https://[::1]:8443/", rules).ok);
  assert.ok(preview.checkAddress("0.0.0.0:4321", rules).ok);
  assert.ok(preview.checkAddress("http://192.168.1.20:3000", rules).ok, "hosts in RESONANT_PREVIEW_HOSTS are allowed");

  const refused = (a: string, r = rules) => {
    const c = preview.checkAddress(a, r);
    assert.equal(c.ok, false, a);
    return c.ok ? "" : c.error;
  };
  assert.match(refused("example.com:3000"), /this computer/);
  assert.match(refused("http://10.0.0.5:3000"), /RESONANT_PREVIEW_HOSTS/);
  assert.match(refused("localhost:3199"), /Resonant itself/);
  assert.match(refused("localhost:3198"), /Resonant itself/);
  assert.match(refused("http://localhost/"), /Port 80/);
  assert.match(refused("file:///etc/passwd"), /http and https/);
  assert.match(refused("http://user:pw@localhost:3000"), /password/);
  assert.match(refused("localhost:9000", { ...rules, ports: "3000-3999,5173" }), /isn't one Preview may show/);
  assert.ok(preview.checkAddress("localhost:5173", { ...rules, ports: "3000-3999,5173" }).ok);
});

test("port lists read like 3000-3999,5173", () => {
  assert.deepEqual(preview.parsePorts("3000-3999, 5173 x 9-2 70000"), [
    [3000, 3999],
    [5173, 5173],
  ]);
});

// ---- The preview port, end to end ----

// A made-up dev server: a page, a redirect, and a websocket that echoes.
let seen: http.IncomingHttpHeaders = {};
const dev = http.createServer((req, res) => {
  seen = req.headers;
  if (req.url === "/") {
    res.writeHead(200, { "Content-Type": "text/html", "X-Frame-Options": "DENY", "Content-Security-Policy": "frame-ancestors 'none'; img-src *" });
    res.end("<!doctype html><html><head><title>Dev</title></head><body>hello dev</body></html>");
  } else if (req.url === "/go") {
    res.writeHead(302, { Location: `http://localhost:${devPort}/there` }).end();
  } else if (req.url === "/app.js") {
    res.writeHead(200, { "Content-Type": "text/javascript" }).end("console.log(1)");
  } else res.writeHead(404).end();
});
const wss = new WebSocketServer({ server: dev });
wss.on("connection", (ws) => ws.on("message", (m) => ws.send(`echo:${m}`)));
dev.listen(0, "127.0.0.1");
await new Promise((r) => dev.once("listening", r));
const devPort = (dev.address() as AddressInfo).port;

const port = http.createServer(preview.previewHandler);
port.on("upgrade", preview.previewUpgrade);
port.listen(0, "127.0.0.1");
await new Promise((r) => port.once("listening", r));
const pbase = `http://127.0.0.1:${(port.address() as AddressInfo).port}`;
after(() => {
  wss.close();
  dev.close();
  port.close();
});

async function enter(target: Parameters<typeof preview.mintTicket>[0], at: string) {
  const res = await fetch(`${pbase}/__clod/enter?t=${preview.mintTicket(target, at)}`, { redirect: "manual" });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), at);
  const set = res.headers.get("set-cookie")!;
  assert.match(set, /HttpOnly/);
  assert.match(set, /SameSite=Lax/);
  return set.split(";")[0];
}

test("the preview port proxies a dev server once a ticket sets its cookie", async () => {
  assert.equal((await fetch(`${pbase}/`)).status, 401, "nothing without the cookie");
  assert.equal((await fetch(`${pbase}/__clod/enter?t=made-up`, { redirect: "manual" })).status, 403);

  const cookie = await enter({ kind: "server", protocol: "http:", host: "localhost", port: devPort }, "/");
  const res = await fetch(`${pbase}/`, { headers: { cookie: `${cookie}; clod_session=secret; theirs=1` } });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /hello dev/);
  assert.match(html, /<head><script>\(function\(\)\{if\(window\.parent===window\)return/, "the bridge goes first in <head>");
  assert.equal(res.headers.get("x-frame-options"), null, "the dev server's frame refusal is dropped");
  assert.equal(res.headers.get("content-security-policy")?.trim(), "img-src *");
  assert.equal(seen.host, `localhost:${devPort}`, "the dev server sees its own address as Host");
  assert.equal(seen.cookie, "theirs=1", "Resonant's cookies never reach the dev server");

  // Scripts pass through untouched; a redirect to the dev server stays on the preview port.
  assert.equal(await (await fetch(`${pbase}/app.js`, { headers: { cookie } })).text(), "console.log(1)");
  const go = await fetch(`${pbase}/go`, { headers: { cookie }, redirect: "manual" });
  assert.equal(go.headers.get("location"), "/there");

  // A ticket works once.
  const t = preview.mintTicket({ kind: "server", protocol: "http:", host: "localhost", port: devPort }, "/");
  assert.equal((await fetch(`${pbase}/__clod/enter?t=${t}`, { redirect: "manual" })).status, 302);
  assert.equal((await fetch(`${pbase}/__clod/enter?t=${t}`, { redirect: "manual" })).status, 403);
});

test("the preview cookie can't be forged", async () => {
  const cookie = await enter({ kind: "server", protocol: "http:", host: "localhost", port: devPort }, "/");
  const [name, value] = cookie.split("=");
  const body = decodeURIComponent(value).split(".")[0];
  const forged = Buffer.from(JSON.stringify({ t: { kind: "server", protocol: "http:", host: "evil.example", port: 80 }, e: Date.now() + 1e6 })).toString("base64url");
  assert.notEqual(body, forged);
  const sig = decodeURIComponent(value).split(".")[1];
  assert.equal((await fetch(`${pbase}/`, { headers: { cookie: `${name}=${encodeURIComponent(`${forged}.${sig}`)}` } })).status, 401);
});

test("a dev server's websocket (hot reload) goes through", async () => {
  const cookie = await enter({ kind: "server", protocol: "http:", host: "localhost", port: devPort }, "/");
  const ws = new WebSocket(`${pbase.replace("http", "ws")}/`, { headers: { cookie } });
  const reply = await new Promise<string>((resolve, reject) => {
    ws.on("open", () => ws.send("hi"));
    ws.on("message", (m) => resolve(String(m)));
    ws.on("error", reject);
  });
  ws.close();
  assert.equal(reply, "echo:hi");
  const refused = new WebSocket(`${pbase.replace("http", "ws")}/`);
  await new Promise<void>((resolve) => refused.on("error", () => resolve()));
});

test("a stopped dev server gets a page that says so", async () => {
  const cookie = await enter({ kind: "server", protocol: "http:", host: "localhost", port: 1 }, "/");
  const res = await fetch(`${pbase}/`, { headers: { cookie } });
  assert.equal(res.status, 502);
  assert.match(await res.text(), /Nothing is answering at localhost:1/);
});

test("a session's folder is served as files, never hidden ones or anything outside", async () => {
  const root = path.join(tmp, "site");
  fs.mkdirSync(path.join(root, "css"), { recursive: true });
  fs.writeFileSync(path.join(root, "index.html"), "<html><head><link rel=stylesheet href=css/a.css></head><body>site</body></html>");
  fs.writeFileSync(path.join(root, "css", "a.css"), "body{color:red}");
  fs.writeFileSync(path.join(root, ".env"), "SECRET=1");
  fs.writeFileSync(path.join(tmp, "outside.txt"), "nope");
  try {
    fs.symlinkSync(path.join(tmp, "outside.txt"), path.join(root, "link.txt"));
  } catch {
    // symlinks need rights on Windows
  }
  // The real path as the server finds it (fs.promises.realpath), which on Windows also turns
  // short names like RUNNER~1 into long ones; fs.realpathSync leaves them, and the folder check fails.
  const cookie = await enter({ kind: "folder", sessionId: "s", root: fs.realpathSync.native(root) }, "/");
  const get = (p: string) => fetch(`${pbase}${p}`, { headers: { cookie }, redirect: "manual" });
  const index = await get("/");
  assert.equal(index.status, 200);
  assert.match(await index.text(), /clodPreview.*site/s);
  const css = await get("/css/a.css");
  assert.equal(css.headers.get("content-type"), "text/css; charset=utf-8");
  assert.equal(await css.text(), "body{color:red}");
  assert.equal((await get("/css")).status, 302, "a folder without a slash redirects");
  assert.equal((await get("/.env")).status, 404);
  assert.equal((await get("/%2e%2e/outside.txt")).status, 404);
  assert.equal((await get("/../outside.txt")).status, 404);
  if (fs.existsSync(path.join(root, "link.txt"))) assert.equal((await get("/link.txt")).status, 403);
  assert.equal((await fetch(`${pbase}/index.html`, { method: "POST", headers: { cookie } })).status, 405);
});

test("the ping answers anyone, so the page can tell whether the port is reachable", async () => {
  const res = await fetch(`${pbase}/__clod/ping`);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.deepEqual(await res.json(), { ok: true, clod: "preview" });
});

// ---- Resonant's own routes ----

const SESSION = "77777777-7777-4777-8777-777777777777";
const folder = path.join(tmp, "previewproj");
fs.mkdirSync(folder, { recursive: true });
fs.writeFileSync(path.join(folder, "page.html"), "<h1>hi</h1>");
writeSession(folder.replace(/[^a-zA-Z0-9]/g, "-"), SESSION, [
  { type: "user", uuid: "u1", timestamp: "2026-11-26T10:00:00Z", cwd: folder, sessionId: SESSION, message: { role: "user", content: "hi" } },
  { type: "assistant", uuid: "a1", parentUuid: "u1", timestamp: "2026-11-26T10:00:01Z", cwd: folder, sessionId: SESSION, message: { role: "assistant", content: [{ type: "text", text: "hello" }] } },
]);

const app = express();
app.use("/api", auth.refuseOtherOrigins);
app.use(express.json());
app.post("/api/login", (req, res) => {
  auth.setSessionCookie(req, res);
  res.json({ ok: true });
});
preview.registerPreview(app);
registerWorkbench(app);
const server = app.listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());
const cookie = (await fetch(`${base}/api/login`, { method: "POST" })).headers.get("set-cookie")!.split(";")[0];
const post = (p: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + p, { method: "POST", headers: { cookie, "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

test("Resonant hands out preview tickets for addresses and session files", async () => {
  preview.setListening(true);
  const cfg = await (await fetch(`${base}/api/preview`, { headers: { cookie } })).json();
  assert.equal(cfg.port, 3198);
  assert.equal(cfg.httpsPort, 8443);
  const a = await (await post("/api/preview/open", { address: "localhost:5173/x" })).json();
  assert.match(a.enter, /^\/__clod\/enter\?t=[\w-]{20,}$/);
  assert.equal(a.url, "http://localhost:5173/x");
  const f = await post("/api/preview/open", { sessionId: SESSION, file: "page.html" });
  assert.equal(f.status, 200);
  assert.equal((await post("/api/preview/open", { address: "example.com:80" })).status, 400);
  assert.equal((await fetch(`${base}/api/preview/open`, { method: "POST" })).status, 401, "signed in only");
  preview.setListening(false);
  assert.equal((await post("/api/preview/open", { address: "localhost:5173" })).status, 503);
});

test("requests that change things are refused from another origin, like the preview port", async () => {
  const res = await post("/api/preview/open", { address: "localhost:5173" }, { Origin: "http://127.0.0.1:3198" });
  assert.equal(res.status, 403);
  const same = await post("/api/preview/open", { address: "localhost:5173" }, { Origin: base });
  assert.notEqual(same.status, 403);
});

test("a same-site page (the preview port) can't read Resonant or set off a GET either", async () => {
  const get = (headers: Record<string, string>) => fetch(`${base}/api/preview`, { headers: { cookie, ...headers } });
  assert.equal((await get({ "Sec-Fetch-Site": "same-site" })).status, 403);
  assert.equal((await post("/api/preview/open", { address: "localhost:5173" }, { "Sec-Fetch-Site": "same-site" })).status, 403);
  // Resonant's own page, a typed address or a notification, and clients that don't say.
  for (const site of ["same-origin", "none"]) assert.equal((await get({ "Sec-Fetch-Site": site })).status, 200, site);
  assert.equal((await get({})).status, 200);
});

test("an .html file Claude wrote can be kept as an artifact, and Claude is told", async () => {
  const res = await post(`/api/sessions/${SESSION}/artifacts/from-file`, { path: path.join(folder, "page.html") });
  assert.equal(res.status, 200);
  const { artifact } = await res.json();
  assert.equal(artifact.id, "file-page-html");
  assert.equal(artifact.versions[0].type, "html");
  assert.equal(artifact.versions[0].from, "file");
  assert.equal(artifact.versions[0].content, "<h1>hi</h1>");
  // The same content again adds no version; a change does.
  assert.equal((await (await post(`/api/sessions/${SESSION}/artifacts/from-file`, { path: path.join(folder, "page.html") })).json()).artifact.versions.length, 1);
  fs.writeFileSync(path.join(folder, "page.html"), "<h1>hi again</h1>");
  assert.equal((await (await post(`/api/sessions/${SESSION}/artifacts/from-file`, { path: path.join(folder, "page.html") })).json()).artifact.versions.length, 2);
  const notes = await (await fetch(`${base}/api/sessions/${SESSION}/notes`, { headers: { cookie } })).json();
  assert.ok(notes.notes.some((n: { say: string }) => n.say === "Told Claude you kept page.html"));
  // Only renderable files, and only the session's own.
  fs.writeFileSync(path.join(folder, "a.ts"), "x");
  assert.equal((await post(`/api/sessions/${SESSION}/artifacts/from-file`, { path: path.join(folder, "a.ts") })).status, 400);
  fs.writeFileSync(path.join(tmp, "elsewhere.html"), "x");
  assert.equal((await post(`/api/sessions/${SESSION}/artifacts/from-file`, { path: path.join(tmp, "elsewhere.html") })).status, 403);
});

test("the server's artifact theme matches the page's CSS", () => {
  const css = fs.readFileSync(path.join(import.meta.dirname, "..", "web", "src", "styles.css"), "utf8") + fs.readFileSync(path.join(import.meta.dirname, "..", "web", "src", "workbench.css"), "utf8");
  const block = (selector: RegExp) => {
    const out = new Map<string, string>();
    for (const m of css.matchAll(new RegExp(`${selector.source}\\s*\\{([^}]*)\\}`, "g"))) {
      for (const d of m[1].matchAll(/(--[\w-]+):\s*([^;]+);/g)) out.set(d[1], d[2].trim());
    }
    return out;
  };
  const dark = block(/(?:^|\n):root/);
  const light = block(/:root\[data-theme="light"\]/);
  for (const [k, v] of Object.entries(THEME_TOKENS.dark)) assert.equal(dark.get(k), v, `dark ${k}`);
  for (const [k, v] of Object.entries(THEME_TOKENS.light)) assert.equal(light.get(k), v, `light ${k}`);
});

test("a session in the home folder or a drive's root previews only the page's own folder", async () => {
  assert.equal(preview.tooWide("/"), true);
  assert.equal(preview.tooWide(path.join(tmp, "home"), path.join(tmp, "home")), true);
  assert.equal(preview.tooWide(path.join(tmp, "home", "site"), path.join(tmp, "home")), false);

  const site = path.join(tmp, "narrow", "site");
  fs.mkdirSync(site, { recursive: true });
  fs.writeFileSync(path.join(site, "index.html"), "<p>hi</p>");
  const project = await preview.narrowRoot(path.join(tmp, "narrow"), "site/index.html");
  assert.deepEqual(project, { root: path.join(tmp, "narrow"), rel: "site/index.html" }, "a project folder is served whole");

  const root = path.parse(tmp).root;
  const fromRoot = await preview.narrowRoot(root, path.relative(root, path.join(site, "index.html")));
  assert.deepEqual(fromRoot, { root: fs.realpathSync.native(site), rel: "index.html" });
  assert.ok("error" in (await preview.narrowRoot(root, "")), "not the whole drive");
  assert.ok("error" in (await preview.narrowRoot(root, "top.html")), "not a page at the top of it");
});

test("every page served gets the element picker, which listens only to its parent", async () => {
  const { injectBridge } = await import("../server/preview.ts");
  const out = injectBridge("<html><head><title>x</title></head><body></body></html>");
  assert.match(out, /type==="pick"/);
  assert.match(out, /e\.source!==parent/);
  // Picking blocks the page's own click, and Esc turns it off.
  assert.match(out, /\["click",function\(e\)\{block\(e\)/);
  assert.match(out, /e\.key==="Escape"/);
  // Stays plain ASCII, whatever the page's encoding.
  assert.ok(/^[\x00-\x7f]*$/.test(out.slice(out.indexOf("<script>"), out.indexOf("</script>"))));
});
