import { test } from "node:test";
import assert from "node:assert/strict";
import { assistant, SESSION_A, user, writeSession, writeSubagent } from "./helpers.ts";

const { costOf, normalizeModel, priceFor, sessionUsage, tokensFromUsage, UsageCollector, usageOverview } = await import(
  "../server/usage.ts"
);

const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

test("model ids from every platform map to one price", () => {
  for (const id of ["claude-opus-5-5", "claude-opus-5-5[1m]", "us.anthropic.claude-opus-5-5", "claude-opus-5-5@20261101"]) {
    assert.equal(normalizeModel(id), "claude-opus-5-5");
    assert.deepEqual(priceFor(id), { input: 4, output: 20, cacheRead: 0.2 });
  }
  // claude-opus-5 must not swallow claude-opus-5-5, or the reverse
  assert.equal(priceFor("claude-opus-5")?.input, 5);
  assert.equal(priceFor("claude-sonnet-4-6")?.input, 3);
  assert.equal(priceFor("gpt-5"), null);
});

test("Haiku 5.5 switches to the long-prompt price past 100K tokens", () => {
  assert.equal(priceFor("claude-haiku-5-5", 50_000)?.input, 0.1);
  assert.equal(priceFor("claude-haiku-5-5", 150_000)?.input, 0.5);
});

test("cost adds every token kind at its own rate", () => {
  const tokens = { input: 1e6, output: 1e6, cacheRead: 1e6, cacheWrite5m: 1e6, cacheWrite1h: 1e6 };
  // Opus 5.5: 4 + 20 + 0.2 + 4 x 1.25 + 4 x 2
  close(costOf("claude-opus-5-5", tokens)!, 37.2);
  close(costOf("claude-opus-5-5", tokens, "fast")!, 74.4);
  assert.equal(costOf("mystery-model", tokens), null);
});

test("older usage objects without the 5m/1h split count as 5-minute writes", () => {
  assert.deepEqual(tokensFromUsage({ input_tokens: 3, output_tokens: 4, cache_creation_input_tokens: 10 }), {
    input: 3,
    output: 4,
    cacheRead: 0,
    cacheWrite5m: 10,
    cacheWrite1h: 0,
  });
});

test("an API call split over several lines is counted once", () => {
  const c = new UsageCollector();
  const usage = { input_tokens: 10, output_tokens: 100 };
  c.add(assistant("msg_1", "claude-opus-5-5", usage, "part one"));
  c.add(assistant("msg_1", "claude-opus-5-5", usage, "part two"));
  c.add(assistant("msg_2", "claude-opus-5-5", usage));
  c.add(user("hello"));
  c.add(assistant("msg_3", "<synthetic>", usage));
  const s = c.summary();
  assert.equal(s.messages, 2);
  assert.equal(s.output, 200);
});

test("unknown models keep their tokens but stay out of the cost", () => {
  const c = new UsageCollector();
  c.add(assistant("a", "claude-sonnet-5-5", { output_tokens: 1e6 }));
  c.add(assistant("b", "someone-else-1", { output_tokens: 1e6 }));
  const s = c.summary();
  close(s.costUsd, 10);
  assert.equal(s.output, 2e6);
  assert.deepEqual(s.unpricedModels, ["someone-else-1"]);
});

test("session totals include subagents", async () => {
  writeSession("C--work-demo", SESSION_A, [user("build it"), assistant("m1", "claude-opus-5-5", { input_tokens: 1e6 })]);
  writeSubagent("C--work-demo", SESSION_A, "agent-x", [assistant("s1", "claude-haiku-5-5", { output_tokens: 1e6 })]);
  const s = await sessionUsage(SESSION_A);
  assert.ok(s);
  close(s.costUsd, 4 + 0.5);
  close(s.subagents!.costUsd, 0.5);
  assert.deepEqual(Object.keys(s.byModel).sort(), ["claude-haiku-5-5", "claude-opus-5-5"]);
  assert.equal(await sessionUsage("33333333-3333-4333-8333-333333333333"), null);

  const overview = await usageOverview(0);
  assert.ok(overview.sessions.some((x) => x.sessionId === SESSION_A));
});
