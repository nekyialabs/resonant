import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.ts";

// Settings › Claude Code › Update installs a newer Agent SDK under data/claude-code instead of
// changing the repository's package files. These check how Resonant picks which one to load.
const cc = await import("../server/claude-code.ts");

function fakeSdk(dir: string, version: string): string {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: cc.SDK, version, claudeCodeVersion: `2.1.${version.split(".")[2]}` }));
  return dir;
}
const repo = fakeSdk(path.join(tmp, "repo-sdk"), "0.3.332");
const none = { active: null, starts: 0, healthy: false, note: null };

test("with no update, the repository's SDK runs", () => {
  const c = cc.chooseSdk(repo, none);
  assert.equal(c.source, "repo");
  assert.equal(c.dir, repo);
});

test("an installed update runs, and its first start is counted", () => {
  fakeSdk(cc.updatePackageDir("0.3.340"), "0.3.340");
  const c = cc.chooseSdk(repo, { ...none, active: "0.3.340" });
  assert.equal(c.source, "update");
  assert.equal(c.dir, cc.updatePackageDir("0.3.340"));
  assert.equal(c.state.starts, 1);
});

test("an update that kept Resonant up stays in use across restarts", () => {
  const c = cc.chooseSdk(repo, { ...none, active: "0.3.340", starts: 3, healthy: true });
  assert.equal(c.source, "update");
  assert.equal(c.state.starts, 3);
});

test("an update whose first start didn't last goes back to the repository's, with a note", () => {
  const c = cc.chooseSdk(repo, { ...none, active: "0.3.340", starts: 1, healthy: false });
  assert.equal(c.source, "repo");
  assert.equal(c.state.active, null);
  assert.match(c.state.note ?? "", /went back to the repository's version \(0\.3\.332\)/);
});

test("once the repository names an SDK as new, the update steps aside", () => {
  const newer = fakeSdk(path.join(tmp, "repo-sdk-newer"), "0.3.340");
  const c = cc.chooseSdk(newer, { ...none, active: "0.3.340", starts: 2, healthy: true });
  assert.equal(c.source, "repo");
  assert.deepEqual(c.state, none);
});

test("a missing update folder falls back with a note", () => {
  const c = cc.chooseSdk(repo, { ...none, active: "0.3.999", healthy: true });
  assert.equal(c.source, "repo");
  assert.match(c.state.note ?? "", /missing/);
});

test("the state file round-trips and tolerates a missing file", () => {
  fs.rmSync(path.join(cc.UPDATES_DIR, "state.json"), { force: true });
  assert.deepEqual(cc.readState(), none);
  cc.writeState({ active: "0.3.340", starts: 1, healthy: true, note: "hi" });
  assert.deepEqual(cc.readState(), { active: "0.3.340", starts: 1, healthy: true, note: "hi" });
});

test("versions compare by number, not as text", () => {
  assert.ok(cc.compareVersions("0.3.340", "0.3.332") > 0);
  assert.ok(cc.compareVersions("0.10.0", "0.9.9") > 0);
  assert.equal(cc.compareVersions("1.2.3", "1.2.3"), 0);
});

test("the mod panes check finds what a Claude Code program still understands", async () => {
  const file = path.join(tmp, "fake-claude-binary");
  // Spread across pieces bigger than one read, so a word split between two pieces is still found.
  const filler = Buffer.alloc(4 * 1024 * 1024 - 5, 0x41);
  fs.writeFileSync(file, Buffer.concat([Buffer.from('{"ui_attach":1}'), filler, Buffer.from('"ui_render" and "ui_pres'), Buffer.from('s"')]));
  assert.deepEqual(await cc.missingStrings(file, ["ui_attach", "ui_render", "ui_press", "ui_placed"]), ["ui_placed"]);
});

test("the Claude Code program is found in the SDK's platform package", () => {
  const scope = path.join(tmp, "nm", "@anthropic-ai");
  const sdk = path.join(scope, "claude-agent-sdk");
  fs.mkdirSync(sdk, { recursive: true });
  assert.equal(cc.findClaudeBinary(sdk), null);
  const exe = process.platform === "win32" ? "claude.exe" : "claude";
  const own = path.join(scope, `claude-agent-sdk-${process.platform}-${process.arch}`);
  fs.mkdirSync(own, { recursive: true });
  fs.writeFileSync(path.join(own, exe), "");
  assert.equal(cc.findClaudeBinary(sdk), path.join(own, exe));
});

test("the repository's own SDK passes the mod panes check", async (t) => {
  const binary = cc.findClaudeBinary(cc.repoPackageDir());
  if (!binary) return t.skip("no Claude Code program installed for this platform");
  assert.deepEqual(await cc.missingStrings(binary, cc.SURFACE_REQUESTS), []);
});
