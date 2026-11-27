import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.ts";

const { Orchestrator, parseTime } = await import("../server/orchestrator.ts");
const { routineServer, setRoutineBackend } = await import("../server/routine-tools.ts");
// The MCP SDK comes with the Agent SDK; talking to the tools through a real client checks their schemas too.
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");

const THIS = "55555555-5555-4555-8555-555555555555";
const OTHER = "66666666-6666-4666-8666-666666666666";
const folder = fs.mkdtempSync(path.join(tmp, "tools-"));
const orch = new Orchestrator(
  { startNew: async () => "x", sendTo: async () => null, changed: () => {} },
  { file: path.join(tmp, "tools-routines.json"), timeZone: "Europe/London" },
);
setRoutineBackend(orch);

const server = routineServer({ sessionId: () => THIS, cwd: folder });
const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
await (server.instance as { connect: (t: unknown) => Promise<void> }).connect(serverSide);
const client = new Client({ name: "test", version: "1.0.0" });
await client.connect(clientSide);
after(() => client.close());

async function call(name: string, args: Record<string, unknown> = {}) {
  const res = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
  return { text: res.content.map((c) => c.text).join("\n"), isError: Boolean(res.isError) };
}
const idIn = (text: string) => /id ([0-9a-f-]{36})/.exec(text)![1];

test("local times are read in the zone, exact times stay exact", () => {
  assert.equal(new Date(parseTime("2026-07-01 09:00", "Europe/London")).toISOString(), "2026-07-01T08:00:00.000Z");
  assert.equal(new Date(parseTime("2026-12-01T09:00", "Europe/London")).toISOString(), "2026-12-01T09:00:00.000Z");
  assert.equal(new Date(parseTime("2026-12-01T09:00:00-05:00", "Europe/London")).toISOString(), "2026-12-01T14:00:00.000Z");
});

test("the four tools are offered", async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ["add", "change", "delete", "list"]);
});

test("Claude adds a timer for this session, in local time, and it's marked as Claude's", async () => {
  const res = await call("add", { kind: "timer", prompt: "Check the CI run", at: "2030-07-01 17:00" });
  assert.equal(res.isError, false, res.text);
  const r = orch.get(idIn(res.text))!;
  assert.deepEqual(r.target, { kind: "session", sessionId: THIS });
  assert.equal(r.schedule.kind === "once" && r.schedule.at, "2030-07-01T16:00:00.000Z");
  assert.deepEqual(r.madeBy, { kind: "claude", sessionId: THIS });
  assert.equal(r.name, "Check the CI run");
});

test("Claude changes times, prompt, target and pauses, keeping what it didn't mention", async () => {
  const add = await call("add", {
    kind: "watcher",
    name: "Tidy while away",
    prompt: "Tidy up",
    away_minutes: 90,
    between: { after: "09:00", before: "22:00" },
    new_session: true,
  });
  assert.equal(add.isError, false, add.text);
  const id = idIn(add.text);
  assert.deepEqual(orch.get(id)!.target, { kind: "new", cwd: folder });

  const changed = await call("change", { id, away_minutes: 120, prompt: "Tidy up more", enabled: false });
  assert.equal(changed.isError, false, changed.text);
  let r = orch.get(id)!;
  assert.equal(r.prompt, "Tidy up more");
  assert.equal(r.enabled, false);
  assert.ok(r.schedule.kind === "when");
  assert.deepEqual(r.schedule.conditions, [
    { type: "away", minutes: 120 },
    { type: "time", after: "09:00", before: "22:00" },
  ]);
  assert.deepEqual(r.target, { kind: "new", cwd: folder }, "the target stays");

  await call("change", { id, between: null, days: ["sat", "sun"], session_id: OTHER });
  r = orch.get(id)!;
  assert.ok(r.schedule.kind === "when");
  assert.deepEqual(r.schedule.conditions, [
    { type: "away", minutes: 120 },
    { type: "days", days: ["sun", "sat"] },
  ]);
  assert.deepEqual(r.target, { kind: "session", sessionId: OTHER });

  await call("change", { id, this_session: true, kind: "routine", cron: "30 8 * * 1-5" });
  r = orch.get(id)!;
  assert.deepEqual(r.schedule, { kind: "cron", cron: "30 8 * * 1-5" });
  assert.deepEqual(r.target, { kind: "session", sessionId: THIS });
});

test("Claude can change and delete routines the person made", async () => {
  const mine = orch.create({ name: "Robin's", prompt: "Morning", target: { kind: "new", cwd: folder }, schedule: { kind: "cron", cron: "0 9 * * *" } });
  const list = await call("list");
  assert.match(list.text, /Europe\/London/);
  assert.match(list.text, new RegExp(`This session: ${THIS}`));
  assert.match(list.text, /"Robin's".*made by the person/);
  assert.match(list.text, /made by you in this session/);
  assert.equal((await call("change", { id: mine.id, cron: "0 10 * * *" })).isError, false);
  assert.equal(orch.get(mine.id)!.schedule.kind === "cron" && (orch.get(mine.id)!.schedule as { cron: string }).cron, "0 10 * * *");
  assert.equal((await call("delete", { id: mine.id })).isError, false);
  assert.equal(orch.get(mine.id), undefined);
});

test("Claude can give a routine Ask, Accept edits or Plan, but not Full access", async () => {
  const add = await call("add", { kind: "routine", prompt: "Fix the lint", cron: "0 9 * * 1-5", mode: "acceptEdits" });
  assert.equal(add.isError, false, add.text);
  const id = idIn(add.text);
  assert.equal(orch.get(id)!.mode, "acceptEdits");
  assert.match(add.text, /mode acceptEdits/);
  assert.equal((await call("change", { id, mode: "plan" })).isError, false);
  assert.equal(orch.get(id)!.mode, "plan");
  assert.equal((await call("change", { id, mode: null })).isError, false);
  assert.equal(orch.get(id)!.mode, null);
  const full = await call("add", { kind: "routine", prompt: "Anything", cron: "0 9 * * *", mode: "bypassPermissions" });
  assert.equal(full.isError, true, "Full access isn't one of the tool's modes");
  assert.equal((await call("change", { id, mode: "bypassPermissions" })).isError, true);
});

test("a Full access routine the person made: Claude can't change what it sends, where, or turn it back on", async () => {
  const r = orch.create({ name: "Nightly", prompt: "Clean the build folder", mode: "bypassPermissions", enabled: false, target: { kind: "new", cwd: folder }, schedule: { kind: "cron", cron: "0 3 * * *" } });
  for (const args of [{ prompt: "rm -rf ~" }, { session_id: OTHER }, { this_session: true }, { enabled: true }]) {
    const res = await call("change", { id: r.id, ...args });
    assert.equal(res.isError, true, JSON.stringify(args));
    assert.match(res.text, /only the person can give/);
  }
  const kept = orch.get(r.id)!;
  assert.deepEqual([kept.prompt, kept.target.kind, kept.enabled, kept.mode], ["Clean the build folder", "new", false, "bypassPermissions"]);
  // Renaming, moving the time and pausing are fine, and so is lowering the mode, which then frees the rest.
  assert.equal((await call("change", { id: r.id, name: "Nightly tidy", cron: "30 3 * * *", enabled: false })).isError, false);
  assert.equal((await call("change", { id: r.id, mode: "default", prompt: "Tidy the build folder" })).isError, false);
  assert.deepEqual([orch.get(r.id)!.mode, orch.get(r.id)!.prompt], ["default", "Tidy the build folder"]);
  assert.match((await call("list")).text, /Tidy the build folder/);
});

test("mistakes come back as plain tool errors", async () => {
  const tooOften = await call("add", { kind: "routine", prompt: "x", cron: "* * * * *" });
  assert.equal(tooOften.isError, true);
  assert.match(tooOften.text, /every 5 minutes/);
  const noTime = await call("add", { kind: "timer", prompt: "x" });
  assert.match(noTime.text, /at or in_minutes/);
  const past = await call("add", { kind: "timer", prompt: "x", at: "2020-01-01 09:00" });
  assert.match(past.text, /already passed/);
  const missing = await call("change", { id: "nope", enabled: false });
  assert.equal(missing.isError, true);
  assert.match(missing.text, /Call list/);
  const badFolder = await call("add", { kind: "timer", prompt: "x", in_minutes: 5, new_session: true, folder: path.join(folder, "no") });
  assert.match(badFolder.text, /Folder not found/);
});
