import { test } from "node:test";
import assert from "node:assert/strict";

// Paced tips (web/src/tips.ts): the first an hour after first use, at most one a day, each until
// it's closed, never again after, and none once they're turned off.
const { FIRST_AFTER_MS, TIPS, step } = await import("../web/src/tips.ts");
type State = Parameters<typeof step>[0];
type Event = Parameters<typeof step>[1];

const start = new Date(2026, 10, 28, 9, 0).getTime();
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

function run(events: Event[], from: State = { kind: "loading" }) {
  let state = from;
  const saved: unknown[] = [];
  for (const e of events) {
    const r = step(state, e);
    state = r.state;
    saved.push(...r.effects);
  }
  return { state, saved };
}
const shown = (s: State) => (s.kind === "showing" ? s.tip : null);

test("nothing in the first hour, then the first tip", () => {
  const a = run([
    { type: "loaded", history: null, now: start },
    { type: "check", now: start + FIRST_AFTER_MS - 1, keyboard: true },
  ]);
  assert.equal(shown(a.state), null);
  assert.equal(a.saved.length, 1, "first visit remembered");
  const b = run([{ type: "check", now: start + FIRST_AFTER_MS, keyboard: true }], a.state);
  assert.equal(shown(b.state), TIPS[0].id);
});

test("one a day: closing it leaves the rest of the day quiet, the next comes tomorrow", () => {
  const a = run([
    { type: "loaded", history: null, now: start },
    { type: "check", now: start + 2 * HOUR, keyboard: true },
    { type: "close" },
    { type: "check", now: start + 3 * HOUR, keyboard: true },
  ]);
  assert.equal(shown(a.state), null);
  const b = run([{ type: "check", now: start + DAY, keyboard: true }], a.state);
  assert.equal(shown(b.state), TIPS[1].id);
});

test("a tip not yet closed comes back on the next visit, even the next day, and isn't replaced", () => {
  const a = run([
    { type: "loaded", history: null, now: start },
    { type: "check", now: start + 2 * HOUR, keyboard: true },
  ]);
  assert.ok(a.state.kind === "showing");
  const reopened = run([
    { type: "loaded", history: a.state.history, now: start + 2 * DAY },
    { type: "check", now: start + 2 * DAY, keyboard: true },
  ]);
  assert.equal(shown(reopened.state), TIPS[0].id);
});

test("a phone skips the keyboard tips", () => {
  const a = run([
    { type: "loaded", history: null, now: start },
    { type: "check", now: start + 2 * HOUR, keyboard: false },
    { type: "used" },
    { type: "check", now: start + DAY + 2 * HOUR, keyboard: false },
  ]);
  const next = shown(a.state);
  assert.ok(next && !TIPS.find((t) => t.id === next)!.keyboard, `got ${next}`);
});

test("No more tips ends them for good, and when every tip is done nothing more shows", () => {
  const off = run([
    { type: "loaded", history: null, now: start },
    { type: "check", now: start + 2 * HOUR, keyboard: true },
    { type: "stop" },
    { type: "check", now: start + 9 * DAY, keyboard: true },
  ]);
  assert.equal(off.state.kind, "off");
  const back = run([{ type: "loaded", history: off.state.kind === "off" ? off.state.history : null, now: start + 10 * DAY }]);
  assert.equal(back.state.kind, "off");

  let s: State = run([{ type: "loaded", history: null, now: start }]).state;
  for (let d = 0; d < TIPS.length + 3; d++) s = run([{ type: "check", now: start + d * DAY + 2 * HOUR, keyboard: true }, { type: "close" }], s).state;
  assert.equal(s.kind === "resting" && s.history.done.length, TIPS.length);
  assert.equal(shown(run([{ type: "check", now: start + 30 * DAY, keyboard: true }], s).state), null);
});
