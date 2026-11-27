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
const sent: { endpoint: string; payload: Record<string, string | number | boolean>; urgency?: string }[] = [];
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
const answered: { sessionId: string; requestId: string; allow: boolean }[] = [];
push.registerPush(app, {
  resolvePermission: (sessionId, requestId, allow) => {
    if (requestId === "stale") return false;
    answered.push({ sessionId, requestId, allow });
    return true;
  },
  needsYou: () => 2,
});
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());

const cookie = (await fetch(`${base}/api/login`, { method: "POST" })).headers.get("set-cookie")!.split(";")[0];
const call = (route: string, body: unknown, signedIn = true, ua?: string) =>
  fetch(`${base}${route}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(signedIn ? { cookie } : {}), ...(ua ? { "user-agent": ua } : {}) },
    body: JSON.stringify(body),
  });
const sub = (endpoint: string) => ({ endpoint, keys: { p256dh: "BPk", auth: "au" } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// Pushes go out in the background (the session's title is read from disk first), which can
// take longer than a fixed pause on a slow CI machine. Wait until `n` have gone, then a
// little longer, so an extra one that shouldn't be there still shows up.
async function settle(n = 0) {
  for (let i = 0; i < 150 && sent.length < n; i++) await sleep(20);
  await sleep(60);
}
/** Waits until `check` passes (for things written in the background), or gives up after 3s. */
async function eventually(check: () => void) {
  for (let i = 0; ; i++) {
    try {
      return check();
    } catch (err) {
      if (i >= 150) throw err;
      await sleep(20);
    }
  }
}
/** Quiet hours from an hour ago to an hour from now in UTC: always on, whatever the time. */
function quietAroundNow() {
  const hhmm = (d: Date) => d.toISOString().slice(11, 16);
  return { on: true, from: hhmm(new Date(Date.now() - 3600e3)), to: hhmm(new Date(Date.now() + 3600e3)) };
}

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
  await settle(1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].urgency, "high");
  assert.equal(sent[0].payload.kind, "approval");
  assert.equal(sent[0].payload.title, "Needs approval · Tidy the README");
  assert.equal(sent[0].payload.body, "Claude wants to use Bash");
  assert.equal(sent[0].payload.sessionId, SESSION_B);
  assert.equal(sent[0].payload.requestId, "r1");
  assert.equal(sent[0].payload.needsYou, 2);
});

test("an approval shows the command, file or address it is about", () => {
  assert.equal(push.describeTool("Bash", { command: "npm   test\n--watch" }), "$ npm test --watch");
  assert.equal(push.describeTool("Edit", { file_path: "C:\\AI\\clod\\README.md" }), "Edit README.md");
  assert.equal(push.describeTool("Write", { file_path: "/tmp/a.txt" }), "Write a.txt");
  assert.equal(push.describeTool("WebFetch", { url: "https://example.com" }), "https://example.com");
  assert.equal(push.describeTool("Task", {}), "");
});

test("an approval answered elsewhere is taken down, but not on Apple devices or after answering from it", async () => {
  await call("/api/push/subscribe", { subscription: sub("https://push.example/iphone") }, true, "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)");
  push.observeForPush(SESSION_B, { type: "permission_request", sessionId: SESSION_B, request: { requestId: "r2", toolName: "Bash", input: {}, title: null, reason: null } });
  await settle(2);
  sent.length = 0;
  push.observeForPush(SESSION_B, { type: "permission_resolved", sessionId: SESSION_B, requestId: "r2" });
  await settle(1);
  assert.deepEqual(
    sent.map((s) => [s.endpoint, s.payload.kind]),
    [["https://push.example/a", "resolved"]],
  );
  // Never pushed: nothing to take down.
  sent.length = 0;
  push.observeForPush(SESSION_B, { type: "permission_resolved", sessionId: SESSION_B, requestId: "never-pushed" });
  await settle(0);
  assert.equal(sent.length, 0);
  await call("/api/push/unsubscribe", { endpoint: "https://push.example/iphone" });
});

test("Allow on a notification answers the request; a stale one says so", async () => {
  push.observeForPush(SESSION_B, { type: "permission_request", sessionId: SESSION_B, request: { requestId: "r3", toolName: "Bash", input: {}, title: null, reason: null } });
  await settle(1);
  const ok = await call("/api/push/answer", { sessionId: SESSION_B, requestId: "r3", allow: true });
  assert.equal(ok.status, 200);
  assert.deepEqual(answered.at(-1), { sessionId: SESSION_B, requestId: "r3", allow: true });
  // Answered from the notification: no take-down push afterwards.
  sent.length = 0;
  push.observeForPush(SESSION_B, { type: "permission_resolved", sessionId: SESSION_B, requestId: "r3" });
  await settle(0);
  assert.equal(sent.length, 0);
  assert.equal((await call("/api/push/answer", { sessionId: SESSION_B, requestId: "stale", allow: false })).status, 409);
  assert.equal((await call("/api/push/answer", { sessionId: SESSION_B, requestId: "r3", allow: "yes" })).status, 400);
  assert.equal((await call("/api/push/answer", { sessionId: SESSION_B, requestId: "r3", allow: true }, false)).status, 401);
});

test("a device can turn events off and set quiet hours", async (t) => {
  // Put the device back as it was even if a check below fails, so later tests aren't affected.
  t.after(() => call("/api/push/prefs", { endpoint: "https://push.example/a", prefs: {} }));
  const res = await call("/api/push/prefs", {
    endpoint: "https://push.example/a",
    prefs: { approval: true, done: false, failed: true, quiet: quietAroundNow(), timeZone: "Not/AZone" },
  });
  assert.equal(res.status, 200);
  const { prefs } = await res.json();
  assert.equal(prefs.timeZone, "UTC");
  push.observeForPush(SESSION_B, { type: "sdk", sessionId: SESSION_B, message: { type: "result", subtype: "success", result: "ok" } });
  push.observeForPush(SESSION_B, { type: "sdk", sessionId: SESSION_B, message: { type: "result", subtype: "error_during_execution", is_error: true } });
  await settle(1);
  assert.deepEqual(
    sent.map((s) => s.payload.kind),
    ["failed"],
  );
  assert.equal(sent[0].payload.silent, true);
  const back = await fetch(`${base}/api/push/prefs?endpoint=${encodeURIComponent("https://push.example/a")}`, { headers: { cookie } }).then((r) => r.json());
  assert.equal(back.prefs.done, false);
  // Signing up again keeps the device's settings.
  await call("/api/push/subscribe", { subscription: sub("https://push.example/a") });
  const kept = await fetch(`${base}/api/push/prefs?endpoint=${encodeURIComponent("https://push.example/a")}`, { headers: { cookie } }).then((r) => r.json());
  assert.equal(kept.prefs.done, false);
});

test("quiet hours can run past midnight, in the device's time zone", () => {
  const prefs = { ...push.DEFAULT_PREFS, quiet: { on: true, from: "22:00", to: "07:00" }, timeZone: "Asia/Tokyo" };
  // 14:30 UTC is 23:30 in Tokyo.
  assert.equal(push.inQuietHours(prefs, new Date("2026-11-26T14:30:00Z")), true);
  // 03:00 UTC is 12:00 in Tokyo.
  assert.equal(push.inQuietHours(prefs, new Date("2026-11-26T03:00:00Z")), false);
  assert.equal(push.inQuietHours({ ...prefs, quiet: { ...prefs.quiet, on: false } }, new Date("2026-11-26T14:30:00Z")), false);
});

test("a finished turn sends the first line of the reply; a failed one says so", async () => {
  push.observeForPush(SESSION_B, { type: "sdk", sessionId: SESSION_B, message: { type: "result", subtype: "success", result: "## Done\n\nMore detail" } });
  push.observeForPush(SESSION_B, { type: "sdk", sessionId: SESSION_B, message: { type: "result", subtype: "error_max_turns", is_error: true } });
  push.observeForPush(SESSION_B, { type: "sdk", sessionId: SESSION_B, message: { type: "assistant" } });
  await settle(2);
  assert.equal(sent.length, 2);
  const done = sent.find((s) => s.payload.kind === "done")!;
  assert.equal(done.payload.body, "Done");
  assert.equal(done.payload.title, "Claude replied · Tidy the README");
  const failed = sent.find((s) => s.payload.kind === "failed")!;
  assert.equal(failed.payload.body, "Reached the turn limit.");
});

test("notifications use the agent's name from Settings", async () => {
  const settings = await import("../server/clod-settings.ts");
  settings.updateSettings({ agentName: "Sage" });
  try {
    const done = await push.payloadFor(SESSION_B, { type: "sdk", sessionId: SESSION_B, message: { type: "result", subtype: "success", result: "Done" } });
    assert.equal(done?.title, "Sage replied · Tidy the README");
    const ask = (title?: string) =>
      push.payloadFor(SESSION_B, {
        type: "permission_request",
        sessionId: SESSION_B,
        request: { requestId: `r-${Math.random()}`, toolName: "Bash", input: { command: "ls" }, ...(title ? { title } : {}) },
      } as never);
    assert.match((await ask())!.body, /^Sage wants to use Bash/);
    assert.match((await ask("Claude wants to run ls"))!.body, /^Sage wants to run ls/);
  } finally {
    settings.updateSettings({ agentName: null });
  }
});

test("Claude's question becomes a notification to open, with no Allow or Deny; a subagent's ask says which", async () => {
  const q = await push.payloadFor(SESSION_B, {
    type: "permission_request",
    sessionId: SESSION_B,
    request: {
      requestId: "q-1",
      toolName: "AskUserQuestion",
      input: {},
      title: null,
      reason: null,
      questions: [
        { question: "Which bed?", header: "Bed", multiSelect: false, options: [{ label: "North", description: "" }, { label: "Raised", description: "" }] },
        { question: "When?", header: "When", multiSelect: false, options: [{ label: "Now", description: "" }, { label: "Later", description: "" }] },
      ],
    },
  });
  assert.equal(q?.question, true);
  assert.match(q!.title, /^Claude asks · /);
  assert.equal(q!.body, "Which bed? (and 1 more)\nNorth · Raised");
  const sub = await push.payloadFor(SESSION_B, {
    type: "permission_request",
    sessionId: SESSION_B,
    request: { requestId: "s-1", toolName: "Bash", input: { command: "ls" }, title: null, reason: null, agent: { type: "Explore", description: "Find tests" } },
  });
  assert.equal(sub?.question, undefined);
  assert.match(sub!.body, /^Explore \(Find tests\): Claude wants to use Bash/);
});

test("a device the push service says is gone is dropped", async () => {
  await call("/api/push/subscribe", { subscription: sub("https://push.example/gone") });
  push.observeForPush(SESSION_B, { type: "sdk", sessionId: SESSION_B, message: { type: "result", subtype: "success", result: "ok" } });
  // The push service's "gone" answer is handled in the background, then saved.
  await eventually(() => {
    const saved = JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR!, "push-subscriptions.json"), "utf8"));
    assert.deepEqual(
      saved.map((s: { endpoint: string }) => s.endpoint),
      ["https://push.example/a"],
    );
  });
});

test("turning notifications off removes the device", async () => {
  await call("/api/push/unsubscribe", { endpoint: "https://push.example/a" });
  push.observeForPush(SESSION_B, { type: "sdk", sessionId: SESSION_B, message: { type: "result", subtype: "success", result: "ok" } });
  await settle(0);
  assert.equal(sent.length, 0);
});

test("Settings lists every device, marks this one, and can rename, test or remove one", async () => {
  const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
  const edge = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 Edg/140.0";
  await call("/api/push/subscribe", { subscription: sub("https://push.example/phone") }, true, iphone);
  await call("/api/push/subscribe", { subscription: sub("https://push.example/pc") }, true, edge);
  const get = (q = "") => fetch(`${base}/api/push/devices${q}`, { headers: { cookie } });
  assert.equal((await fetch(`${base}/api/push/devices`)).status, 401);
  const { devices } = await (await get(`?endpoint=${encodeURIComponent("https://push.example/pc")}`)).json();
  assert.deepEqual(
    devices.map((d: { name: string; current: boolean }) => [d.name, d.current]).sort(),
    [
      ["Edge on Windows", true],
      ["Safari on iPhone or iPad", false],
    ],
  );
  // Endpoints stay on the server.
  assert.ok(!JSON.stringify(devices).includes("push.example"));
  const phone = devices.find((d: { browser: string }) => d.browser === "Safari");

  const renamed = await (await call(`/api/push/devices/${phone.id}`, { name: "  Sam's   iPhone " })).json();
  assert.ok(renamed.devices.some((d: { name: string }) => d.name === "Sam's iPhone"));
  // Turning notifications on again keeps the name.
  await call("/api/push/subscribe", { subscription: sub("https://push.example/phone") }, true, iphone);
  assert.ok((await (await get()).json()).devices.some((d: { name: string }) => d.name === "Sam's iPhone"));

  assert.equal((await call(`/api/push/devices/${phone.id}/test`, {})).status, 200);
  assert.equal(sent.at(-1)!.endpoint, "https://push.example/phone");
  assert.ok((await (await get()).json()).devices.find((d: { id: string }) => d.id === phone.id).lastSentAt > 0);

  const left = await (await fetch(`${base}/api/push/devices/${phone.id}`, { method: "DELETE", headers: { cookie } })).json();
  assert.deepEqual(
    left.devices.map((d: { name: string }) => d.name),
    ["Edge on Windows"],
  );
  assert.equal((await call(`/api/push/devices/${phone.id}/test`, {})).status, 404);
});
