// Starts the built Clod for the page tests, on its own made-up world: a temp Claude config with
// one saved session, a temp data folder, a known password, and the stand-in Claude Code from
// test/fake-claude in place of the real one. Run `npm run build` first.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
// The real path, as Claude Code would record it: on Windows the temp folder can be a short name
// (C:\Users\RUNNER~1\...) and the Agent SDK looks sessions up under the long one.
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "clod-e2e-")));
const work = path.join(tmp, "garden-app");
fs.mkdirSync(work, { recursive: true });

process.env.CLAUDE_CONFIG_DIR = path.join(tmp, "claude");
process.env.DATA_DIR = path.join(tmp, "data");
process.env.APP_PASSWORD = "e2e-password";
process.env.HOST = "127.0.0.1";
process.env.PORT = process.env.PORT || "3299";
process.env.CLOD_CLAUDE_PATH = path.join(root, "test", "fake-claude", "claude.mjs");
process.env.CLOD_TIMEZONE = "UTC";
// A stand-in hear-music, so audio gets "heard" without Python or the sound model.
process.env.HEAR_MUSIC = `${process.execPath} ${path.join(root, "test", "fake-hear-music.mjs")}`;
// Its words come with it; Clod's own speech to text (which downloads Whisper) stays off.
process.env.CLOD_SPEECH_MODEL = "off";
// Set here so a .env in a developer's checkout (which only fills unset variables) adds no plugins.
process.env.CLOD_PLUGIN_DIRS = "";

// One earlier conversation, last touched an hour ago so it doesn't look open in a terminal.
export const SESSION = "33333333-3333-4333-8333-333333333333";
const dir = path.join(process.env.CLAUDE_CONFIG_DIR, "projects", work.replace(/[^a-zA-Z0-9]/g, "-"));
fs.mkdirSync(dir, { recursive: true });
const at = new Date(Date.now() - 60 * 60_000);
const base = { cwd: work, sessionId: SESSION, version: "2.1.0", isSidechain: false, timestamp: at.toISOString() };
const lines = [
  { ...base, type: "user", uuid: "e2e-u1", parentUuid: null, message: { role: "user", content: "Plan the tomato beds" } },
  {
    ...base,
    type: "assistant",
    uuid: "e2e-a1",
    parentUuid: "e2e-u1",
    message: { id: "msg_e2e1", type: "message", role: "assistant", model: "claude-fake-1", content: [{ type: "text", text: "Three beds, south facing." }], usage: { input_tokens: 10, output_tokens: 5 } },
  },
];
const file = path.join(dir, `${SESSION}.jsonl`);
fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
fs.utimesSync(file, at, at);
fs.writeFileSync(path.join(tmp, "work-folder.txt"), work);

// Never fork a live session (elsewhere.spec.ts): a home session Clod shows but won't open, in
// its own folder, and a session the Desktop app runs right now, found in a made-up process
// list (Clod reads it instead of the real one, and "closing" a process drops its row).
export const HOME_SESSION = "55555555-5555-4555-8555-555555555555";
export const DESKTOP_SESSION = "66666666-6666-4666-8666-666666666666";
// Also open in the Desktop app, for making a home session from its banner and the palette.
export const SEEDLINGS_SESSION = "77777777-7777-4777-8777-777777777777";
// Older than the tomato beds, so garden-app stays the latest folder and New session starts there.
const older = new Date(Date.now() - 2 * 60 * 60_000);
const homeWork = path.join(tmp, "wren-home");
const greenhouse = path.join(tmp, "greenhouse");
for (const d of [homeWork, greenhouse]) fs.mkdirSync(d, { recursive: true });
for (const [id, folder, said, reply] of [
  [HOME_SESSION, homeWork, "Good morning, Wren", "Morning. The door is open and the clock is set for two."],
  [DESKTOP_SESSION, greenhouse, "Sketch the greenhouse layout", "Two rows of benches, the door at the south end."],
  [SEEDLINGS_SESSION, greenhouse, "Water the seedlings", "A light mist morning and evening."],
]) {
  const d = path.join(process.env.CLAUDE_CONFIG_DIR, "projects", folder.replace(/[^a-zA-Z0-9]/g, "-"));
  fs.mkdirSync(d, { recursive: true });
  const b = { cwd: folder, sessionId: id, version: "2.1.0", isSidechain: false, timestamp: older.toISOString() };
  const f = path.join(d, `${id}.jsonl`);
  fs.writeFileSync(
    f,
    [
      { ...b, type: "user", uuid: `${id}-u1`, parentUuid: null, message: { role: "user", content: said } },
      { ...b, type: "assistant", uuid: `${id}-a1`, parentUuid: `${id}-u1`, message: { id: `msg_${id.slice(0, 4)}`, type: "message", role: "assistant", model: "claude-fake-1", content: [{ type: "text", text: reply }], usage: { input_tokens: 10, output_tokens: 5 } } },
    ]
      .map((l) => JSON.stringify(l))
      .join("\n") + "\n",
  );
  fs.utimesSync(f, older, older);
}
fs.mkdirSync(process.env.DATA_DIR, { recursive: true });
fs.writeFileSync(path.join(process.env.DATA_DIR, "settings.json"), JSON.stringify({ noResume: [HOME_SESSION] }));
process.env.CLOD_FAKE_PROCESSES = path.join(tmp, "processes.json");
fs.writeFileSync(
  process.env.CLOD_FAKE_PROCESSES,
  JSON.stringify([
    { pid: 26656, ppid: 9000, name: "claude.exe", commandLine: `"C:\\Program Files\\Claude\\claude.exe" --output-format stream-json --resume ${DESKTOP_SESSION}`, since: Date.now() - 5 * 24 * 60 * 60_000 },
    { pid: 27001, ppid: 9000, name: "claude.exe", commandLine: `"C:\\Program Files\\Claude\\claude.exe" --resume ${SEEDLINGS_SESSION}`, since: Date.now() - 60 * 60_000 },
  ]),
);
// Files Claude can send in the tests (files.spec.ts): a picture, a song, a PDF.
for (const name of fs.readdirSync(path.join(here, "fixtures"))) fs.copyFileSync(path.join(here, "fixtures", name), path.join(work, name));
// A folder that brings its own Claude Code setup and has no sessions yet (trust.spec.ts).
const strange = path.join(tmp, "strange-repo");
fs.mkdirSync(path.join(strange, ".claude"), { recursive: true });
fs.writeFileSync(path.join(strange, ".mcp.json"), JSON.stringify({ mcpServers: {} }));
fs.writeFileSync(path.join(strange, ".claude", "settings.json"), JSON.stringify({ hooks: {} }));
console.log(`[e2e] world in ${tmp}, folder ${work}`);

await import(pathToFileURL(path.join(root, "dist", "server", "index.js")).href);
