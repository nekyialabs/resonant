// Starts the built Resonant for the page tests, on its own made-up world: a temp Claude config with
// one saved session, a temp data folder, a known password, and the stand-in Claude Code from
// test/fake-claude in place of the real one. Run `npm run build` first.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
// The real path, as Claude Code would record it: on Windows the temp folder can be a short name
// (C:\Users\RUNNER~1\...) and the Agent SDK looks sessions up under the long one.
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "resonant-e2e-")));
const work = path.join(tmp, "garden-app");
fs.mkdirSync(work, { recursive: true });

process.env.CLAUDE_CONFIG_DIR = path.join(tmp, "claude");
process.env.DATA_DIR = path.join(tmp, "data");
process.env.APP_PASSWORD = "e2e-password";
process.env.HOST = "127.0.0.1";
process.env.PORT = process.env.PORT || "3299";
process.env.RESONANT_CLAUDE_PATH = path.join(root, "test", "fake-claude", "claude.mjs");
process.env.RESONANT_TIMEZONE = "UTC";
// A stand-in hear-music, so audio gets "heard" without Python or the sound model.
process.env.HEAR_MUSIC = `${process.execPath} ${path.join(root, "test", "fake-hear-music.mjs")}`;
// Its words come with it; Resonant's own speech to text (which downloads Whisper) stays off.
process.env.RESONANT_SPEECH_MODEL = "off";
// Set here so a .env in a developer's checkout (which only fills unset variables) adds no plugins.
process.env.RESONANT_PLUGIN_DIRS = "";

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

// Never fork a live session (elsewhere.spec.ts): a home session Resonant shows but won't open, in
// its own folder, and a session the Desktop app runs right now, found in a made-up process
// list (Resonant reads it instead of the real one, and "closing" a process drops its row).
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

// Crash and restart safety (safety.spec.ts): the tomato beds were mid-turn when the last Resonant
// stopped, so this one picks that turn up as it starts (RESONANT_CARRY_ON_DELAY_MS=0 below, so it's
// done before any test writes there; a session written after the start stays stopped). It stays
// the latest folder's session, as the other tests expect. In a folder of their own: a turn whose
// folder has gone since (it stays stopped), and a session with a message the page can't draw (a
// plan step that isn't text).
export const STOPPED_SESSION = "99999999-9999-4999-8999-999999999999";
export const BROKEN_SESSION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const orchard = path.join(tmp, "orchard");
fs.mkdirSync(orchard, { recursive: true });
const oldest = new Date(Date.now() - 3 * 60 * 60_000);
const todo = { id: "toolu_plan1", name: "TodoWrite", input: { todos: [{ content: { step: "Dig the holes" }, status: "pending" }] } };
for (const [id, folder, entries] of [
  [STOPPED_SESSION, orchard, [["user", "Label the plum trees"], ["assistant", "Labelling the first row."]]],
  [BROKEN_SESSION, orchard, [["user", "Make a plan for the orchard"], ["tool", todo], ["result", "toolu_plan1"], ["assistant", "Planned."]]],
]) {
  const b = { cwd: folder, sessionId: id, version: "2.1.0", isSidechain: false, timestamp: oldest.toISOString() };
  let parent = null;
  const rows = entries.map(([kind, v], i) => {
    const uuid = `${id.slice(0, 8)}-${i}`;
    const message =
      kind === "user" ? { role: "user", content: v }
      : kind === "result" ? { role: "user", content: [{ type: "tool_result", tool_use_id: v, content: "Todos updated" }] }
      : { id: `msg_${uuid}`, type: "message", role: "assistant", model: "claude-fake-1", content: kind === "tool" ? [{ type: "tool_use", ...v }] : [{ type: "text", text: v }], usage: { input_tokens: 10, output_tokens: 5 } };
    const row = { ...b, type: message.role, uuid, parentUuid: parent, message };
    parent = uuid;
    return row;
  });
  const projectDir = path.join(process.env.CLAUDE_CONFIG_DIR, "projects", folder.replace(/[^a-zA-Z0-9]/g, "-"));
  fs.mkdirSync(projectDir, { recursive: true });
  const f = path.join(projectDir, `${id}.jsonl`);
  fs.writeFileSync(f, rows.map((l) => JSON.stringify(l)).join("\n") + "\n");
  fs.utimesSync(f, oldest, oldest);
}
fs.writeFileSync(
  path.join(process.env.DATA_DIR, "running-turns.json"),
  JSON.stringify({
    aliveAt: Date.now(),
    turns: [
      { sessionId: SESSION, cwd: work, settings: {}, modeAfter: null, since: Date.now() - 60_000, queue: [{ text: "Then water them", files: 0 }] },
      { sessionId: STOPPED_SESSION, cwd: path.join(tmp, "old-orchard"), settings: {}, modeAfter: null, since: Date.now() - 60_000, queue: [] },
    ],
  }),
);
process.env.RESONANT_CARRY_ON_DELAY_MS = "0";
process.env.RESONANT_FAKE_PROCESSES = path.join(tmp, "processes.json");
fs.writeFileSync(
  process.env.RESONANT_FAKE_PROCESSES,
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
// Git from the page (git.spec.ts): a seed shop repository on a feature branch, pushed to a bare
// "origin" that looks like GitHub, with work not committed yet, a session that made it, and a
// stand-in gh that opens pull requests (test/fake-gh.mjs).
export const SHOP_SESSION = "88888888-8888-4888-8888-888888888888";
const shop = path.join(tmp, "seed-shop");
const shopOrigin = path.join(tmp, "seed-shop-origin.git");
const githubUrl = "https://github.com/seed-gardener/seed-shop.git";
const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "pipe", env: { ...process.env, GIT_AUTHOR_DATE: "2026-11-27T09:00:00Z", GIT_COMMITTER_DATE: "2026-11-27T09:00:00Z" } });
const put = (rel, text) => {
  fs.mkdirSync(path.dirname(path.join(shop, rel)), { recursive: true });
  fs.writeFileSync(path.join(shop, rel), text);
};
git(tmp, "init", "--quiet", "--bare", "--initial-branch=main", shopOrigin);
git(tmp, "init", "--quiet", "--initial-branch=main", shop);
for (const [k, v] of [["user.name", "Seed Gardener"], ["user.email", "seeds@example.com"], ["commit.gpgsign", "false"], [`url.${shopOrigin}.insteadOf`, githubUrl]]) git(shop, "config", k, v);
git(shop, "remote", "add", "origin", githubUrl);
const basketBefore = "export const basket = [];\n";
const checkoutBefore = 'export function checkout() {\n  return "Pay";\n}\n';
put("README.md", "# Seed shop\n\nHeirloom seeds, sold by the packet.\n");
put("src/basket.ts", basketBefore);
git(shop, "add", "-A");
git(shop, "commit", "--quiet", "-m", "Start the seed shop");
git(shop, "push", "--quiet", "-u", "origin", "main");
git(shop, "remote", "set-head", "origin", "main");
git(shop, "switch", "--quiet", "-c", "checkout-page");
put("src/checkout.ts", checkoutBefore);
git(shop, "add", "-A");
git(shop, "commit", "--quiet", "-m", "Start the checkout page");
git(shop, "push", "--quiet", "-u", "origin", "checkout-page");
// What the session changed since, not committed yet.
const basketNow = "export const basket: string[] = [];\n\nexport function total(prices: number[]) {\n  return prices.reduce((a, b) => a + b, 0);\n}\n";
const checkoutNow = 'import { basket } from "./basket";\n\nexport function checkout() {\n  if (!basket.length) return "Your basket is empty";\n  return "Pay";\n}\n';
put("src/basket.ts", basketNow);
put("src/checkout.ts", checkoutNow);
put("notes/stock.md", "# Stock next\n\n- Tomato 'Gardener's Delight'\n- Sweet pea mix\n");
{
  const d = path.join(process.env.CLAUDE_CONFIG_DIR, "projects", shop.replace(/[^a-zA-Z0-9]/g, "-"));
  fs.mkdirSync(d, { recursive: true });
  const when = new Date(Date.now() - 3 * 60 * 60_000);
  let n = 0;
  const t = () => new Date(when.getTime() + ++n * 1000).toISOString();
  const b = { cwd: shop, sessionId: SHOP_SESSION, version: "2.1.0", gitBranch: "checkout-page", isSidechain: false };
  const said = (uuid, text) => ({ ...b, type: "user", uuid, timestamp: t(), message: { role: "user", content: text } });
  const reply = (uuid, content) => ({ ...b, type: "assistant", uuid, timestamp: t(), message: { id: `msg_${uuid}`, type: "message", role: "assistant", model: "claude-fake-1", content, usage: { input_tokens: 10, output_tokens: 5 } } });
  const done = (uuid, id, original) => ({ ...b, type: "user", uuid, timestamp: t(), message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "The file has been updated." }] }, toolUseResult: { originalFile: original } });
  const lines = [
    said("shop-u1", "Make the basket typed and add a total"),
    reply("shop-a1", [{ type: "tool_use", id: "toolu_shop1", name: "Write", input: { file_path: path.join(shop, "src", "basket.ts"), content: basketNow } }]),
    done("shop-r1", "toolu_shop1", basketBefore),
    reply("shop-a2", [{ type: "text", text: "The basket holds seed names now, and total() adds up the prices." }]),
    said("shop-u2", "Checkout should say when the basket is empty"),
    reply("shop-a3", [{ type: "tool_use", id: "toolu_shop2", name: "Write", input: { file_path: path.join(shop, "src", "checkout.ts"), content: checkoutNow } }]),
    done("shop-r2", "toolu_shop2", checkoutBefore),
    reply("shop-a4", [{ type: "text", text: "Checkout now says \"Your basket is empty\" before asking to pay." }]),
  ];
  lines.forEach((l, i) => (l.parentUuid = i ? lines[i - 1].uuid : null));
  const f = path.join(d, `${SHOP_SESSION}.jsonl`);
  fs.writeFileSync(f, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  fs.utimesSync(f, when, when);
}
process.env.RESONANT_GH_PATH = path.join(root, "test", "fake-gh.mjs");
process.env.FAKE_GH_STATE = path.join(tmp, "gh-state.json");
fs.writeFileSync(path.join(tmp, "shop-folder.txt"), shop);
console.log(`[e2e] world in ${tmp}, folder ${work}`);

await import(pathToFileURL(path.join(root, "dist", "server", "index.js")).href);
