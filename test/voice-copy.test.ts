import { test } from "node:test";
import assert from "node:assert/strict";

// A voice message that the browser cut short (iPhones did: the file held 6 seconds of a longer
// message). The page keeps its own copy of the sound and sends that instead (web/src/voiceCopy.ts),
// tells the person when the microphone stopped by itself (web/src/voice.ts takeNote), and Claude is
// told when what it got is shorter than what was recorded (server/hearing.ts takeLines).

const { PcmCopy, fitRate, resample, wavOf, cutShort, COPY_MAX_BYTES } = await import("../web/src/voiceCopy.ts");
const { takeNote } = await import("../web/src/voice.ts");
const { takeLines } = await import("../server/hearing.ts");
const { cleanAttachments } = await import("../server/prompt.ts");

/** `seconds` of a 220 Hz tone at `rate`, in blocks of 4096 like a ScriptProcessor gives. */
function tone(seconds: number, rate: number): Float32Array[] {
  const all = new Float32Array(Math.round(seconds * rate));
  for (let i = 0; i < all.length; i++) all[i] = 0.5 * Math.sin((2 * Math.PI * 220 * i) / rate);
  const out: Float32Array[] = [];
  for (let i = 0; i < all.length; i += 4096) out.push(all.subarray(i, i + 4096));
  return out;
}

test("the copy keeps the sound at 16 kHz, whatever rate the microphone runs at", () => {
  for (const rate of [48_000, 44_100, 16_000]) {
    const copy = new PcmCopy(rate);
    for (const block of tone(12, rate)) copy.push(block);
    assert.ok(Math.abs(copy.seconds - 12) < 0.01, `${rate}: ${copy.seconds}`);
    const s = copy.samples();
    assert.equal(s.length, Math.round(copy.seconds * 16_000));
    // Still the tone: loud, not clipped, not silence.
    const peak = s.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    assert.ok(peak > 0.45 * 0x7fff && peak <= 0x7fff, `${rate}: peak ${peak}`);
    assert.equal(copy.heardAnything, true);
  }
  // A microphone held by something else sends pure silence: no copy worth sending.
  const silent = new PcmCopy(48_000);
  silent.push(new Float32Array(48_000));
  assert.equal(silent.heardAnything, false);
});

test("the copy stops growing at the longest a voice message can be", () => {
  const copy = new PcmCopy(16_000, 16_000, 2);
  for (const block of tone(5, 16_000)) copy.push(block);
  assert.ok(copy.seconds <= 2.3, String(copy.seconds));
});

test("a copy sent in place of the recording always fits under the 15 MB audio limit", () => {
  assert.equal(fitRate(30), 16_000);
  assert.equal(fitRate(7 * 60), 16_000);
  // Fifteen minutes doesn't fit at 16 kHz: it goes at a lower rate, never under 8 kHz.
  const long = fitRate(15 * 60);
  assert.ok(long >= 8_000 && long < 16_000, String(long));
  assert.ok(44 + 15 * 60 * long * 2 <= COPY_MAX_BYTES);
  assert.ok(COPY_MAX_BYTES < 15 * 1024 * 1024);
  const down = resample(new Int16Array(16_000).fill(1000), 16_000, 8_000);
  assert.equal(down.length, 8_000);
  assert.equal(down[100], 1000);
});

test("the copy is a WAV file the server and the speech models can read", async () => {
  const samples = new Int16Array([0, 1000, -1000, 32767]);
  const wav = wavOf(samples, 16_000);
  assert.equal(wav.type, "audio/wav");
  const b = Buffer.from(await wav.arrayBuffer());
  assert.equal(b.length, 44 + 8);
  assert.equal(b.toString("ascii", 0, 4), "RIFF");
  assert.equal(b.toString("ascii", 8, 12), "WAVE");
  assert.equal(b.readUInt16LE(22), 1);
  assert.equal(b.readUInt32LE(24), 16_000);
  assert.equal(b.readUInt16LE(34), 16);
  assert.equal(b.readUInt32LE(40), 8);
  assert.equal(b.readInt16LE(46), 1000);
});

test("a recording that plays well short of what was said counts as cut short; a little short doesn't", () => {
  assert.equal(cutShort(6, 24), true, "6 s of a 24 s message");
  assert.equal(cutShort(23.6, 24), false, "the end of a file is a moment short");
  assert.equal(cutShort(2.2, 3), false, "under a second and a half off");
  assert.equal(cutShort(270, 300), false, "within a tenth");
  assert.equal(cutShort(null, 10), true, "a file that won't play at all");
});

test("the person is told when the microphone stopped by itself, or the recording came out short", () => {
  assert.equal(takeNote({ ranFor: 12 }, 12), null);
  assert.equal(takeNote({ ranFor: 24, rescued: 6 }, 24), null, "a rescued recording is whole: nothing to say");
  assert.match(takeNote({ ranFor: 6.2, micEnded: true }, 6.2)!, /^The microphone stopped by itself at 0:06/);
  assert.match(takeNote({ ranFor: 24, short: 6 }, 6)!, /plays for 0:06, shorter than the 0:24 you recorded/);
});

test("Claude is told when a voice message is shorter than the recording, or the microphone stopped", () => {
  const warn = console.warn;
  const logged: string[] = [];
  console.warn = (s: string) => void logged.push(s);
  try {
    assert.deepEqual(takeLines({ voice: true, seconds: 12, ranFor: 12.3, mediaType: "audio/mp4" }, 12.1), []);
    assert.deepEqual(takeLines({ voice: false, ranFor: 30, mediaType: "audio/mp4" }, 6), [], "a file picked from disk");
    assert.equal(logged.length, 0);

    const [short] = takeLines({ voice: true, seconds: 24, ranFor: 24, mediaType: "audio/mp4" }, 6);
    assert.match(short!, /recorded for 0:24, but this file plays for only 0:06: the end is missing/);
    // With just the words, the page's own measure stands in for the machine's.
    assert.match(takeLines({ voice: true, seconds: 6, ranFor: 24, mediaType: "audio/mp4" }, null)[0]!, /only 0:06/);
    const [ended] = takeLines({ voice: true, seconds: 6, ranFor: 6, micEnded: true, mediaType: "audio/mp4" }, 6);
    assert.match(ended!, /^The microphone stopped by itself at 0:06/);
    // A rescued one is whole: nothing for Claude, but the log says it happened.
    assert.deepEqual(takeLines({ voice: true, seconds: 24, ranFor: 24.2, rescued: 6, mediaType: "audio/wav" }, 24), []);
    assert.equal(logged.length, 4);
    assert.match(logged[3]!, /audio\/wav, recorder ran 24\.2 s, file plays 24 s, browser's recording played 6 s so the page's own copy was sent/);
  } finally {
    console.warn = warn;
  }
});

test("the server keeps how a voice message was recorded, and nothing else", () => {
  const data = Buffer.from("RIFF").toString("base64");
  const [a] = cleanAttachments([{ kind: "audio", name: "Voice message", mediaType: "audio/wav", data, voice: true, seconds: 24.04, ranFor: 24.21, micEnded: true, rescued: 6, junk: 1 }]);
  assert.deepEqual(a, { kind: "audio", name: "Voice message", mediaType: "audio/wav", data, voice: true, seconds: 24, ranFor: 24.2, micEnded: true, rescued: 6 });
  const [b] = cleanAttachments([{ kind: "audio", name: "memo.m4a", mediaType: "audio/mp4", data, ranFor: 9, micEnded: true }]);
  assert.deepEqual(b, { kind: "audio", name: "memo.m4a", mediaType: "audio/mp4", data });
});
