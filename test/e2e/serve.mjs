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
// Files Claude can send in the tests (files.spec.ts): a picture, a song, a PDF.
for (const name of fs.readdirSync(path.join(here, "fixtures"))) fs.copyFileSync(path.join(here, "fixtures", name), path.join(work, name));
console.log(`[e2e] world in ${tmp}, folder ${work}`);

await import(pathToFileURL(path.join(root, "dist", "server", "index.js")).href);
