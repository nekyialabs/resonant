import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.ts";

// When the mantel on Home has gone stale (issue #33). What the HUD makes of it is in hud.test.ts.
process.env.RESONANT_TIMEZONE = "Europe/London";

const { HomeStore } = await import("../server/home.ts");
const { homeServer, setHomeBackend } = await import("../server/home-tools.ts");
const { dayPart, mantelStale, MANTEL_STALE_HOURS } = await import("../server/home-note.ts");
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");

const AGENT = { kind: "claude", sessionId: "s1" } as const;
const H = 3_600_000;
let dirNo = 0;
const fresh = () => new HomeStore(fs.mkdtempSync(path.join(tmp, `home-note-${++dirNo}-`)));
const later = (hours: number) => new Date(Date.now() + hours * H);

test("the day has three parts in local time, and the small hours still belong to the evening before", () => {
  const at = (iso: string) => dayPart(new Date(iso), "Europe/London");
  assert.deepEqual(at("2026-12-12T04:30:00Z"), { part: "evening", key: "2026-12-11 evening" });
  assert.deepEqual(at("2026-12-12T05:00:00Z"), { part: "morning", key: "2026-12-12 morning" });
  assert.deepEqual(at("2026-12-12T11:59:00Z"), { part: "morning", key: "2026-12-12 morning" });
  assert.deepEqual(at("2026-12-12T12:00:00Z"), { part: "afternoon", key: "2026-12-12 afternoon" });
  assert.deepEqual(at("2026-12-12T17:00:00Z"), { part: "evening", key: "2026-12-12 evening" });
  assert.deepEqual(at("2026-12-12T23:59:00Z"), { part: "evening", key: "2026-12-12 evening" });
  // Summer time: 11:30 UTC is 12:30 in London.
  assert.equal(dayPart(new Date("2026-07-01T11:30:00Z"), "Europe/London").part, "afternoon");
});

test("the mantel goes stale on its own; a look, a change or a still true quiets it", () => {
  const s = fresh();
  assert.equal(mantelStale(s.get(), later(0)), true, "never set");
  s.markLooked();
  assert.equal(mantelStale(s.get(), later(1)), false, "a look counts for an empty one too");
  const t = fresh();
  t.setMantel({ note: "Still here" }, AGENT);
  const set = t.get().mantel.updatedAt;
  assert.equal(mantelStale(t.get(), later(MANTEL_STALE_HOURS - 0.5)), false);
  assert.equal(mantelStale(t.get(), later(MANTEL_STALE_HOURS + 0.5)), true);
  t.mantelStillTrue();
  assert.equal(t.get().mantel.updatedAt, set, "still true changes nothing on the mantel");
  assert.equal(mantelStale(t.get(), later(MANTEL_STALE_HOURS - 0.5)), false);
});

test("look records the agent's look; mantel still_true leaves the mantel as it is", async () => {
  const dir = fs.mkdtempSync(path.join(tmp, "home-note-tools-"));
  const s = new HomeStore(dir);
  setHomeBackend(s);
  s.setMantel({ note: "By the fire" }, AGENT);
  const server = homeServer({ sessionId: () => "s1", cwd: tmp });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await (server.instance as { connect: (t: unknown) => Promise<void> }).connect(serverSide);
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(clientSide);
  after(() => client.close());
  const call = async (name: string, args: Record<string, unknown> = {}) =>
    ((await client.callTool({ name, arguments: args })) as { content: { text: string }[] }).content.map((c) => c.text).join("\n");

  const before = s.get().mantel;
  assert.match(await call("mantel", { still_true: true }), /^Noted: your mantel still fits, left as it is\. It says: .*note: "By the fire"/);
  assert.deepEqual(s.get().mantel, before);
  assert.ok(s.get().checks.stillTrueAt);
  assert.equal(s.get().checks.lookedAt, null, "still true isn't a look at their notes");
  await call("look");
  assert.ok(s.get().checks.lookedAt);
  // Kept across a restart.
  const again = new HomeStore(dir);
  assert.equal(again.get().checks.lookedAt, s.get().checks.lookedAt);
});
