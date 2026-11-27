#!/usr/bin/env node
// A stand-in for hear-music in tests: answers `listen --help` and `listen <file>` with a fixed
// hearing, so Clod's side can be tested without Python or the model. A file whose name holds
// "broken" fails the way a damaged file would.
const [cmd, file] = process.argv.slice(2);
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
process.stdout.write(
  JSON.stringify({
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
  }),
);
