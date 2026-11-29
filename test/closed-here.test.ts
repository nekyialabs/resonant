import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { SESSION_A, assistant, tmp, user, writeSession } from "./helpers.ts";

const { ClosedHere } = await import("../server/closed-here.ts");
const { listAllSessions } = await import("../server/sessions.ts");

// A session Resonant was just using, written to a moment ago (by Resonant itself).
const transcript = writeSession("C--work-closed-here", SESSION_A, [user("tomato beds", { cwd: "C:\\work\\closed" }), assistant("m1", "claude-opus-5-5", {}, "hi")]);
const file = path.join(tmp, "closed-here-test.json");

const rowFor = async (closedAt: Map<string, number>) =>
  (await listAllSessions({ get: () => undefined, closedAt } as never)).find((s) => s.sessionId === SESSION_A)!;

test("a session Resonant closed doesn't look open in a terminal, even after Resonant restarts", async () => {
  const now = Date.now();
  fs.utimesSync(transcript, new Date(now - 2_000), new Date(now - 2_000));

  // Nothing noted: a recent write looks like someone else's.
  assert.equal((await rowFor(new ClosedHere(file))).maybeOpenElsewhere, true);

  // Resonant closes it (or stops), and starts again: what it noted is read back from disk.
  const before = new ClosedHere(file);
  before.set(SESSION_A, now);
  before.flush();
  const after = new ClosedHere(file);
  assert.equal(after.get(SESSION_A), now);
  assert.equal((await rowFor(after)).maybeOpenElsewhere, false);

  // Written to after that, by something else: the notice is right to show.
  fs.utimesSync(transcript, new Date(now + 60_000), new Date(now + 60_000));
  assert.equal((await rowFor(after)).maybeOpenElsewhere, true);
});

test("old notes are dropped, and a broken file starts empty", () => {
  fs.writeFileSync(file, JSON.stringify({ [SESSION_A]: Date.now() - 3 * 24 * 60 * 60_000, other: "nope" }));
  assert.equal(new ClosedHere(file).size, 0);
  fs.writeFileSync(file, "{ not json");
  assert.equal(new ClosedHere(file).size, 0);
});
