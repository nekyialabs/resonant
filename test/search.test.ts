import { test } from "node:test";
import assert from "node:assert/strict";
import { assistant, SESSION_B, user, writeSession } from "./helpers.ts";

const { makeSnippet, messageFromEntry, parseQuery, search } = await import("../server/search.ts");

test("quoted phrases stay together and terms are lower-cased", () => {
  assert.deepEqual(parseQuery('Tailscale "phone access"  PM2'), ["tailscale", "phone access", "pm2"]);
  assert.deepEqual(parseQuery("   "), []);
});

test("only conversation text is searchable", () => {
  assert.equal(messageFromEntry(user("<system-reminder>noise</system-reminder>")), null);
  assert.equal(messageFromEntry(user("hidden", { isSidechain: true })), null);
  assert.equal(messageFromEntry({ type: "summary", summary: "x" }), null);
  const toolOnly = { type: "user", message: { role: "user", content: [{ type: "tool_result", content: "tool output" }] } };
  assert.equal(messageFromEntry(toolOnly), null);
  assert.equal(messageFromEntry(assistant("m", "claude-opus-5-5", {}, "Hello there"))?.text, "Hello there");
});

test("snippets centre on the match", () => {
  const text = "a".repeat(300) + " needle " + "b".repeat(300);
  const s = makeSnippet(text, "needle", 10);
  assert.ok(s.startsWith("…") && s.endsWith("…") && s.includes("needle"));
});

test("search finds sessions where one message holds every term", async () => {
  writeSession("C--work-demo", SESSION_B, [
    user("Set up Tailscale so I can reach Resonant from my phone"),
    assistant("m1", "claude-opus-5-5", {}, "I will run tailscale serve for the phone."),
    assistant("m2", "claude-opus-5-5", {}, "Unrelated reply about PM2."),
  ]);
  const mine = (await search("tailscale phone")).find((r) => r.sessionId === SESSION_B);
  assert.ok(mine);
  assert.equal(mine.matchCount, 2);
  assert.equal(mine.cwd, "C:\\work\\demo");
  assert.equal((await search("tailscale pm2")).find((r) => r.sessionId === SESSION_B), undefined);
  assert.equal((await search("tailscale", { cwd: "C:\\elsewhere" })).length, 0);
});
