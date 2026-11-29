import { test, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import "./helpers.ts";

const express = (await import("express")).default;
const auth = await import("../server/auth.ts");
const { config } = await import("../server/config.ts");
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
const call = (p: string, method = "GET", body?: unknown) =>
  fetch(base + p, { method, headers: { cookie, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });

test("settings need a login", async () => {
  assert.equal((await fetch(`${base}/api/settings`)).status, 401);
});

test("defaults, idle time and mod panes save, and reach the running server", async () => {
  const res = await call("/api/settings", "PATCH", { defaults: { model: "opus", effort: "high", mode: "acceptEdits" }, idleCloseMinutes: 45, modPanes: false });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { defaults: object; idleCloseMinutes: number; modPanes: boolean };
  assert.deepEqual(body.defaults, { model: "opus", effort: "high", mode: "acceptEdits" });
  assert.equal(config.idleCloseMinutes, 45);
  assert.equal(config.modPanes, false);
  // New sessions get Resonant's defaults ahead of Claude Code's own.
  assert.equal(settings.sessionDefaults().mode, "acceptEdits");

  // Clearing a default leaves the rest; null puts a number back to .env's value.
  await call("/api/settings", "PATCH", { defaults: { model: "opus" }, idleCloseMinutes: null, modPanes: true });
  assert.deepEqual(settings.clodDefaults(), { model: "opus" });
  assert.equal(config.idleCloseMinutes, 30);
});

test("out-of-range minutes and junk defaults are refused or dropped", async () => {
  assert.equal((await call("/api/settings", "PATCH", { liveWindowMinutes: 0 })).status, 400);
  assert.equal((await call("/api/settings", "PATCH", { idleCloseMinutes: "lots" })).status, 400);
  const body = (await (await call("/api/settings", "PATCH", { defaults: { mode: "yolo", effort: "huge" } })).json()) as { defaults: object };
  assert.deepEqual(body.defaults, {});
});

test("the password only changes with the current one, to something long enough", async () => {
  assert.equal((await call("/api/settings/password", "POST", { current: "wrong", next: "a-long-new-password" })).status, 403);
  assert.equal((await call("/api/settings/password", "POST", { current: "test-password", next: "short" })).status, 400);
  assert.equal(config.password, "test-password");
});

test("the agent's name saves per machine, goes back to Claude when cleared, and leaves Claude Code alone", async () => {
  let heard = 0;
  const stop = settings.onSettingsChange(() => heard++);
  assert.equal(settings.agentName(), "Claude");
  const body = (await (await call("/api/settings", "PATCH", { agentName: "  Sage   the  Second " })).json()) as { agentName: string };
  assert.equal(body.agentName, "Sage the Second");
  assert.equal(settings.agentName(), "Sage the Second");
  assert.equal(heard, 1);
  assert.equal(
    settings.withAgentName("Claude wants to run a command. Claude Code asked."),
    "Sage the Second wants to run a command. Claude Code asked.",
  );

  assert.equal((await call("/api/settings", "PATCH", { agentName: "x".repeat(41) })).status, 400);
  assert.equal((await call("/api/settings", "PATCH", { agentName: 7 })).status, 400);
  assert.equal(settings.agentName(), "Sage the Second");

  // A name from before (Home's own) is taken only when none is set.
  settings.adoptAgentName("Wren");
  assert.equal(settings.agentName(), "Sage the Second");

  for (const clear of ["", "Claude", null]) {
    await call("/api/settings", "PATCH", { agentName: "Wren" });
    assert.equal(settings.agentName(), "Wren");
    assert.equal(((await (await call("/api/settings", "PATCH", { agentName: clear })).json()) as { agentName: string }).agentName, "Claude");
  }
  settings.adoptAgentName("Wren");
  assert.equal(settings.agentName(), "Wren");
  await call("/api/settings", "PATCH", { agentName: null });
  stop();
});

test("signing out everywhere (a new password) makes every old cookie worthless", async () => {
  const fresh = (await fetch(`${base}/api/login`, { method: "POST" })).headers.get("set-cookie")!.split(";")[0]!;
  const asks = (c: string) => fetch(`${base}/api/settings`, { headers: { cookie: c } }).then((r) => r.status);
  assert.equal(await asks(fresh), 200);
  auth.signOutEverywhere();
  assert.equal(await asks(fresh), 401);
  assert.equal(await asks(cookie), 401);
  const after = (await fetch(`${base}/api/login`, { method: "POST" })).headers.get("set-cookie")!.split(";")[0]!;
  assert.equal(await asks(after), 200, "signing in again works");
});

test("voice messages are heard for just the words until full listening is turned on", () => {
  assert.equal(settings.voiceListening(), "words");
  assert.equal(settings.currentSettings().voiceListening, "words");
  assert.equal(settings.updateSettings({ voiceListening: "full" }).voiceListening, "full");
  assert.equal(settings.voiceListening(), "full");
  // Anything else leaves it as it was.
  assert.equal(settings.updateSettings({ voiceListening: "loud" }).voiceListening, "full");
  assert.equal(settings.updateSettings({ voiceListening: "words" }).voiceListening, "words");
});

test("each machine picks its speech model, the best available unless it chooses", () => {
  assert.equal(settings.speechModel(), "auto");
  const now = settings.currentSettings();
  assert.equal(now.speechModel, "auto");
  assert.deepEqual(
    now.speechModels?.map((m) => m.id),
    ["tiny", "base", "small", "small.en", "turbo", "parakeet"],
  );
  assert.equal(now.speechModels?.find((m) => m.recommended)?.id, "parakeet");
  assert.equal(settings.updateSettings({ speechModel: "small.en" }).speechModel, "small.en");
  assert.equal(settings.speechModel(), "small.en");
  assert.throws(() => settings.updateSettings({ speechModel: "huge" }), /speechModel is "auto" or one of/);
  assert.equal(settings.updateSettings({ speechModel: "auto" }).speechModel, "auto");
});
