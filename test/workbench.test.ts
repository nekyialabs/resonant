import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { tmp, writeSession } from "./helpers.ts";

const express = (await import("express")).default;
const auth = await import("../server/auth.ts");
const { registerWorkbench } = await import("../server/workbench.ts");

// A session whose folder holds a couple of files, with a secret next to the folder.
const SESSION = "66666666-6666-4666-8666-666666666666";
const folder = path.join(tmp, "proj");
fs.mkdirSync(path.join(folder, "src"), { recursive: true });
fs.writeFileSync(path.join(folder, "src", "a.ts"), "export const a = 1;\n");
fs.writeFileSync(path.join(tmp, "secret.txt"), "nope");
writeSession(folder.replace(/[^a-zA-Z0-9]/g, "-"), SESSION, [
  { type: "user", uuid: "u1", timestamp: "2026-11-26T10:00:00Z", cwd: folder, sessionId: SESSION, message: { role: "user", content: "hi" } },
  { type: "assistant", uuid: "a1", parentUuid: "u1", timestamp: "2026-11-26T10:00:01Z", cwd: folder, sessionId: SESSION, message: { role: "assistant", content: [{ type: "text", text: "hello" }] } },
]);

const app = express();
app.use(express.json());
app.post("/api/login", (req, res) => {
  auth.setSessionCookie(req, res);
  res.json({ ok: true });
});
registerWorkbench(app);
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());
const cookie = (await fetch(`${base}/api/login`, { method: "POST" })).headers.get("set-cookie")!.split(";")[0];
const get = (p: string) => fetch(base + p, { headers: { cookie } });

test("files list and read inside the session's folder", async () => {
  const list = await (await get(`/api/sessions/${SESSION}/files?path=`)).json();
  assert.deepEqual(list.entries, [{ name: "src", dir: true }]);
  const file = await (await get(`/api/sessions/${SESSION}/file?path=src/a.ts`)).json();
  assert.equal(file.kind, "text");
  assert.equal(file.text, "export const a = 1;\n");
});

test("nothing outside the session's folder is listed or read", async () => {
  assert.equal((await get(`/api/sessions/${SESSION}/files?path=..`)).status, 403);
  assert.equal((await get(`/api/sessions/${SESSION}/file?path=../secret.txt`)).status, 403);
  assert.equal((await get(`/api/sessions/${SESSION}/file?path=${encodeURIComponent(path.join(tmp, "secret.txt"))}`)).status, 403);
  assert.equal((await get(`/api/sessions/${SESSION}/raw?path=src/a.ts`)).status, 415, "only images are served raw");
});

test("the routes need the password", async () => {
  assert.equal((await fetch(`${base}/api/sessions/${SESSION}/files?path=`)).status, 401);
});
