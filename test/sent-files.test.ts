import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { tmp } from "./helpers.ts";

const { sendFile, sentInfo, registerSentFiles, MAX_SENT_BYTES, mimeOf, cleanName } = await import("../server/sent-files.ts");
const { artifactServer } = await import("../server/artifacts.ts");
const { HomeStore } = await import("../server/home.ts");
const { homeServer, setHomeBackend } = await import("../server/home-tools.ts");
const auth = await import("../server/auth.ts");
const express = (await import("express")).default;
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");

const THIS = "88888888-8888-4888-8888-888888888888";
// A tiny real PNG (1×1, transparent).
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");

const folder = fs.mkdtempSync(path.join(tmp, "send-"));
fs.writeFileSync(path.join(folder, "photo.png"), PNG);
fs.writeFileSync(path.join(folder, "song.mp3"), Buffer.alloc(4096, 7));
fs.writeFileSync(path.join(folder, "page.html"), "<script>alert(1)</script>");
fs.writeFileSync(path.join(folder, "report.pdf"), "%PDF-1.4 fake");
fs.mkdirSync(path.join(folder, "sub"));
const store = fs.mkdtempSync(path.join(tmp, "sent-store-"));

async function mcp(server: { instance: unknown }) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await (server.instance as { connect: (t: unknown) => Promise<void> }).connect(serverSide);
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(clientSide);
  after(() => client.close());
  return async (name: string, args: Record<string, unknown> = {}) => {
    const res = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    return { text: res.content.map((c) => c.text).join("\n"), isError: Boolean(res.isError) };
  };
}

test("a sent file is a copy, so changing the original doesn't change what was sent", async () => {
  const src = path.join(folder, "notes.txt");
  fs.writeFileSync(src, "first");
  const f = await sendFile({ path: "notes.txt", cwd: folder, sessionId: THIS }, store);
  assert.match(f.id, /^[a-f0-9]{24}$/);
  assert.equal(f.name, "notes.txt");
  assert.equal(f.mime, "text/plain");
  assert.equal(f.bytes, 5);
  assert.equal(f.from, src);
  fs.writeFileSync(src, "changed");
  fs.rmSync(src);
  assert.equal(fs.readFileSync(path.join(store, f.id, "data"), "utf8"), "first");
  assert.deepEqual(await sentInfo(f.id, store), f);
  // A name of its own, cleaned of folders.
  const named = await sendFile({ path: path.join(folder, "photo.png"), name: "../../Our trip.png", cwd: null }, store);
  assert.equal(named.name, "Our trip.png");
  assert.equal(named.mime, "image/png");
});

test("folders, missing, empty and too-big files are refused with a reason", async () => {
  await assert.rejects(sendFile({ path: "sub", cwd: folder }, store), /is a folder\. Zip it first/);
  await assert.rejects(sendFile({ path: "nope.pdf", cwd: folder }, store), /There's no file at/);
  fs.writeFileSync(path.join(folder, "empty.txt"), "");
  await assert.rejects(sendFile({ path: "empty.txt", cwd: folder }, store), /is empty/);
  const big = path.join(folder, "big.zip");
  fs.writeFileSync(big, "");
  fs.truncateSync(big, MAX_SENT_BYTES + 1);
  await assert.rejects(sendFile({ path: big, cwd: folder }, store), /at most 100 MB/);
  assert.equal(await sentInfo("../../etc/passwd", store), null, "ids are only ever hex");
  assert.equal(await sentInfo("0123456789abcdef01234567", store), null);
});

test("names and kinds", () => {
  assert.equal(mimeOf("a.PDF"), "application/pdf");
  assert.equal(mimeOf("a.m4a"), "audio/mp4");
  assert.equal(mimeOf("a.docx"), "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  assert.equal(mimeOf("a.unknown"), "application/octet-stream");
  assert.equal(cleanName('C:\\Users\\me\\a<b>"c".txt'), "abc.txt");
});

test("Claude sends a file through the real MCP tool, and a failure comes back as an error", async () => {
  const call = await mcp(artifactServer({ cwd: folder, sessionId: () => THIS, sentRoot: store }));
  const ok = await call("send_file", { path: "song.mp3", note: "the one from Sunday" });
  assert.equal(ok.isError, false);
  assert.match(ok.text, /^Sent song\.mp3 \(4 KB\) to the person/);
  const mark = JSON.parse(ok.text.split("\n").find((l) => l.startsWith("[resonant-file] "))!.slice("[resonant-file] ".length));
  assert.equal(mark.mime, "audio/mpeg");
  assert.equal((await sentInfo(mark.id, store))?.sessionId, THIS);
  const bad = await call("send_file", { path: "sub" });
  assert.equal(bad.isError, true);
  assert.match(bad.text, /folder/);
});

test("the route needs a login, serves the right kind safely, answers ranges, and downloads", async () => {
  const app = express();
  app.post("/api/login", (req, res) => {
    auth.setSessionCookie(req, res);
    res.json({ ok: true });
  });
  registerSentFiles(app, store);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const png = await sendFile({ path: "photo.png", cwd: folder }, store);
  const song = await sendFile({ path: "song.mp3", cwd: folder }, store);
  const page = await sendFile({ path: "page.html", cwd: folder }, store);
  const pdf = await sendFile({ path: "report.pdf", cwd: folder }, store);

  assert.equal((await fetch(`${base}/api/sent/${png.id}/photo.png`)).status, 401);
  const cookie = (await fetch(`${base}/api/login`, { method: "POST" })).headers.get("set-cookie")!.split(";")[0]!;
  const get = (p: string, headers: Record<string, string> = {}) => fetch(base + p, { headers: { cookie, ...headers } });

  const img = await get(`/api/sent/${png.id}/photo.png`);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get("content-type"), "image/png");
  assert.match(img.headers.get("content-disposition")!, /^inline; filename="photo.png"/);
  assert.equal(img.headers.get("x-content-type-options"), "nosniff");
  assert.match(img.headers.get("content-security-policy")!, /sandbox/);
  assert.deepEqual(Buffer.from(await img.arrayBuffer()), PNG);

  // Safari plays audio only from a server that answers byte ranges.
  const part = await get(`/api/sent/${song.id}/song.mp3`, { range: "bytes=0-99" });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), "bytes 0-99/4096");
  assert.equal((await part.arrayBuffer()).byteLength, 100);

  const dl = await get(`/api/sent/${png.id}/photo.png?download=1`);
  assert.match(dl.headers.get("content-disposition")!, /^attachment; filename="photo.png"/);

  // A web page Claude sends is never run as Resonant: it only downloads, as text.
  const html = await get(`/api/sent/${page.id}/page.html`);
  assert.match(html.headers.get("content-disposition")!, /^attachment/);
  assert.match(html.headers.get("content-type")!, /^text\/plain/);

  // PDFs open in the browser's reader, which a sandbox would stop.
  const doc = await get(`/api/sent/${pdf.id}`);
  assert.equal(doc.headers.get("content-type"), "application/pdf");
  assert.equal(doc.headers.get("content-security-policy"), null);
  assert.equal(doc.headers.get("x-frame-options"), "SAMEORIGIN", "the viewer frames it");
  assert.match(doc.headers.get("content-disposition")!, /^inline/);

  assert.equal((await get(`/api/sent/0123456789abcdef01234567/x.png`)).status, 404);
  assert.equal((await get(`/api/sent/..%2F..%2Fetc%2Fpasswd`)).status, 404);
});

test("made for you with a file keeps a copy Home can open", async () => {
  const s = new HomeStore(fs.mkdtempSync(path.join(tmp, "home-sent-")));
  setHomeBackend(s);
  const call = await mcp(homeServer({ sessionId: () => THIS, cwd: folder }));
  assert.match((await call("made", { action: "add", title: "Our photo", why: "you asked for it", file_path: "photo.png" })).text, /Added/);
  const made = s.get().made[0]!;
  assert.equal(made.link?.kind, "file");
  assert.equal(made.link?.file?.mime, "image/png");
  assert.ok(await sentInfo(made.link!.file!.id), "the copy is in the sent store");
  assert.equal((await call("made", { action: "add", title: "x", why: "y", file_id: "0123456789abcdef01234567" })).isError, true);
  assert.equal((await call("made", { action: "add", title: "x", why: "y", file_path: "missing.png" })).isError, true);
});
