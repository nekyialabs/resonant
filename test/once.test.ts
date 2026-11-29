import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { tmp } from "./helpers.ts";

// Never lose a message or a Keep tap: the page saves each write with an id of its own until the
// machine has it (web/src/outbox.ts), and the machine takes each id once (server/once.ts).

const express = (await import("express")).default;
const auth = await import("../server/auth.ts");
const settings = await import("../server/clod-settings.ts");
const { Once } = await import("../server/once.ts");
const { KeepStore } = await import("../server/keep.ts");
const { registerKeep } = await import("../server/keep-routes.ts");
const { step } = await import("../web/src/outbox.ts");

test("an id is remembered with its answer, across a restart, and a failed one is forgotten", () => {
  const file = path.join(tmp, "once-a.json");
  const a = new Once(() => file);
  assert.equal(a.seen("tap-00000001"), undefined);
  a.take("tap-00000001");
  assert.equal(a.seen("tap-00000001")?.status, undefined, "taken, not answered yet");
  a.answered("tap-00000001", 200, { entry: { id: "e1" } });
  a.take("tap-00000002");
  a.forget("tap-00000002");
  // A new Resonant (after a restart) reads the same file.
  const b = new Once(() => file);
  assert.deepEqual(b.seen("tap-00000001")?.answer, { entry: { id: "e1" } });
  assert.equal(b.seen("tap-00000001")?.status, 200);
  assert.equal(b.seen("tap-00000002"), undefined);
  // A big answer is kept short.
  b.answered("tap-00000003", 200, { big: "x".repeat(20_000) });
  assert.deepEqual(new Once(() => file).seen("tap-00000003")?.answer, { ok: true });
});

test("ids older than two days are let go", () => {
  const file = path.join(tmp, "once-b.json");
  fs.writeFileSync(file, JSON.stringify({ "old-00000001": { at: Date.now() - 49 * 3600_000, status: 200 }, "new-00000001": { at: Date.now(), status: 200 } }));
  const o = new Once(() => file);
  assert.equal(o.seen("old-00000001"), undefined);
  assert.ok(o.seen("new-00000001"));
});

test("a Keep tap sent twice with the same id is logged once, and both get the same answer", async () => {
  const dir = fs.mkdtempSync(path.join(tmp, "keep-once-"));
  const s = new KeepStore(dir, () => {}, () => new Date("2026-11-28T10:00:00Z"));
  const app = express();
  app.use(express.json());
  app.post("/api/login", (req, res) => {
    auth.setSessionCookie(req, res);
    res.json({ ok: true });
  });
  registerKeep(app, s);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const cookie = (await fetch(`${base}/api/login`, { method: "POST" })).headers.get("set-cookie")!.split(";")[0]!;
  const call = (method: string, p: string, body?: object) =>
    fetch(base + p, { method, headers: { cookie, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  settings.setKeepSettings({ on: true });

  // The page learns this machine takes each tap once.
  assert.equal(((await (await call("GET", "/api/keep/settings")).json()) as { once?: boolean }).once, true);

  const first = await call("POST", "/api/keep/care?once=glass-0000001", { kind: "water" });
  const again = await call("POST", "/api/keep/care?once=glass-0000001", { kind: "water" });
  assert.equal(first.status, 200);
  assert.equal(again.status, 200);
  assert.deepEqual(await again.json(), await first.json());
  // Without an id, or with a new one, it's a new glass.
  assert.equal((await call("POST", "/api/keep/care?once=glass-0000002", { kind: "water" })).status, 200);
  const day = (await (await call("GET", "/api/keep/ledger")).json()) as { ledger: { care: { kind: string }[] } };
  assert.equal(day.ledger.care.filter((c) => c.kind === "water").length, 2);

  // A refusal is answered the same way the second time, and writes nothing either time.
  const bad = await call("POST", "/api/keep/care?once=glass-0000003", { kind: "nope" });
  const badAgain = await call("POST", "/api/keep/care?once=glass-0000003", { kind: "nope" });
  assert.equal(bad.status, 400);
  assert.equal(badAgain.status, 400);
  // An id that isn't one is ignored (the write goes as usual).
  assert.equal((await call("POST", "/api/keep/care?once=x", { kind: "meal" })).status, 200);
});

const item = (cid: string, extra: object = {}) => ({
  cid,
  machine: "local",
  sessionId: "s1",
  msg: { type: "send" as const, sessionId: "s1", text: cid, cid },
  at: 1,
  state: "waiting" as const,
  ...extra,
});

test("the outbox: a message waits, goes, and leaves only when its machine has it", () => {
  let list = step([], { type: "add", item: item("a") });
  list = step(list, { type: "sending", cid: "a" });
  assert.equal(list[0]!.state, "sending");
  assert.equal(list[0]!.tried, true);
  // The socket dropped before the answer: it waits again, to go with the same cid.
  list = step(list, { type: "lost", machine: "local" });
  assert.equal(list[0]!.state, "waiting");
  assert.equal(list[0]!.cid, "a");
  list = step(list, { type: "sending", cid: "a" });
  list = step(list, { type: "taken", cid: "a" });
  assert.equal(list.length, 0);
});

test("the outbox: a refused message says why, and can be tried again or taken back", () => {
  let list = step([], { type: "add", item: item("a") });
  list = step(list, { type: "sending", cid: "a" });
  list = step(list, { type: "refused", cid: "a", error: "Session not found" });
  assert.deepEqual([list[0]!.state, list[0]!.error], ["failed", "Session not found"]);
  // Dropping the socket doesn't touch a refused message.
  assert.equal(step(list, { type: "lost", machine: "local" }), list);
  const retried = step(list, { type: "retry", cid: "a" });
  assert.deepEqual([retried[0]!.state, retried[0]!.error], ["waiting", undefined]);
  assert.equal(step(list, { type: "remove", cid: "a" }).length, 0);
});

test("the outbox: moves that make no sense change nothing", () => {
  const list = step([], { type: "add", item: item("a") });
  assert.equal(step(list, { type: "retry", cid: "a" }), list, "only a refused message is retried");
  assert.equal(step(list, { type: "taken", cid: "zzz" }), list, "an id from another tab");
  assert.equal(step(list, { type: "add", item: item("a") }), list, "the same message twice");
  assert.equal(step(list, { type: "lost", machine: "other" }), list);
});

test("the outbox: a voice message is heard on its machine before it goes in", () => {
  let list = step([], { type: "add", item: item("v") });
  assert.equal(step(list, { type: "hearing", cid: "v" }), list, "only a message on its way is heard");
  list = step(list, { type: "sending", cid: "v" });
  list = step(list, { type: "hearing", cid: "v" });
  assert.equal(list[0]!.state, "hearing");
  // The socket dropped while it was heard: it goes again with the same cid, and the machine says it's still hearing it.
  list = step(list, { type: "lost", machine: "local" });
  assert.equal(list[0]!.state, "waiting");
  list = step(list, { type: "sending", cid: "v" });
  list = step(list, { type: "hearing", cid: "v" });
  // Hearing can fail like any send: it says why, with Try again.
  const refused = step(list, { type: "refused", cid: "v", error: "The audio didn't arrive whole." });
  assert.deepEqual([refused[0]!.state, refused[0]!.error], ["failed", "The audio didn't arrive whole."]);
  assert.equal(step(list, { type: "taken", cid: "v" }).length, 0);
});
