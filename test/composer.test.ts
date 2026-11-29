import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { tmp } from "./helpers.ts";

const express = (await import("express")).default;
const auth = await import("../server/auth.ts");
const { registerFolders, matchFiles, gitBranch, findIcon } = await import("../server/folders.ts");
const { cleanAttachments, toContent, withNotes } = await import("../server/prompt.ts");
const { cleanSettings } = await import("../server/models.ts");
const { pins, setPinned } = await import("../server/pins.ts");

// A project with a git branch, a favicon, and a couple of folders.
const proj = path.join(tmp, "composer-proj");
fs.mkdirSync(path.join(proj, ".git"), { recursive: true });
fs.writeFileSync(path.join(proj, ".git", "HEAD"), "ref: refs/heads/feature/pins\n");
fs.mkdirSync(path.join(proj, "public"), { recursive: true });
fs.writeFileSync(path.join(proj, "public", "favicon.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
fs.mkdirSync(path.join(proj, "src", "components"), { recursive: true });
fs.mkdirSync(path.join(proj, ".hidden"));
fs.writeFileSync(path.join(proj, "src", "components", "Composer.tsx"), "x");

const app = express();
app.use(express.json());
app.post("/api/login", (req, res) => {
  auth.setSessionCookie(req, res);
  res.json({ ok: true });
});
registerFolders(app);
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());
const cookie = (await fetch(`${base}/api/login`, { method: "POST" })).headers.get("set-cookie")!.split(";")[0];
const get = (p: string) => fetch(base + p, { headers: { cookie } });

test("a folder lists its subfolders, hidden ones last, with its git branch", async () => {
  const res = await get(`/api/folder?${new URLSearchParams({ path: proj })}`);
  const body = await res.json();
  assert.equal(body.path, proj);
  assert.deepEqual(body.dirs, ["public", "src", ".git", ".hidden"]);
  assert.equal(body.branch, "feature/pins");
  assert.equal(body.parent, path.dirname(proj));
  assert.equal(gitBranch(path.join(proj, "src", "components")), "feature/pins");
});

test("folder listing refuses relative and missing paths", async () => {
  assert.equal((await get(`/api/folder?path=relative/dir`)).status, 400);
  assert.equal((await get(`/api/folder?${new URLSearchParams({ path: path.join(proj, "nope") })}`)).status, 404);
  assert.equal((await fetch(`${base}/api/folder`)).status, 401);
});

test("a project's favicon is served sandboxed, and a folder without one gets 204", async () => {
  assert.equal(findIcon(proj), path.join(proj, "public", "favicon.svg"));
  const res = await get(`/api/folder/icon?${new URLSearchParams({ cwd: proj })}`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /svg/);
  assert.match(res.headers.get("content-security-policy") ?? "", /sandbox/);
  const none = await get(`/api/folder/icon?${new URLSearchParams({ cwd: path.join(proj, "src") })}`);
  assert.equal(none.status, 204);
});

test("@ search ranks file names before paths, and lists folders too", () => {
  const files = ["src/components/Composer.tsx", "src/compose.ts", "docs/composer-notes.md", "web/src/App.tsx", "README.md"];
  const found = matchFiles(files, "compos", 10).map((m) => m.path);
  // Name matches first, shallower paths ahead.
  assert.deepEqual(found.slice(0, 3), ["src/compose.ts", "docs/composer-notes.md", "src/components/Composer.tsx"]);
  assert.ok(matchFiles(files, "components", 5).some((m) => m.dir && m.path === "src/components"));
  // No query: the top of the project, folders first.
  assert.deepEqual(
    matchFiles(files, "", 10).map((m) => m.path),
    ["docs", "src", "web", "README.md"],
  );
});

test("@ search over a folder that isn't a git repository walks it", async () => {
  const res = await get(`/api/folder/files?${new URLSearchParams({ cwd: proj, q: "composer" })}`);
  const body = await res.json();
  assert.equal(body.files[0].path, "src/components/Composer.tsx");
});

test("attachments: allowed kinds and sizes only", () => {
  const png = Buffer.from("png").toString("base64");
  const ok = cleanAttachments([
    { kind: "image", name: "shot.png", mediaType: "image/png", data: png },
    { kind: "text", name: "notes.md", mediaType: "text/markdown", data: "# hi" },
  ]);
  assert.equal(ok.length, 2);
  assert.equal(ok[1].mediaType, "text/plain");
  assert.throws(() => cleanAttachments([{ kind: "image", name: "a.bmp", mediaType: "image/bmp", data: png }]), /PNG, JPEG/);
  assert.throws(() => cleanAttachments([{ kind: "exe", name: "a.exe", mediaType: "application/x", data: "" }]), /can't read/);
  const big = "A".repeat(Math.ceil((6 * 1024 * 1024 * 4) / 3));
  assert.throws(() => cleanAttachments([{ kind: "image", name: "big.png", mediaType: "image/png", data: big }]), /over 5 MB/);
  assert.throws(() => cleanAttachments(new Array(11).fill({ kind: "text", name: "t", mediaType: "text/plain", data: "x" })), /up to 10/);
  assert.deepEqual(cleanAttachments(undefined), []);
});

test("a prompt with files becomes content blocks; without, it stays text so / and @ work", () => {
  assert.equal(toContent("/compact", []), "/compact");
  const blocks = toContent("look", [
    { kind: "image", name: "a.png", mediaType: "image/png", data: "eA==" },
    { kind: "pdf", name: "b.pdf", mediaType: "application/pdf", data: "eA==" },
    { kind: "text", name: "c.txt", mediaType: "text/plain", data: "hello" },
  ]);
  assert.ok(Array.isArray(blocks));
  assert.deepEqual(
    (blocks as { type: string }[]).map((b) => b.type),
    ["text", "image", "document", "document"],
  );
});

test("side panel notes keep a / command first", () => {
  assert.deepEqual(withNotes("", "hi"), { before: null, content: "hi" });
  assert.deepEqual(withNotes("<resonant-note>n</resonant-note>\n\n", "hi"), { before: null, content: "<resonant-note>n</resonant-note>\n\nhi" });
  assert.deepEqual(withNotes("<resonant-note>n</resonant-note>\n\n", "/compact"), { before: "<resonant-note>n</resonant-note>", content: "/compact" });
});

test("settings keep a known permission mode only", () => {
  assert.deepEqual(cleanSettings({ mode: "plan" }), { mode: "plan" });
  assert.deepEqual(cleanSettings({ mode: "yolo" }), {});
});

test("pins are kept in the data folder", () => {
  const id = "77777777-7777-4777-8777-777777777777";
  setPinned(id, true);
  assert.equal(typeof pins()[id], "number");
  const file = JSON.parse(fs.readFileSync(path.join(tmp, "data", "pins.json"), "utf8"));
  assert.ok(file[id]);
  setPinned(id, false);
  assert.equal(pins()[id], undefined);
});
