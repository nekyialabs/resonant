import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp, user, writeSession, SESSION_A } from "./helpers.ts";

const trust = await import("../server/folder-trust.ts");
const { config } = await import("../server/config.ts");

const root = path.join(tmp, "trust");
const used = path.join(root, "used");
const fresh = path.join(root, "fresh");
const plain = path.join(root, "plain");
for (const d of [used, fresh, plain, path.join(fresh, ".claude"), path.join(fresh, "web")]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(used, ".mcp.json"), "{}");
fs.writeFileSync(path.join(fresh, ".mcp.json"), "{}");
fs.writeFileSync(path.join(fresh, ".claude", "settings.json"), '{"hooks":{}}');
// A folder with a session already: trusted from the first run on.
writeSession("trust-used", SESSION_A, [user("hi", { cwd: used })]);

test("a folder's own setup files are found, its own and the ones above it", () => {
  assert.deepEqual(trust.projectSetup(plain), []);
  assert.deepEqual(trust.projectSetup(fresh).map((f) => path.relative(fresh, f)), [".mcp.json", path.join(".claude", "settings.json")]);
  // Inside the folder, the parent's files still load.
  assert.equal(trust.projectSetup(path.join(fresh, "web")).length, 2);
});

test("the home folder's .claude is the person's own setup, not a folder's", () => {
  const home = path.join(root, "home");
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(home, ".claude", "settings.json"), "{}");
  fs.mkdirSync(path.join(home, "project"), { recursive: true });
  assert.deepEqual(trust.projectSetup(path.join(home, "project"), home), []);
});

test("a new folder with hooks or servers waits for a yes; folders already used and plain folders don't", async () => {
  trust.forgetTrust();
  fs.rmSync(path.join(config.dataDir, "trusted-folders.json"), { force: true });
  assert.equal(await trust.needsTrust(plain), null);
  assert.equal(await trust.needsTrust(used), null, "a folder with sessions before this is trusted on the first run");
  assert.equal((await trust.needsTrust(fresh))?.length, 2);
  assert.equal((await trust.needsTrust(path.join(fresh, "web")))?.length, 2);
  assert.deepEqual(await trust.settingSourcesFor(fresh), ["user"]);

  let told = 0;
  trust.onTrustChange(() => told++);
  await trust.trustFolder(fresh);
  assert.equal(told, 1);
  assert.equal(await trust.needsTrust(fresh), null);
  assert.equal(await trust.needsTrust(path.join(fresh, "web")), null, "the folders inside a trusted one are trusted too");
  assert.deepEqual(await trust.settingSourcesFor(fresh), ["user", "project", "local"]);
  // Kept in Resonant's data folder, read again after a restart.
  trust.forgetTrust();
  assert.equal(await trust.needsTrust(fresh), null);
  const saved = JSON.parse(fs.readFileSync(path.join(config.dataDir, "trusted-folders.json"), "utf8"));
  assert.ok(saved.folders.includes(trust.folderKey(fresh)));
});

test("a folder the Claude Code terminal trusted is trusted here too, without writing anything there", async () => {
  const other = path.join(root, "terminal");
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, ".mcp.json"), "{}");
  assert.ok(await trust.needsTrust(other));
  const file = path.join(process.env.CLAUDE_CONFIG_DIR!, ".claude.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body = JSON.stringify({ projects: { [other]: { hasTrustDialogAccepted: true } } });
  fs.writeFileSync(file, body);
  assert.equal(await trust.needsTrust(other), null);
  assert.equal(fs.readFileSync(file, "utf8"), body);
});

test("Windows spellings of one folder match", () => {
  assert.equal(trust.folderKey("C:\\AI\\Resonant\\", "win32"), trust.folderKey("c:/ai/resonant", "win32"));
});
