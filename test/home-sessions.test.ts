import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { tmp } from "./helpers.ts";

// Home sessions are picked from a session's row, the palette or by title in Settings, never by
// typing an id. Each pick changes one session and leaves the rest of the list and settings.

// A machine that already has settings, with no home-session list in them.
const file = path.join(tmp, "data", "settings.json");
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, JSON.stringify({ agentName: "Wren" }));

const express = (await import("express")).default;
const auth = await import("../server/auth.ts");
const settings = await import("../server/clod-settings.ts");

const app = express();
app.use(express.json());
app.post("/api/login", (req, res) => {
  auth.setSessionCookie(req, res);
  res.json({ ok: true });
});
settings.registerSettings(app);
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());
const cookie = (await fetch(`${base}/api/login`, { method: "POST" })).headers.get("set-cookie")!.split(";")[0]!;
const put = (id: string, home?: boolean) =>
  fetch(`${base}/api/settings/home-sessions/${id}`, { method: "PUT", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(home === undefined ? {} : { home }) });
const saved = () => JSON.parse(fs.readFileSync(file, "utf8")) as { agentName?: string; noResume?: string[] };

const A = "aaaaaaaa-1111-4111-8111-111111111111";
const B = "bbbbbbbb-2222-4222-8222-222222222222";

test("one session goes on and off the list by itself, and the others stay", async () => {
  assert.deepEqual(settings.noResume(), [], "none until one is picked");
  const before: string[] = [];
  assert.equal((await put(A)).status, 200);
  assert.equal((await put(B, true)).status, 200);
  assert.ok(settings.isNoResume(A) && settings.isNoResume(B));
  assert.equal((await put(A.toUpperCase(), true)).status, 200);
  assert.equal(settings.noResume().filter((x) => x === A).length, 1, "kept once");
  const off = (await (await put(A, false)).json()) as { noResume: string[] };
  assert.deepEqual(off.noResume, [...before, B]);
  assert.ok(!settings.isNoResume(A));
  assert.deepEqual(saved(), { agentName: "Wren", noResume: [...before, B] }, "the rest of settings.json as it was");
});

test("only a session id, and only signed in", async () => {
  assert.equal((await put("not-an-id")).status, 400);
  assert.equal((await fetch(`${base}/api/settings/home-sessions/${A}`, { method: "PUT" })).status, 401);
});
