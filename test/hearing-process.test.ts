import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.ts";

// The speech and sound models run in a process of their own that exits when there's nothing to
// hear, so the memory they hold (about 2 GB for Parakeet) goes back to the system for certain.
// These check the process itself, with no model needed: it starts when asked, answers, lets
// itself go when idle, and a crash fails only what it was hearing, with the next note starting afresh.

const { HearingProcess } = await import("../server/listen/process.ts");
const { SAMPLE_RATE } = await import("../server/listen/dsp.ts");

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (ok: () => boolean, ms = 15_000) => {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (ok()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return ok();
};
const wave = new Float32Array(SAMPLE_RATE);

test("the hearing process answers, then exits after a while with nothing to hear", async () => {
  const hp = new HearingProcess();
  hp.idleMs = 300;
  assert.equal(hp.pid, null, "nothing runs until there's something to hear");
  // No sound model in this folder: the process says so, and the server carries on.
  await assert.rejects(hp.tag(path.join(tmp, "no-model-here"), wave), /class_labels_indices\.csv|sherpa-onnx/);
  const pid = hp.pid;
  assert.ok(pid, "it's running after answering");
  assert.ok(await until(() => hp.pid === null), "let go when idle");
  assert.ok(await until(() => !alive(pid)), "and the process is gone, with its memory");
  // Short audio needs no model at all, and comes back as it went.
  const rows = await hp.tag(path.join(tmp, "no-model-here"), new Float32Array(10));
  assert.deepEqual(rows, []);
  assert.notEqual(hp.pid, pid, "a new note starts a new process");
  hp.stop();
});

test("if the hearing process dies mid-note, that note fails with why, and the next one starts it again", async () => {
  const hp = new HearingProcess();
  hp.idleMs = 60_000;
  const dir = fs.mkdtempSync(path.join(tmp, "hp-"));
  await hp.tag(dir, new Float32Array(10));
  const first = hp.pid!;
  const hearing = hp.tag(dir, wave);
  process.kill(first);
  await assert.rejects(hearing, /the hearing process stopped|class_labels_indices/);
  if (await until(() => !alive(first))) {
    assert.deepEqual(await hp.tag(dir, new Float32Array(10)), []);
    assert.ok(hp.pid && hp.pid !== first);
  }
  hp.stop();
});
