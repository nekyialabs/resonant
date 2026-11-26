import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { assistant, SESSION_B, user, writeSession } from "./helpers.ts";

const express = (await import("express")).default;
const webpush = (await import("web-push")).default;
const auth = await import("../server/auth.ts");
const push = await import("../server/push.ts");

writeSession("C--work-push", SESSION_B, [user("Tidy the README"), assistant("p1", "claude-sonnet-5-5", { output_tokens: 10 }, "done")]);

// Record pushes instead of sending them; an endpoint containing "gone" answers 410.
const sent: { endpoint: string; payload: Record<string, string>; urgency?: string }[] = [];
webpush.sendNotification = (async (sub: { endpoint: string }, data: string, opts?: { urgency?: string }) => {
  if (sub.endpoint.includes("gone")) throw Object.assign(new Error("Gone"), { statusCode: 410 });
  sent.push({ endpoint: sub.endpoint, payload: JSON.parse(data), urgency: opts?.urgency });
  return { statusCode: 201, body: "", headers: {} };
}) as typeof webpush.sendNotification;

const app = express();
app.use(express.json());
app.post("/api/login", (req, res) => {
  auth.setSessionCookie(req, res);
  res.json({ ok: true });
});
push.registerPush(app);
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());

const cookie = (await fetch(`${base}/api/login`, { method: "POST" })).headers.get("set-cookie")!.split(";")[0];
const call = (route: string, body: unknown, signedIn = true) =>
  fetch(`${base}${route}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(signedIn ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
const sub = (endpoint: string) => ({ endpoint, keys: { p256dh: "BPk", auth: "au" } });
const flush = () => new Promise((r) => setTimeout(r, 50));

beforeEach(() => {
  sent.length = 0;
});

test("signing up needs a login and a real subscription", async () => {
  assert.equal((await call("/api/push/subscribe", { subscription: sub("https://push.example/a") }, false)).status, 401);
  assert.equal((await call("/api/push/subscribe", { subscription: { endpoint: "http://insecure" } })).status, 400);
  assert.equal((await call("/api/push/subscribe", { subscription: sub("https://push.example/a") })).status, 200);
  const saved = JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR!, "push-subscriptions.json"), "utf8"));
  assert.equal(saved.length, 1);
  const key = await fetch(`${base}/api/push/key`, { headers: { cookie } }).then((r) => r.json());
  assert.match(key.publicKey, /^[A-Za-z0-9_-]{80,}$/);
});

test("an approval request is pushed as urgent, with the session's title", async () => {
  push.observeForPush(SESSION_B, {
    type: "permission_request",
    sessionId: SESSION_B,
    request: { requestId: "r1", toolName: "Bash", input: {}, title: null, reason: null },
  });
  await flush();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].urgency, "high");
  assert.equal(sent[0].payload.kind, "approval");
  assert.equal(sent[0].payload.title, "Needs approval · Tidy the README");
  assert.equal(sent[0].payload.body, "Claude wants to use Bash");
  assert.equal(sent[0].payload.sessionId, SESSION_B);
});

test("a finished turn sends the first line of the reply; a failed one says so", async () => {
  push.observeForPush(SESSION_B, { type: "sdk", sessionId: SESSION_B, message: { type: "result", subtype: "success", result: "## Done\n\nMore detail" } });
  push.observeForPush(SESSION_B, { type: "sdk", sessionId: SESSION_B, message: { type: "result", subtype: "error_max_turns", is_error: true } });
  push.observeForPush(SESSION_B, { type: "sdk", sessionId: SESSION_B, message: { type: "assistant" } });
  await flush();
  assert.equal(sent.length, 2);
  const done = sent.find((s) => s.payload.kind === "done")!;
  assert.equal(done.payload.body, "Done");
  assert.equal(done.payload.title, "Claude replied · Tidy the README");
  const failed = sent.find((s) => s.payload.kind === "failed")!;
  assert.equal(failed.payload.body, "Reached the turn limit.");
});

test("a device the push service says is gone is dropped", async () => {
  await call("/api/push/subscribe", { subscription: sub("https://push.example/gone") });
  push.observeForPush(SESSION_B, { type: "sdk", sessionId: SESSION_B, message: { type: "result", subtype: "success", result: "ok" } });
  await flush();
  const saved = JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR!, "push-subscriptions.json"), "utf8"));
  assert.deepEqual(
    saved.map((s: { endpoint: string }) => s.endpoint),
    ["https://push.example/a"],
  );
});

test("turning notifications off removes the device", async () => {
  await call("/api/push/unsubscribe", { endpoint: "https://push.example/a" });
  push.observeForPush(SESSION_B, { type: "sdk", sessionId: SESSION_B, message: { type: "result", subtype: "success", result: "ok" } });
  await flush();
  assert.equal(sent.length, 0);
});
