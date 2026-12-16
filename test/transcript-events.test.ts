import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.ts";

const { holdsAny, transcriptEvents } = await import("../server/transcript-events.ts");

const dir = path.join(tmp, "events");
fs.mkdirSync(dir, { recursive: true });
const jsonl = (...entries: object[]) => entries.map((e) => JSON.stringify(e) + "\n").join("");

function counter() {
  let parsed = 0;
  const read = transcriptEvents<string>({
    context: () => undefined,
    mayMatch: (line) => holdsAny(line, ['"wanted"']),
    extract: (entry, push) => {
      parsed++;
      push(String(entry.n));
    },
  });
  return { read, parsed: () => parsed };
}

test("reads a file once, then only the lines added since", async () => {
  const file = path.join(dir, "grow.jsonl");
  fs.writeFileSync(file, jsonl({ wanted: 1, n: 1 }, { other: 1, n: 2 }, { wanted: 1, n: 3 }));
  const c = counter();
  assert.deepEqual(await c.read(file), ["1", "3"]);
  assert.equal(c.parsed(), 2, "the line mayMatch turned down is never parsed");
  assert.deepEqual(await c.read(file), ["1", "3"]);
  assert.equal(c.parsed(), 2, "nothing new, nothing read");
  fs.appendFileSync(file, jsonl({ wanted: 1, n: 4 }));
  assert.deepEqual(await c.read(file), ["1", "3", "4"]);
  assert.equal(c.parsed(), 3);
});

test("a last line still being written waits; a whole one with no newline counts once", async () => {
  const file = path.join(dir, "partial.jsonl");
  fs.writeFileSync(file, jsonl({ wanted: 1, n: 1 }) + '{"wanted":1,"n":');
  const c = counter();
  assert.deepEqual(await c.read(file), ["1"]);
  fs.appendFileSync(file, "2}");
  assert.deepEqual(await c.read(file), ["1", "2"], "whole JSON already, so it counts");
  fs.appendFileSync(file, "\n" + jsonl({ wanted: 1, n: 3 }));
  assert.deepEqual(await c.read(file), ["1", "2", "3"], "and isn't counted twice once its newline comes");
});

test("a file that got shorter or was replaced is read again from the start", async () => {
  const file = path.join(dir, "replaced.jsonl");
  fs.writeFileSync(file, jsonl({ wanted: 1, n: 1 }, { wanted: 1, n: 2 }));
  const c = counter();
  assert.deepEqual(await c.read(file), ["1", "2"]);
  fs.writeFileSync(file, jsonl({ wanted: 1, n: 9 }));
  assert.deepEqual(await c.read(file), ["9"]);
  fs.writeFileSync(file, jsonl({ wanted: 1, n: 7 }, { wanted: 1, n: 8 }));
  assert.deepEqual(await c.read(file), ["7", "8"], "same start length, different start");
});

test("lines bigger than one read, and many lines, come through whole", async () => {
  const file = path.join(dir, "big.jsonl");
  const big = "x".repeat(3 * 1024 * 1024);
  const lines = [{ wanted: 1, n: 1, big }, ...Array.from({ length: 5000 }, (_, i) => ({ wanted: 1, n: i + 2 })), { wanted: 1, n: "last", big }];
  fs.writeFileSync(file, jsonl(...lines));
  const c = counter();
  const got = await c.read(file);
  assert.equal(got.length, lines.length);
  assert.equal(got[0], "1");
  assert.equal(got.at(-1), "last");
});

test("two asks at once read each line once", async () => {
  const file = path.join(dir, "together.jsonl");
  fs.writeFileSync(file, jsonl(...Array.from({ length: 100 }, (_, i) => ({ wanted: 1, n: i }))));
  const c = counter();
  const [a, b] = await Promise.all([c.read(file), c.read(file)]);
  assert.equal(a.length, 100);
  assert.equal(b.length, 100);
  assert.equal(c.parsed(), 100);
});

test("a missing file has no events", async () => {
  assert.deepEqual(await counter().read(path.join(dir, "nope.jsonl")), []);
});
