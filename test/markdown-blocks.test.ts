import { test } from "node:test";
import assert from "node:assert/strict";

const { splitBlocks } = await import("../web/src/markdownBlocks.ts");

test("finished paragraphs split off; the last one stays open", () => {
  const b = splitBlocks("One.\n\nTwo.\n\nThr");
  assert.deepEqual(b.done, ["One.\n\n", "Two.\n\n"]);
  assert.equal(b.open, "Thr");
  assert.equal(b.openFence, false);
});

test("a blank line doesn't end a block until the next line starts", () => {
  assert.deepEqual(splitBlocks("One.\n\n").done, []);
  assert.deepEqual(splitBlocks("One.\n\nT").done, ["One.\n\n"]);
});

test("indented lines after a blank line stay with the block above", () => {
  const b = splitBlocks("1. First\n\n   more of the first\n\n2. Second");
  assert.deepEqual(b.done, ["1. First\n\n   more of the first\n\n"]);
  assert.equal(b.open, "2. Second");
});

test("blank lines inside a code fence don't split it, and an open fence is reported", () => {
  const open = splitBlocks("Look:\n\n```ts\nconst a = 1;\n\nconst b = 2;\n");
  assert.deepEqual(open.done, ["Look:\n\n"]);
  assert.equal(open.open, "```ts\nconst a = 1;\n\nconst b = 2;\n");
  assert.equal(open.openFence, true);
  const closed = splitBlocks("```ts\nconst a = 1;\n\nconst b = 2;\n```\n\nAfter");
  assert.deepEqual(closed.done, ["```ts\nconst a = 1;\n\nconst b = 2;\n```\n\n"]);
  assert.equal(closed.open, "After");
  assert.equal(closed.openFence, false);
});

test("a fence closes only with the same character, at least as long", () => {
  assert.equal(splitBlocks("````\n```\n\nstill code").openFence, true);
  assert.equal(splitBlocks("~~~\n```\n\nstill code").openFence, true);
  assert.equal(splitBlocks("~~~\nx\n~~~\n\nnot code").openFence, false);
  // Inline code that starts a line isn't a fence.
  assert.equal(splitBlocks("```a``` is inline\n\nNext").openFence, false);
});

test("finished blocks never change as more text arrives", () => {
  const full = "# Title\n\nSome *text*.\n\n- a\n- b\n\n```js\nx()\n\ny()\n```\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\nEnd.";
  let kept: string[] = [];
  for (let i = 1; i <= full.length; i++) {
    const { done, open } = splitBlocks(full.slice(0, i));
    assert.deepEqual(done.slice(0, kept.length), kept, `at ${i}`);
    assert.equal(done.join("") + open, full.slice(0, i));
    kept = done;
  }
  assert.equal(kept.length, 5);
});
