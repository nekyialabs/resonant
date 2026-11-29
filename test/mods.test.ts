import "./helpers.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { noteTerminalCommands, readModStatus, statusList, toCommandInfo } from "../server/mods.ts";

test("mod status lines are read from system/ui_status, and empty text clears", () => {
  assert.deepEqual(readModStatus({ type: "system", subtype: "ui_status", plugin: "probe", text: "ready" }), { plugin: "probe", text: "ready" });
  assert.deepEqual(readModStatus({ type: "system", subtype: "ui_status", plugin: "probe", text: null }), { plugin: "probe", text: null });
  assert.deepEqual(readModStatus({ type: "system", subtype: "ui_status", plugin: "probe", text: "  " }), { plugin: "probe", text: null });
  assert.equal(readModStatus({ type: "system", subtype: "ui_toast", plugin: "probe", text: "hi" }), null);
  assert.equal(readModStatus({ type: "assistant" }), null);
  assert.deepEqual(statusList(new Map([["a", "one"]])), [{ plugin: "a", text: "one" }]);
});

test("command lists keep the plugin name and drop terminal-only commands", () => {
  noteTerminalCommands(["only-in-a-terminal"]);
  const list = toCommandInfo([
    { name: "probe", description: "Probe", argumentHint: "", plugin: "probe" } as never,
    { name: "compact", description: "Compact", argumentHint: "[focus]", builtin: true },
    { name: "only-in-a-terminal", description: "", argumentHint: "", builtin: true },
    { name: "exit", description: "", argumentHint: "", builtin: true },
  ]);
  assert.deepEqual(list, [
    { name: "probe", description: "Probe", argumentHint: "", plugin: "probe" },
    { name: "compact", description: "Compact", argumentHint: "[focus]", builtin: true },
  ]);
});
