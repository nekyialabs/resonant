import { test } from "node:test";
import assert from "node:assert/strict";

// The details card's "Last turn": how long the last turn took and how fast the model wrote,
// from the result Claude Code sends when a turn ends.
const { Transcript, lastTurnSpeed, speedText } = await import("../web/src/transcript.ts");

test("the last finished turn's time, tokens and speed while the model was answering", () => {
  const t = new Transcript();
  t.add({ type: "result", subtype: "success", duration_ms: 3_000, duration_api_ms: 1_000, usage: { output_tokens: 40 } }, true);
  t.add({ type: "result", subtype: "success", duration_ms: 42_000, duration_api_ms: 30_000, usage: { output_tokens: 1_830 } }, true);
  const s = lastTurnSpeed(t.items);
  assert.deepEqual(s, { ms: 42_000, tokens: 1_830, perSecond: 61 });
  assert.equal(speedText(s!), "42s · 61 tokens a second");
});

test("without token counts or a long enough turn it says only the time, and nothing before a turn ends", () => {
  assert.equal(lastTurnSpeed(new Transcript().items), null);
  const t = new Transcript();
  t.add({ type: "result", subtype: "success", duration_ms: 800, usage: { output_tokens: 12 } }, true);
  assert.equal(speedText(lastTurnSpeed(t.items)!), "0.8s · 12 tokens");
  const u = new Transcript();
  u.add({ type: "result", subtype: "success", duration_ms: 65_000 }, true);
  assert.equal(speedText(lastTurnSpeed(u.items)!), "1m 5s");
});
