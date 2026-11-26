import "./helpers.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { ModSurface, isRedraw, readAct, readAddress, readClientEvent, readClientModule, readRoster, readTheme } from "../server/surface.ts";
import { Transcript, blockedBy } from "../web/src/transcript.ts";
import type { ModPanes, ModTheme } from "../server/protocol.ts";
import { broughtForward } from "../web/src/components/modRoster.ts";

// The wording below is what Claude Code 2.1.332 sent in live probes.

test("a settings hook's refusal is read from the tool result", () => {
  assert.deepEqual(blockedBy("PreToolUse:Bash hook error: [command hook 1]: Bash is off limits here.\n"), {
    plugin: null,
    reason: "Bash is off limits here.",
  });
  assert.deepEqual(blockedBy("PreToolUse:Write hook error: Writes are frozen until Friday."), { plugin: null, reason: "Writes are frozen until Friday." });
  // A command name in brackets that itself holds brackets.
  assert.deepEqual(blockedBy("PreToolUse:Bash hook error: [bash -c [ -f x ]]: nope"), { plugin: null, reason: "nope" });
  assert.equal(blockedBy("Exit code 1\nnpm ERR! missing script"), null);
});

test("a mod's refusal names the mod once its name is known", () => {
  const text = "<tool_use_error>garden: reading is paused.</tool_use_error>";
  assert.equal(blockedBy(text), null);
  assert.deepEqual(blockedBy(text, new Set(["garden"])), { plugin: "garden", reason: "reading is paused." });
  // An ordinary tool error in the same wrapper stays a plain failure.
  assert.equal(blockedBy("<tool_use_error>File does not exist.</tool_use_error>", new Set(["garden"])), null);
});

test("the transcript marks refused calls, and relabels saved ones when the session names its mods", () => {
  const t = new Transcript();
  t.add(
    {
      type: "assistant",
      uuid: "a1",
      message: {
        content: [
          { type: "tool_use", id: "t1", name: "Read", input: { file_path: "/x" } },
          { type: "tool_use", id: "t2", name: "Bash", input: { command: "rm -rf /" } },
        ],
      },
    },
    false,
  );
  t.add(
    {
      type: "user",
      uuid: "u1",
      message: {
        content: [
          { type: "tool_result", tool_use_id: "t1", is_error: true, content: "<tool_use_error>garden: not now.</tool_use_error>" },
          { type: "tool_result", tool_use_id: "t2", is_error: true, content: "PreToolUse:Bash hook error: [command hook 1]: no rm -rf" },
        ],
      },
    },
    false,
  );
  const [read, bash] = t.items.filter((i) => i.kind === "tool");
  assert.equal(read.kind === "tool" && read.result?.blocked, undefined);
  assert.deepEqual(bash.kind === "tool" && bash.result?.blocked, { plugin: null, reason: "no rm -rf" });
  // The live session's init names its plugins: the saved refusal is now the mod's.
  assert.equal(t.add({ type: "system", subtype: "init", uuid: "s1", plugins: [{ name: "garden", path: "/p" }] }, true), true);
  assert.deepEqual(read.kind === "tool" && read.result?.blocked, { plugin: "garden", reason: "not now." });
});

test("a failing hook outside tool calls shows as a warning line", () => {
  const t = new Transcript();
  t.add(
    {
      type: "system",
      subtype: "hook_response",
      uuid: "h1",
      hook_name: "Stop",
      hook_event: "Stop",
      outcome: "error",
      exit_code: 2,
      stderr: "Tests are failing.\n",
      stdout: "",
    },
    true,
  );
  t.add(
    {
      type: "system",
      subtype: "hook_response",
      uuid: "h2",
      hook_name: "PreToolUse:Bash",
      hook_event: "PreToolUse",
      outcome: "error",
      exit_code: 2,
      stderr: "x",
      stdout: "",
    },
    true,
  );
  t.add(
    { type: "system", subtype: "hook_response", uuid: "h3", hook_name: "Stop", hook_event: "Stop", outcome: "success", exit_code: 0, stderr: "", stdout: "" },
    true,
  );
  assert.deepEqual(
    t.items.map((i) => i.kind === "notice" && [i.text, i.warning]),
    [["Stop hook: Tests are failing.", true]],
  );
});

test("pane rosters and pane actions are checked field by field", () => {
  assert.deepEqual(
    readRoster({ panes: [{ id: "counter", title: "Counter", plugin: "probe" }, { title: "no id" }, { id: "x", title: "", plugin: 3 }], shown_id: "counter" }),
    {
      panes: [
        { id: "counter", title: "Counter", plugin: "probe" },
        { id: "x", title: "x", plugin: "" },
      ],
      shownId: "counter",
      focusId: null,
    },
  );
  assert.equal(readRoster({ panes: [], shown_id: "gone" })?.shownId, null);
  assert.equal(readRoster({}), null);

  assert.deepEqual(readAct({ act: "press", plugin: "probe", handle: 7, key: "inc" }), { act: "press", plugin: "probe", handle: 7, key: "inc" });
  assert.deepEqual(readAct({ act: "input", plugin: "p", handle: 1, kind: "weird", value: "hi" }), {
    act: "input",
    plugin: "p",
    handle: 1,
    key: undefined,
    kind: "submit",
    value: "hi",
  });
  assert.throws(() => readAct({ act: "press", plugin: "p", handle: 1.5 }));
  assert.throws(() => readAct({ act: "drop", plugin: "p", handle: 1 }));
  assert.equal(isRedraw({ type: "system", subtype: "ui_invalidate", event: "ui.render" }), true);
  assert.equal(isRedraw({ type: "system", subtype: "ui_invalidate", event: "ui.offer" }), false);
});

function fakeQuery(answer: (req: Record<string, unknown>) => unknown) {
  const calls: Record<string, unknown>[] = [];
  const q = { request: async (req: Record<string, unknown>) => (calls.push(req), answer(req)) };
  return { q: q as never, calls };
}

test("the surface attaches once, then draws panes", async () => {
  const { q, calls } = fakeQuery((req) => ({
    subtype: "success",
    response: req.subtype === "ui_render" ? { tree: { type: "Text", children: ["hi"] } } : req.subtype === "ui_press" ? { handled: true } : {},
  }));
  const surface = new ModSurface(q, true, () => {});
  assert.deepEqual(await surface.render("counter", 50, 30), { type: "Text", children: ["hi"] });
  assert.deepEqual(await surface.render("counter", 9999, 1), { type: "Text", children: ["hi"] });
  assert.equal(await surface.act({ act: "press", plugin: "probe", handle: 3, key: "inc" }), true);
  assert.deepEqual(
    calls.map((c) => c.subtype),
    ["ui_attach", "ui_render", "ui_render", "ui_press"],
  );
  assert.deepEqual(calls[2].viewport, { columns: 400, rows: 4 });
  assert.equal(calls[1].surface, "desktop");
});

test("when attaching fails, the session's panes say why and nothing else is tried", async () => {
  const changes: ModPanes[] = [];
  const { q, calls } = fakeQuery(() => {
    throw new Error("Unknown control request subtype: ui_attach");
  });
  const surface = new ModSurface(q, true, (p) => changes.push(p));
  await assert.rejects(surface.render("counter", 50, 30));
  assert.match(surface.state.unavailable ?? "", /didn't accept Clod/);
  assert.equal(changes.length, 1);
  await assert.rejects(surface.render("counter", 50, 30));
  assert.equal(calls.length, 1);
});

test("with no request() on the SDK, or the flag off, panes are unavailable", async () => {
  const none = new ModSurface({} as never, true, () => {});
  await assert.rejects(none.render("x", 50, 30));
  assert.match(none.state.unavailable ?? "", /surface protocol/);

  const { q, calls } = fakeQuery(() => ({}));
  const off = new ModSurface(q, false, () => {});
  assert.match(off.state.unavailable ?? "", /turned off/);
  await assert.rejects(off.render("x", 50, 30));
  assert.equal(calls.length, 0);
  // A ui_panes push is taken, but no tabs appear.
  assert.equal(off.notePanes({ type: "system", subtype: "ui_panes", panes: [{ id: "a", title: "A", plugin: "p" }], shown_id: "a" }), true);
  assert.deepEqual(off.state.panes, []);
});

test("a redraw names what changed, and a theme change re-reads the theme", async () => {
  const themes: (ModTheme | null)[] = [];
  const colors = { label: "Lantern", inputs: { light: { "gray-0": "#ffffff", "role-accent-600": "#1f6664" }, dark: { "gray-900": "#0f1716", bad: "url(x)" } } };
  const { q, calls } = fakeQuery((req) => ({
    subtype: "success",
    response: req.component === "Theme" ? { tree: { type: "engine", ref: 0 }, props: { plugin: "lantern", colors } } : {},
  }));
  const surface = new ModSurface(
    q,
    true,
    () => {},
    (t) => themes.push(t),
  );
  const changed = surface.noteRedraw({
    type: "system",
    subtype: "ui_invalidate",
    event: "ui.render",
    instances: [
      { surface: "desktop", component: "Theme", instance_id: "theme" },
      { surface: "mobile", component: "Pane", instance_id: "x" },
      { surface: "desktop", component: "ToolUse", instance_id: "toolu_1" },
    ],
  });
  assert.deepEqual(changed, [{ component: "ToolUse", instanceId: "toolu_1" }]);
  assert.equal(surface.noteRedraw({ type: "system", subtype: "ui_panes" }), null);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(themes, [
    { plugin: "lantern", label: "Lantern", light: { "gray-0": "#ffffff", "role-accent-600": "#1f6664" }, dark: { "gray-900": "#0f1716" } },
  ]);
  assert.ok(calls.some((c) => c.subtype === "ui_render" && c.component === "Theme" && c.instance_id === "theme"));
  assert.equal(readTheme({ colors: { inputs: { light: {}, dark: { x: "red" } } } }), null);
});

test("a kind of site no mod draws is asked once, then not until something changes", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const { q, calls } = fakeQuery(async (req) => {
    if (req.subtype === "ui_render") await gate;
    return { subtype: "success", response: req.subtype === "ui_render" ? { tree: { type: "engine", ref: 1 }, hooked: false } : {} };
  });
  const surface = new ModSurface(q, true, () => {});
  const rows = ["a", "b", "c"].map((id) => surface.draw("ToolUse", id, { tool_use_id: id }, 80, 12));
  await new Promise((r) => setTimeout(r, 10));
  release();
  const drawn = await Promise.all(rows);
  assert.deepEqual(
    drawn.map((d) => d.hooked),
    [false, false, false],
  );
  assert.equal(calls.filter((c) => c.subtype === "ui_render").length, 1);
  await surface.draw("ToolUse", "d", {}, 80, 12);
  assert.equal(calls.filter((c) => c.subtype === "ui_render").length, 1);
  surface.noteRedraw({ type: "system", subtype: "ui_invalidate", event: "ui.render" });
  await surface.draw("ToolUse", "d", {}, 80, 12);
  assert.equal(calls.filter((c) => c.subtype === "ui_render").length, 2);
  await assert.rejects(surface.draw("Theme" as never, "theme", {}, 80, 12));
});

test("widget addresses, events and code are checked", () => {
  const address = { plugin: "lantern", component: "Pane", instance_id: "lantern", client: "clock", module: "hooks/clock.tsx" };
  assert.deepEqual(readAddress({ ...address, extra: 1 }), address);
  assert.throws(() => readAddress({ ...address, client: "" }));
  assert.deepEqual(readClientEvent({ type: "input", kind: "odd", value: "hi" }), { type: "input", kind: "submit", value: "hi" });
  assert.throws(() => readClientEvent({ type: "hover" }));
  const mod = readClientModule({
    plugin: "lantern",
    hash: "h",
    runtime: "claude:surface-runtime",
    limits: { nodes: 20000, bad: "x" },
    modules: [{ module: "hooks/clock.tsx", entry: "surface:///hooks/clock.tsx", component: "default" }, { module: 3 }],
    files: [{ key: "claude:surface-runtime", source: "export const h = 1" }, { key: "x" }],
  });
  assert.equal(mod?.modules.length, 1);
  assert.equal(mod?.files.length, 1);
  assert.deepEqual(mod?.limits, { nodes: 20000 });
  assert.equal(readClientModule({ plugin: "x" }), null);
});

test("a pane a mod opens or brings forward is the one the side panel opens on", () => {
  const pane = (id: string) => ({ id, title: id, plugin: "p" });
  const before: ModPanes = { panes: [pane("a")], shownId: "a", focusId: null, unavailable: null };
  assert.equal(broughtForward(before, { ...before, panes: [pane("a"), pane("b")], shownId: "b" }), "b");
  assert.equal(broughtForward(before, { ...before, focusId: "a" }), "a");
  assert.equal(broughtForward(before, { ...before, panes: [pane("a"), pane("b")] }), null);
  assert.equal(broughtForward(before, { ...before, panes: [], shownId: null }), null);
});
