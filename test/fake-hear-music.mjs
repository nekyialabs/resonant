#!/usr/bin/env node
// A stand-in for hear-music in tests: answers `listen --help` and `listen <file>` with a fixed
// hearing, so Resonant's side can be tested without Python or the model. A file whose name holds
// "broken" fails the way a damaged file would; one whose name or first bytes hold "song" is heard as music.
// Speech comes with its words written down.
// `visualize` fails the way it does without librosa, and `spectrogram` draws a tiny PNG.
import fs from "node:fs";

const [cmd, file, ...rest] = process.argv.slice(2);
// A 1x1 PNG.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
if (cmd === "visualize") {
  process.stderr.write("librosa and matplotlib are needed for visualize\n");
  process.exit(1);
}
if (cmd === "spectrogram") {
  const out = rest[rest.indexOf("--out") + 1];
  fs.writeFileSync(out, Buffer.from(PNG, "base64"));
  process.stdout.write(JSON.stringify({ source: file, spectrogram: out }));
  process.exit(0);
}
if (cmd !== "listen") {
  process.stderr.write(`hear-music: error: argument command: invalid choice: '${cmd}'\n`);
  process.exit(2);
}
if (file === "--help") {
  process.stdout.write("usage: hear-music listen [-h] [--out OUT] input\n");
  process.exit(0);
}
if (!file || /broken/.test(file)) {
  process.stderr.write("ffmpeg couldn't read that file\n");
  process.exit(1);
}
const song = /song/.test(file) || (fs.existsSync(file) && /song/.test(fs.readFileSync(file, "latin1").slice(0, 64)));
process.stdout.write(
  JSON.stringify(song ? {
    source: file,
    duration: 49.2,
    summary: "0:49 of audio: mostly music (97%). Instruments: glockenspiel and piano. G minor, about 152 bpm.",
    mix: { speech: 0, singing: 0, music: 0.97, quiet: 0.03, other: 0 },
    voices: [],
    instruments: [{ label: "Glockenspiel" }, { label: "Piano" }],
    genres: [{ label: "Classical music" }],
    sounds: [],
    music_analysis: { tempo_bpm: 151.8, key: { tonic: "G", mode: "minor", confidence: 0.71 } },
  } : {
    source: file,
    duration: 12.4,
    summary: "0:12 of audio: mostly speech (75%), with quiet (15%). Also heard: dog (bark) at 0:06 and rain at 0:00.",
    mix: { speech: 0.75, singing: 0, music: 0.05, quiet: 0.15, other: 0.05 },
    voices: [{ label: "Speech", score: 0.8, peak: 0.97, seconds: 9.1 }],
    instruments: [],
    genres: [],
    sounds: [
      { label: "Dog", details: ["Bark"], group: "Animal", peak: 0.71, seconds: 1.4, times: [[6.24, 7.68]], ambience: false },
      { label: "Rain", details: [], group: "Natural sounds", peak: 0.44, seconds: 12, times: [[0, 12.4]], ambience: false },
    ],
    timeline: [{ start: 0, end: 12.4, label: "Speech", also: ["Rain"] }],
    top: [{ label: "Speech", kind: "speech", mean: 0.71, peak: 0.97 }],
    music_analysis: null,
    model: { name: "YAMNet (AudioSet, 521 classes)" },
    // What the speech was, as hear-music's listen writes it down (faster-whisper's shape).
    speech: {
      model: "faster-whisper/tiny",
      language: "en",
      text: "The tomatoes need water before the rain. Can you check the beds?",
      segments: [
        { start: 0.4, end: 3.9, text: " The tomatoes need water before the rain." },
        { start: 8.1, end: 9.8, text: " Can you check the beds?" },
      ],
    },
  }),
);
