import { test } from "node:test";
import assert from "node:assert/strict";

// The bars while recording a voice message (web/src/voice.ts). The browser's automatic gain is
// off, so a phone held away is far quieter than a headset: the meter evens itself out.

const { meterLevel, newMeter, METER_RANGE_DB } = await import("../web/src/voice.ts");

const rms = (db: number) => 10 ** (db / 20);
/** Talk at `db` with a 10 dB swing, as the meter sees it after a couple of seconds. */
function talking(db: number): number[] {
  const m = newMeter();
  const out: number[] = [];
  for (let i = 0; i < 60; i++) out.push(meterLevel(rms(db + (i % 2 ? 0 : -10)), m));
  return out.slice(-10);
}

test("a quiet microphone moves the bars as much as a loud one", () => {
  for (const db of [-45, -30, -15]) {
    const levels = talking(db);
    assert.ok(Math.max(...levels) > 0.9, `${db} dB peaks fill the bars: ${levels}`);
    assert.ok(Math.min(...levels) < 0.8, `${db} dB still rises and falls: ${levels}`);
  }
});

test("silence rests, and the meter eases back after a loud moment", () => {
  const m = newMeter();
  assert.equal(meterLevel(0, m), 0);
  assert.equal(meterLevel(rms(-80), m), 0);
  meterLevel(rms(-5), m);
  const after = m.top;
  for (let i = 0; i < 100; i++) meterLevel(rms(-80), m);
  assert.ok(m.top < after - 20, "the loudest moment eases back");
  assert.ok(m.top >= -45 && METER_RANGE_DB === 40, "but never so far that room noise fills the bars");
});
