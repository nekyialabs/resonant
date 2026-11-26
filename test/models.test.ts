import "./helpers.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cleanSettings, defaultSettings, toModelOptions } from "../server/models.ts";

test("settings from the page keep only a plausible model name and a known effort", () => {
  assert.deepEqual(cleanSettings({ model: "opus", effort: "high" }), { model: "opus", effort: "high" });
  assert.deepEqual(cleanSettings({ model: "x[1m]", effort: "max" }), { model: "x[1m]", effort: "max" });
  assert.deepEqual(cleanSettings({ model: "rm -rf /", effort: "turbo" }), {});
  assert.deepEqual(cleanSettings({ model: 3 }), {});
  assert.deepEqual(cleanSettings(null), {});
  assert.deepEqual(cleanSettings("opus"), {});
});

test("model options carry their effort levels, and none when effort isn't supported", () => {
  const options = toModelOptions([
    { value: "default", displayName: "Default", description: "A · fast", supportsEffort: true, supportedEffortLevels: ["low", "high"] },
    { value: "small", displayName: "Small", description: "B", supportsEffort: false, supportedEffortLevels: ["low"] },
    { value: "plain", displayName: "Plain", description: "C" },
  ]);
  assert.deepEqual(
    options.map((o) => [o.value, o.efforts]),
    [
      ["default", ["low", "high"]],
      ["small", []],
      ["plain", []],
    ],
  );
});

test("the defaults come from the user's Claude Code settings file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clod-models-"));
  assert.deepEqual(defaultSettings({ CLAUDE_CONFIG_DIR: dir }), {});
  fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ model: "opus", effortLevel: "xhigh", theme: "dark" }));
  assert.deepEqual(defaultSettings({ CLAUDE_CONFIG_DIR: dir }), { model: "opus", effort: "xhigh" });
  fs.writeFileSync(path.join(dir, "settings.json"), "{ not json");
  assert.deepEqual(defaultSettings({ CLAUDE_CONFIG_DIR: dir }), {});
  fs.rmSync(dir, { recursive: true, force: true });
});
