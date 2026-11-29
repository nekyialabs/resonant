import { test, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { assistant, SESSION_A, user, writeSession } from "./helpers.ts";

const express = (await import("express")).default;
const auth = await import("../server/auth.ts");
const { registerExtras } = await import("../server/extras.ts");

writeSession("C--work-routes", SESSION_A, [
  user("route test about kittens"),
  assistant("r1", "claude-sonnet-5-5", { output_tokens: 1000 }, "kittens are great"),
]);

// A small app with the real login pieces and the extra routes.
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
registerExtras(app);
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());

const login = (password: string) =>
  fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password }),
  });

test("a wrong password is refused and sets no cookie", async () => {
  const res = await login("nope");
  assert.equal(res.status, 401);
  assert.equal(res.headers.get("set-cookie"), null);
});

test("the usage and search routes need a login", async () => {
  for (const p of ["/api/usage", `/api/sessions/${SESSION_A}/usage`, "/api/search?q=kittens"]) {
    assert.equal((await fetch(base + p)).status, 401, p);
  }
});

test("a forged cookie is refused", async () => {
  const res = await fetch(`${base}/api/usage`, { headers: { cookie: `clod_session=${Date.now() + 1e9}.forged` } });
  assert.equal(res.status, 401);
});

test("after login, usage and search answer", async () => {
  const res = await login("test-password");
  assert.equal(res.status, 200);
  const cookie = res.headers.get("set-cookie")!.split(";")[0]!;
  const get = (p: string) => fetch(base + p, { headers: { cookie } });

  const usage = await (await get(`/api/sessions/${SESSION_A}/usage`)).json();
  assert.equal(usage.usage.output, 1000);
  assert.equal((await get("/api/sessions/not-a-session/usage")).status, 404);

  const overview = await (await get("/api/usage?days=36500")).json();
  assert.ok(overview.total.messages >= 1);

  const found = await (await get("/api/search?q=kittens")).json();
  assert.equal(found.results[0].sessionId, SESSION_A);
  assert.deepEqual((await (await get("/api/search?q=")).json()).results, []);
});
