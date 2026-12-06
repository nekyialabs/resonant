import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { tmp } from "./helpers.ts";

const { Orchestrator, checkCron } = await import("../server/orchestrator.ts");
const { conditionsMet, cleanConditions, localClock } = await import("../server/conditions.ts");
const { registerRoutines } = await import("../server/routines-routes.ts");
const auth = await import("../server/auth.ts");
const express = (await import("express")).default;

const SESSION = "33333333-3333-4333-8333-333333333333";
const folder = fs.mkdtempSync(path.join(tmp, "work-"));
let fileNo = 0;

/** An orchestrator with a fake clock and a fake Claude Code. */
function setup(start = "2026-11-26T10:00:00Z") {
  let now = new Date(start);
  const sent: { to: string; text: string; mode?: string; noFullAccess?: boolean }[] = [];
  let busy: string | null = null;
  let failNew: string | null = null;
  let home = false;
  const driver = {
    startNew: async (cwd: string, text: string, mode?: string, limits?: { noFullAccess?: boolean }) => {
      if (failNew) throw new Error(failNew);
      sent.push({ to: `new:${cwd}`, text, ...(mode ? { mode } : {}), ...(limits?.noFullAccess ? { noFullAccess: true } : {}) });
      return "44444444-4444-4444-8444-444444444444";
    },
    sendTo: async (sessionId: string, text: string, mode?: string, limits?: { noFullAccess?: boolean }) => {
      if (home) return { wait: "This is a home session that runs in another app.", never: true };
      if (busy) return { wait: busy };
      sent.push({ to: sessionId, text, ...(mode ? { mode } : {}), ...(limits?.noFullAccess ? { noFullAccess: true } : {}) });
      return null;
    },
    changed: () => {},
  };
  const file = path.join(tmp, `routines-${++fileNo}.json`);
  const o = new Orchestrator(driver, { file, now: () => now, timeZone: "UTC" });
  return {
    o,
    sent,
    file,
    advance: (minutes: number) => (now = new Date(now.getTime() + minutes * 60_000)),
    setBusy: (reason: string | null) => (busy = reason),
    setFailNew: (reason: string | null) => (failNew = reason),
    setHome: (on: boolean) => (home = on),
  };
}

test("conditions: away, back, time windows across midnight, and days", () => {
  const ctx = { minuteOfDay: 23 * 60 + 30, weekday: "sat" as const, awayMinutes: 150, returnedAfterMinutes: null };
  assert.equal(conditionsMet([{ type: "away", minutes: 120 }], ctx), true);
  assert.equal(conditionsMet([{ type: "away", minutes: 180 }], ctx), false);
  assert.equal(conditionsMet([{ type: "back", minutes: 60 }], ctx), false);
  assert.equal(conditionsMet([{ type: "back", minutes: 60 }], { ...ctx, returnedAfterMinutes: 90 }), true);
  assert.equal(conditionsMet([{ type: "time", after: "22:00", before: "02:00" }], ctx), true);
  assert.equal(conditionsMet([{ type: "time", after: "09:00", before: "17:00" }], ctx), false);
  assert.equal(conditionsMet([{ type: "days", days: ["sat", "sun"] }], ctx), true);
  assert.equal(conditionsMet([{ type: "days", days: ["mon"] }, { type: "away", minutes: 1 }], ctx), false);
  assert.equal(conditionsMet([], ctx), false, "a watcher with no conditions never fires");
  assert.throws(() => cleanConditions([{ type: "time", after: "25:00" }]), /HH:MM/);
  assert.throws(() => cleanConditions([]), /at least one/);
  assert.deepEqual(localClock(new Date("2026-11-26T13:05:00Z"), "UTC"), { minuteOfDay: 13 * 60 + 5, weekday: "thu" });
});

test("cron: five fields, and no more often than every 5 minutes", () => {
  assert.equal(checkCron("0 9 * * 1-5", "UTC").length, 4);
  assert.throws(() => checkCron("* * * * *"), /every 5 minutes/);
  assert.throws(() => checkCron("0 0 9 * * *"), /five-part/);
  assert.throws(() => checkCron("nonsense here and there ok"), /doesn't parse/);
});

test("checks what the page sends", () => {
  const { o } = setup();
  assert.throws(() => o.create({ prompt: "", target: { kind: "new", cwd: folder }, schedule: { kind: "cron", cron: "0 9 * * *" } }), /prompt/);
  assert.throws(() => o.create({ prompt: "hi", target: { kind: "new", cwd: path.join(folder, "nope") }, schedule: { kind: "cron", cron: "0 9 * * *" } }), /Folder not found/);
  assert.throws(() => o.create({ prompt: "hi", target: { kind: "session", sessionId: "x" }, schedule: { kind: "cron", cron: "0 9 * * *" } }), /session/);
  assert.throws(() => o.create({ prompt: "hi", target: { kind: "session", sessionId: SESSION }, schedule: { kind: "once", at: "2026-11-25T10:00:00Z" } }), /passed/);
  const r = o.create({ prompt: "Check the build\nand more", target: { kind: "session", sessionId: SESSION }, schedule: { kind: "cron", cron: "0  9 * * *" } });
  assert.equal(r.name, "Check the build", "the name defaults to the prompt's first line");
  assert.deepEqual(r.schedule, { kind: "cron", cron: "0 9 * * *" });
});

test("a timer fires once, into a new session, with a header saying why", async () => {
  const { o, sent, advance } = setup();
  const r = o.create({ name: "Nightly notes", prompt: "Write up today", target: { kind: "new", cwd: folder }, schedule: { kind: "once", at: "2026-11-26T10:05:00Z" } });
  await o.tick();
  assert.equal(sent.length, 0);
  advance(6);
  await o.tick();
  await o.tick();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, `new:${folder}`);
  assert.match(sent[0].text, /^\[Resonant · "Nightly notes" · timer\]\n\nWrite up today$/);
  const view = o.overview().routines.find((x) => x.id === r.id)!;
  assert.equal(view.done, true);
  assert.equal(view.nextRun, null);
  assert.equal(view.lastSessionId, "44444444-4444-4444-8444-444444444444");
  assert.equal(o.overview().runs[0].outcome, "started");
});

test("a busy session makes a run wait and retry, logged once", async () => {
  const { o, sent, advance, setBusy } = setup();
  o.create({ prompt: "Ping", target: { kind: "session", sessionId: SESSION }, schedule: { kind: "once", at: "2026-11-26T10:01:00Z" } });
  setBusy("Claude is busy in that session.");
  advance(2);
  await o.tick();
  advance(1);
  await o.tick();
  assert.equal(sent.length, 0);
  assert.equal(o.overview().runs.length, 1);
  assert.equal(o.overview().runs[0].outcome, "waiting");
  assert.ok(o.overview().routines[0].waitingSince);
  setBusy(null);
  advance(1);
  await o.tick();
  assert.equal(sent.length, 1);
  assert.equal(o.overview().runs[0].outcome, "started");
  assert.equal(o.overview().routines[0].waitingSince, null);
});

test("a run that waits too long is skipped", async () => {
  const { o, sent, advance, setBusy } = setup();
  o.create({ prompt: "Ping", target: { kind: "session", sessionId: SESSION }, schedule: { kind: "once", at: "2026-11-26T10:01:00Z" } });
  setBusy("busy");
  advance(2);
  await o.tick();
  advance(6 * 60 + 1);
  await o.tick();
  assert.equal(sent.length, 0);
  assert.equal(o.overview().runs[0].outcome, "skipped");
  assert.equal(o.overview().routines[0].done, true);
});

test("a run aimed at a home session fails at once instead of waiting for hours", async () => {
  const { o, sent, advance, setHome } = setup();
  o.create({ prompt: "Ping", target: { kind: "session", sessionId: SESSION }, schedule: { kind: "once", at: "2026-11-26T10:01:00Z" } });
  setHome(true);
  advance(2);
  await o.tick();
  assert.equal(sent.length, 0);
  assert.equal(o.overview().runs[0].outcome, "failed");
  assert.match(o.overview().runs[0].detail ?? "", /home session/);
  assert.equal(o.overview().routines[0].waitingSince, null);
  assert.equal(o.overview().routines[0].done, true);
  // Nothing left to retry on the next tick.
  advance(1);
  await o.tick();
  assert.equal(o.overview().runs.length, 1);
});

test("a timer missed by more than 12 hours is skipped, not fired late", async () => {
  const { o, sent, advance } = setup();
  o.create({ prompt: "Ping", target: { kind: "session", sessionId: SESSION }, schedule: { kind: "once", at: "2026-11-26T10:01:00Z" } });
  advance(13 * 60);
  await o.tick();
  assert.equal(sent.length, 0);
  assert.match(o.overview().runs[0].detail ?? "", /off/);
});

test("an away watcher fires after the gap, then rests for its cooldown", async () => {
  const { o, sent, advance } = setup();
  o.notePresence();
  o.create({
    name: "Tidy up",
    prompt: "Summarise open work",
    target: { kind: "session", sessionId: SESSION },
    schedule: { kind: "when", conditions: [{ type: "away", minutes: 60 }], cooldownMinutes: 120 },
  });
  advance(30);
  await o.tick();
  assert.equal(sent.length, 0);
  advance(31);
  await o.tick();
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /watcher: away 1h/);
  advance(60);
  await o.tick();
  assert.equal(sent.length, 1, "still resting");
  assert.ok(o.overview().routines[0].nextRun);
  advance(61);
  await o.tick();
  assert.equal(sent.length, 2);
});

test("a back watcher fires when you return after long enough, never on the clock", async () => {
  const { o, sent, advance } = setup();
  o.notePresence();
  o.create({
    prompt: "Welcome back: what changed?",
    target: { kind: "session", sessionId: SESSION },
    schedule: { kind: "when", conditions: [{ type: "back", minutes: 120 }], cooldownMinutes: 60 },
  });
  advance(30);
  o.notePresence();
  await o.tick();
  assert.equal(sent.length, 0, "30 minutes isn't long enough");
  advance(180);
  await o.tick();
  assert.equal(sent.length, 0, "the clock alone doesn't fire it");
  o.notePresence();
  await new Promise((r) => setImmediate(r));
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /you're back/);
});

test("a disabled routine doesn't fire, and run-now still works", async () => {
  const { o, sent, advance } = setup();
  const r = o.create({
    prompt: "Ping",
    enabled: false,
    target: { kind: "session", sessionId: SESSION },
    schedule: { kind: "when", conditions: [{ type: "away", minutes: 5 }], cooldownMinutes: 5 },
  });
  advance(60);
  await o.tick();
  assert.equal(sent.length, 0);
  const run = await o.runNow(r.id);
  assert.equal(run?.outcome, "started");
  assert.match(sent[0].text, /run by hand/);
});

test("a run by hand on a busy session says so instead of queueing", async () => {
  const { o, setBusy } = setup();
  const r = o.create({ prompt: "Ping", target: { kind: "session", sessionId: SESSION }, schedule: { kind: "cron", cron: "0 9 * * *" } });
  setBusy("Claude is busy in that session.");
  const run = await o.runNow(r.id);
  assert.equal(run?.outcome, "skipped");
  assert.equal(o.overview().routines[0].waitingSince, null);
});

test("a failed start is logged and doesn't retry", async () => {
  const { o, sent, advance, setFailNew } = setup();
  setFailNew("Claude Code stopped: not signed in");
  o.create({ prompt: "Ping", target: { kind: "new", cwd: folder }, schedule: { kind: "once", at: "2026-11-26T10:01:00Z" } });
  advance(2);
  await o.tick();
  await o.tick();
  assert.equal(sent.length, 0);
  assert.equal(o.overview().runs.length, 1);
  assert.equal(o.overview().runs[0].outcome, "failed");
  assert.match(o.overview().runs[0].detail!, /not signed in/);
});

test("a routine's own permission mode goes with each run, and stays when it's paused", async () => {
  const { o, sent } = setup();
  assert.throws(() => o.create({ prompt: "hi", mode: "yolo", target: { kind: "new", cwd: folder }, schedule: { kind: "cron", cron: "0 9 * * *" } }), /permission mode/);
  const plain = o.create({ prompt: "As before", target: { kind: "session", sessionId: SESSION }, schedule: { kind: "cron", cron: "0 9 * * *" } });
  assert.equal(plain.mode, null, "no mode: the session's own, as before");
  const edits = o.create({ prompt: "Fix lint", mode: "acceptEdits", target: { kind: "session", sessionId: SESSION }, schedule: { kind: "cron", cron: "0 9 * * *" } });
  const full = o.create({ prompt: "Nightly clean", mode: "bypassPermissions", target: { kind: "new", cwd: folder }, schedule: { kind: "cron", cron: "0 3 * * *" } });
  await o.runNow(plain.id);
  await o.runNow(edits.id);
  await o.runNow(full.id);
  assert.equal(sent[0].mode, undefined);
  assert.equal(sent[1].mode, "acceptEdits");
  assert.deepEqual([sent[2].to, sent[2].mode], [`new:${folder}`, "bypassPermissions"]);
  // The page's switch sends only enabled: the mode stays.
  o.update(full.id, { enabled: false });
  assert.equal(o.get(full.id)!.mode, "bypassPermissions");
  o.update(full.id, { mode: null });
  assert.equal(o.get(full.id)!.mode, null);
});

test("a routine Claude set up or changed never takes Full access from the session or the defaults", async () => {
  const { o, sent } = setup();
  const target = { kind: "session", sessionId: SESSION };
  const schedule = { kind: "cron", cron: "0 9 * * *" };
  const byClaude = o.create({ prompt: "Check the build", target, schedule }, { kind: "claude", sessionId: SESSION });
  const yours = o.create({ prompt: "Morning notes", target, schedule });
  await o.runNow(byClaude.id);
  await o.runNow(yours.id);
  assert.equal(sent[0].noFullAccess, true);
  assert.equal(sent[1].noFullAccess, undefined, "yours runs as before");
  // Claude rewording yours marks it; Claude only moving its time doesn't.
  o.update(yours.id, { schedule: { kind: "cron", cron: "0 10 * * *" } }, "claude");
  assert.equal(o.get(yours.id)!.claudeChanged, undefined);
  o.update(yours.id, { prompt: "Something else" }, "claude");
  assert.equal(o.get(yours.id)!.claudeChanged, true);
  o.update(yours.id, { mode: null, target: { kind: "new", cwd: folder } }, "claude");
  // Pausing it on the page leaves the mark; saving the whole form clears it.
  o.update(yours.id, { enabled: false });
  assert.equal(o.get(yours.id)!.claudeChanged, true);
  o.update(yours.id, { prompt: "Something else", enabled: true, target: { kind: "new", cwd: folder }, schedule });
  assert.equal(o.get(yours.id)!.claudeChanged, undefined);
  o.update(byClaude.id, { prompt: "Check the build", target, schedule });
  await o.runNow(byClaude.id);
  assert.equal(sent[2].noFullAccess, undefined, "you saved it: it's yours now");
});

test("after /clear, routines, timers and watchers aimed at the session follow it, keeping Full access (#27)", async () => {
  const { o, sent, file } = setup();
  const NEXT = "55555555-5555-4555-8555-555555555555";
  const OTHER = "66666666-6666-4666-8666-666666666666";
  const target = { kind: "session", sessionId: SESSION };
  const routine = o.create({ prompt: "Morning", mode: "bypassPermissions", target, schedule: { kind: "cron", cron: "0 9 * * *" } });
  const timer = o.create({ prompt: "Tea", target, schedule: { kind: "once", at: "2026-11-26T12:00:00Z" } }, { kind: "claude", sessionId: SESSION });
  const watcher = o.create({ prompt: "Welcome back", target, schedule: { kind: "when", conditions: [{ type: "back", minutes: 60 }], cooldownMinutes: 60 } });
  const elsewhere = o.create({ prompt: "Other", target: { kind: "session", sessionId: OTHER }, schedule: { kind: "cron", cron: "0 9 * * *" } });
  const fresh = o.create({ prompt: "New", target: { kind: "new", cwd: folder }, schedule: { kind: "cron", cron: "0 9 * * *" } });
  assert.equal(o.followSession(SESSION, NEXT), 3);
  for (const r of [routine, timer, watcher]) assert.deepEqual(o.get(r.id)!.target, { kind: "session", sessionId: NEXT });
  assert.equal(o.get(routine.id)!.mode, "bypassPermissions", "the mode the person gave stays");
  assert.equal(o.get(routine.id)!.claudeChanged, undefined, "moving it isn't Claude changing it");
  assert.deepEqual(o.get(timer.id)!.madeBy, { kind: "claude", sessionId: NEXT });
  assert.deepEqual(o.get(elsewhere.id)!.target, { kind: "session", sessionId: OTHER });
  assert.deepEqual(o.get(fresh.id)!.target, { kind: "new", cwd: folder });
  await o.runNow(routine.id);
  assert.deepEqual([sent[0].to, sent[0].mode], [NEXT, "bypassPermissions"]);
  assert.equal(o.followSession(SESSION, NEXT), 0, "nothing left on the old id");
  // Saved: a restart keeps the new target.
  const again = new Orchestrator({ startNew: async () => "x", sendTo: async () => null, changed: () => {} }, { file, timeZone: "UTC" });
  assert.deepEqual(again.get(routine.id)!.target, { kind: "session", sessionId: NEXT });
});

test("routines survive a restart, and a cron routine shows its next run", () => {
  const { o, file } = setup();
  o.create({ name: "Morning", prompt: "Plan the day", target: { kind: "new", cwd: folder }, schedule: { kind: "cron", cron: "0 9 * * *" } });
  o.start();
  assert.ok(o.overview().routines[0].nextRun);
  o.stop();
  const again = new Orchestrator({ startNew: async () => "x", sendTo: async () => null, changed: () => {} }, { file, timeZone: "UTC" });
  assert.equal(again.overview().routines[0].name, "Morning");
});

test("editing a routine reschedules it; pausing clears a wait", async () => {
  const { o, setBusy, advance } = setup();
  const r = o.create({ prompt: "Ping", target: { kind: "session", sessionId: SESSION }, schedule: { kind: "once", at: "2026-11-26T10:01:00Z" } });
  setBusy("busy");
  advance(2);
  await o.tick();
  assert.ok(o.get(r.id)!.waitingSince);
  o.update(r.id, { enabled: false });
  assert.equal(o.get(r.id)!.waitingSince, null);
  o.update(r.id, { enabled: true, schedule: { kind: "once", at: "2026-11-27T08:00:00Z" } });
  assert.equal(o.get(r.id)!.done, false);
  assert.equal(o.overview().routines[0].nextRun, "2026-11-27T08:00:00.000Z");
  o.remove(r.id);
  assert.equal(o.overview().routines.length, 0);
});

test("the routes need a login and answer with plain errors", async () => {
  const { o } = setup();
  const app = express();
  app.use(express.json());
  app.post("/api/login", (req, res) => {
    auth.setSessionCookie(req, res);
    res.json({ ok: true });
  });
  registerRoutines(app, o);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  assert.equal((await fetch(`${base}/api/routines`)).status, 401);
  const cookie = (await fetch(`${base}/api/login`, { method: "POST" })).headers.get("set-cookie")!.split(";")[0]!;
  const call = (method: string, p: string, body?: object) =>
    fetch(base + p, { method, headers: { cookie, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });

  const bad = await call("POST", "/api/routines", { prompt: "x", target: { kind: "new", cwd: folder }, schedule: { kind: "cron", cron: "* * * * *" } });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /every 5 minutes/);

  const made = await call("POST", "/api/routines", { prompt: "x", target: { kind: "new", cwd: folder }, schedule: { kind: "cron", cron: "30 8 * * 1-5" } });
  assert.equal(made.status, 201);
  const { routine } = await made.json();
  const list = await (await call("GET", "/api/routines")).json();
  assert.equal(list.routines[0].id, routine.id);
  assert.equal(list.timeZone, "UTC");

  assert.equal((await call("PATCH", "/api/routines/nope", { enabled: false })).status, 404);
  assert.equal((await (await call("PATCH", `/api/routines/${routine.id}`, { enabled: false })).json()).routine.enabled, false);

  const cron = await (await call("GET", "/api/routines/cron?expr=0%209%20*%20*%20*")).json();
  assert.equal(cron.ok, true);
  assert.equal(cron.next.length, 4);
  assert.equal((await (await call("GET", "/api/routines/cron?expr=nope")).json()).ok, false);

  assert.equal((await call("DELETE", `/api/routines/${routine.id}`)).status, 200);
  o.stop();
});
