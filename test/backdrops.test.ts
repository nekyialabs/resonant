import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { tmp } from "./helpers.ts";

const { Backdrops, setBackdrops, parsePosition } = await import("../server/backdrops.ts");
const { registerBackdrops } = await import("../server/backdrop-routes.ts");
const { artifactServer } = await import("../server/artifacts.ts");
const { pendingNotes } = await import("../server/library.ts");
const auth = await import("../server/auth.ts");
const express = (await import("express")).default;
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");

const A = "aaaaaaaa-1111-4111-8111-111111111111";
const B = "bbbbbbbb-2222-4222-8222-222222222222";
// A tiny real PNG (1×1, transparent).
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");

const folder = fs.mkdtempSync(path.join(tmp, "backdrop-"));
fs.writeFileSync(path.join(folder, "meadow.png"), PNG);
fs.writeFileSync(path.join(folder, "drawing.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
fs.writeFileSync(path.join(folder, "empty.jpg"), "");

test("a picture is kept per session, carried to a fork, and its file goes once nothing shows it", async () => {
  const dir = fs.mkdtempSync(path.join(tmp, "backdrops-store-"));
  const store = new Backdrops(dir);
  const heard: [string, string | null][] = [];
  store.onChange((id, b) => heard.push([id, b?.strength ?? null]));

  const b = await store.fromPath(A, { path: "meadow.png", cwd: folder });
  assert.match(b.file, /^[a-f0-9]{24}$/);
  assert.equal(b.name, "meadow.png");
  assert.equal(b.mime, "image/png");
  assert.equal(b.strength, "soft");
  assert.equal(b.by, "agent");
  assert.deepEqual(fs.readFileSync(store.filePath(b.file)!), PNG);
  // A copy: the original going doesn't take the background with it.
  assert.equal(store.mimeOf(b.file), "image/png");

  assert.equal(store.setStrength(A, "clear")?.strength, "clear");
  assert.equal(store.setStrength(B, "clear"), null);

  // Edit from here, regenerate, /clear: the new id shows the same picture, from the same file.
  store.carry(A, B);
  assert.equal(store.get(B)?.file, b.file);
  assert.equal(store.get(B)?.strength, "clear");

  // Kept on disk: a restart still has both.
  store.flush();
  const again = new Backdrops(dir);
  assert.equal(again.get(A)?.file, b.file);
  assert.equal(again.get(B)?.strength, "clear");

  // A new picture for A keeps the strength; the old file stays while B still shows it.
  const next = await store.fromBytes(A, PNG, "image/png", "../../selfie.png");
  assert.equal(next.name, "selfie.png");
  assert.equal(next.by, "you");
  assert.equal(next.strength, "clear");
  assert.ok(store.filePath(b.file));
  assert.equal(store.clear(B), true);
  assert.equal(store.clear(B), false);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(store.filePath(b.file), null);

  assert.deepEqual(heard, [
    [A, "soft"],
    [A, "clear"],
    [B, "clear"],
    [A, "clear"],
    [B, null],
  ]);
});

test("only pictures a page can draw are taken, with a reason for the rest", async () => {
  const store = new Backdrops(fs.mkdtempSync(path.join(tmp, "backdrops-refuse-")));
  await assert.rejects(store.fromPath(A, { path: "drawing.svg", cwd: folder }), /PNG, JPEG, WebP/);
  await assert.rejects(store.fromPath(A, { path: "empty.jpg", cwd: folder }), /empty/);
  await assert.rejects(store.fromPath(A, { path: "nope.png", cwd: folder }), /no file/);
  await assert.rejects(store.fromPath(A, { path: ".", cwd: folder }), /isn't a picture/);
  await assert.rejects(store.fromBytes(A, Buffer.from("<svg/>"), "image/svg+xml", "x.svg"), /PNG, JPEG/);
  await assert.rejects(store.fromBytes(A, Buffer.alloc(0), "image/png", "x.png"), /empty/);
  assert.equal(store.get(A), null);
});

test("the agent's background tool sets, softens and takes away this session's picture", async () => {
  const store = new Backdrops(fs.mkdtempSync(path.join(tmp, "backdrops-tool-")));
  setBackdrops(store);
  const server = artifactServer({ cwd: folder, sessionId: () => A });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await (server.instance as unknown as { connect: (t: unknown) => Promise<void> }).connect(serverSide);
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(clientSide);
  after(() => client.close());
  const call = async (args: Record<string, unknown>) => {
    const res = (await client.callTool({ name: "background", arguments: args })) as { content: { text: string }[]; isError?: boolean };
    return { text: res.content.map((c) => c.text).join("\n"), isError: Boolean(res.isError) };
  };

  assert.match((await call({})).text, /no background picture/);
  assert.equal((await call({ strength: "faint" })).isError, true);
  const set = await call({ picture: "meadow.png", strength: "faint" });
  assert.equal(set.isError, false);
  assert.match(set.text, /Set meadow\.png as this conversation's background \(faint\)/);
  assert.equal(store.get(A)?.by, "agent");
  assert.match((await call({ strength: "clear" })).text, /clearly/);
  assert.match((await call({})).text, /meadow\.png \(clear\), set by you/);
  const bad = await call({ picture: "drawing.svg" });
  assert.equal(bad.isError, true);
  assert.match((await call({ remove: true })).text, /Took the background picture away/);
  assert.equal(store.get(A), null);
});

test("the routes need a login, take an upload, change strength, serve the picture and take it away", async () => {
  const store = new Backdrops(fs.mkdtempSync(path.join(tmp, "backdrops-routes-")));
  const app = express();
  app.use(express.json());
  app.post("/api/login", (req, res) => {
    auth.setSessionCookie(req, res);
    res.json({ ok: true });
  });
  registerBackdrops(app, store);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const at = `${base}/api/sessions/${A}/backdrop`;

  assert.equal((await fetch(at)).status, 401);
  const cookie = (await fetch(`${base}/api/login`, { method: "POST" })).headers.get("set-cookie")!.split(";")[0]!;
  const send = (url: string, init: RequestInit = {}) => fetch(url, { ...init, headers: { cookie, ...(init.headers as Record<string, string>) } });

  assert.deepEqual(await (await send(at)).json(), { backdrop: null });
  assert.equal((await send(`${base}/api/sessions/not-a-session/backdrop`)).status, 404);

  const put = await send(`${at}?name=meadow.png`, { method: "PUT", headers: { "Content-Type": "image/png" }, body: PNG });
  assert.equal(put.status, 200);
  const { backdrop } = (await put.json()) as { backdrop: { file: string; name: string; by: string } };
  assert.equal(backdrop.name, "meadow.png");
  assert.equal(backdrop.by, "you");
  // The agent hears about it with the next message, with the path to look at it.
  const notes = await pendingNotes(A);
  assert.match(notes.map((n) => n.text).join("\n"), new RegExp(`background.*${backdrop.file}`, "s"));

  const svg = await send(`${at}?name=x.svg`, { method: "PUT", headers: { "Content-Type": "image/svg+xml" }, body: "<svg/>" });
  assert.equal(svg.status, 400);

  const pic = await send(`${base}/api/backdrops/${backdrop.file}`);
  assert.equal(pic.status, 200);
  assert.equal(pic.headers.get("content-type"), "image/png");
  assert.match(pic.headers.get("content-security-policy") ?? "", /sandbox/);
  assert.deepEqual(Buffer.from(await pic.arrayBuffer()), PNG);
  assert.equal((await send(`${base}/api/backdrops/${"0".repeat(24)}`)).status, 404);
  assert.equal((await send(`${base}/api/backdrops/..%2Findex.json`)).status, 404);

  const patch = await send(at, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ strength: "faint" }) });
  assert.equal(((await patch.json()) as { backdrop: { strength: string } }).backdrop.strength, "faint");
  assert.equal((await send(at, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ strength: "loud" }) })).status, 400);

  assert.deepEqual(await (await send(at, { method: "DELETE" })).json(), { backdrop: null });
  assert.equal(store.get(A), null);
  assert.equal((await send(`${base}/api/backdrops/${backdrop.file}`)).status, 404);
  // The note about setting it is replaced by one about taking it away.
  const after2 = (await pendingNotes(A)).map((n) => n.text).join("\n");
  assert.match(after2, /took this conversation's background picture away/);
  assert.doesNotMatch(after2, /set a picture/);
});

test("a position comes from the page as percent or from the agent in words", () => {
  assert.deepEqual(parsePosition({ x: 12.4, y: 140 }), { x: 12, y: 100 });
  assert.deepEqual(parsePosition("top"), { x: 50, y: 0 });
  assert.deepEqual(parsePosition("Bottom left"), { x: 0, y: 100 });
  assert.deepEqual(parsePosition("centre"), { x: 50, y: 50 });
  assert.deepEqual(parsePosition("30% 70%"), { x: 30, y: 70 });
  assert.equal(parsePosition("somewhere nice"), null);
  assert.equal(parsePosition({ x: "1", y: 2 }), null);
  assert.equal(parsePosition(undefined), null);
});

test("the position is kept, moved by the agent and the page, and a new picture starts in the middle", async () => {
  const dir = fs.mkdtempSync(path.join(tmp, "backdrops-pos-"));
  const store = new Backdrops(dir);
  setBackdrops(store);
  await store.fromPath(A, { path: "meadow.png", cwd: folder, position: { x: 50, y: 0 } });
  assert.deepEqual(store.get(A)?.position, { x: 50, y: 0 });
  assert.deepEqual(store.setPosition(A, { x: 20, y: 80 })?.position, { x: 20, y: 80 });
  store.flush();
  assert.deepEqual(new Backdrops(dir).get(A)?.position, { x: 20, y: 80 });
  await store.fromBytes(A, PNG, "image/png", "new.png");
  assert.equal(store.get(A)?.position, undefined);
  assert.equal(store.setPosition(B, { x: 1, y: 1 }), null);

  const server = artifactServer({ cwd: folder, sessionId: () => A });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await (server.instance as unknown as { connect: (t: unknown) => Promise<void> }).connect(serverSide);
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(clientSide);
  after(() => client.close());
  const call = async (args: Record<string, unknown>) => (await client.callTool({ name: "background", arguments: args })) as { content: { text: string }[]; isError?: boolean };
  assert.match((await call({ position: "bottom right" })).content[0]!.text, /100% across and 100% down/);
  assert.deepEqual(store.get(A)?.position, { x: 100, y: 100 });
  assert.equal((await call({ position: "over there" })).isError, true);
});
