import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { SESSION_B, assistant, user, writeSession } from "./helpers.ts";

const { setTitle, listAllSessions } = await import("../server/sessions.ts");

const file = writeSession("C--work-rename", SESSION_B, [user("first prompt about otters", { cwd: "C:\\work\\rename" }), assistant("m1", "claude-opus-5-5", {}, "hi")]);
const old = new Date("2026-11-20T10:00:00Z");
fs.utimesSync(file, old, old);
const registry = { get: () => undefined, closedAt: new Map<string, number>() } as never;

test("a rename sets the title Claude Code shows, without bumping the session", async () => {
  const saved = await setTitle(SESSION_B, "  Otter   notes \n");
  assert.equal(saved, "Otter notes");
  const row = (await listAllSessions(registry)).find((s) => s.sessionId === SESSION_B)!;
  assert.equal(row.title, "Otter notes");
  assert.equal(fs.statSync(file).mtimeMs, old.getTime());
  assert.equal(row.maybeOpenElsewhere, false);
});

test("an empty title is refused", async () => {
  await assert.rejects(setTitle(SESSION_B, "   "), /empty/);
});
