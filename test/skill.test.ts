import "./helpers.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const { ROOT } = await import("../server/config.ts");
const { OWN_PLUGIN, extraPlugins } = await import("../server/mods.ts");
const { guidedTools } = await import("../server/agent-guide.ts");

// /resonant:guide only points at the docs, so these keep what it points at real: every page is
// there, every page in docs/ is on its list, and every tool it names exists.

const file = path.join(OWN_PLUGIN, "skills", "guide", "SKILL.md");
const skill = fs.readFileSync(file, "utf8");
const links = [...skill.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)].map((m) => path.resolve(path.dirname(file), m[1]!));

test("every page the skill points at is in Resonant's folder", () => {
  assert.ok(links.length > 0);
  for (const l of links) assert.ok(fs.existsSync(l), path.relative(ROOT, l));
});

/** Pages kept out of the lists on purpose: the iPhone app isn't part of Resonant's releases yet. */
const UNLISTED = ["README.md", "iphone-app.md"];

test("every page in docs/ is on the skill's list, so a new one can't be missed", () => {
  const docs = path.join(ROOT, "docs");
  for (const name of fs.readdirSync(docs).filter((f) => f.endsWith(".md") && !UNLISTED.includes(f))) {
    assert.ok(links.includes(path.join(docs, name)), `docs/${name} isn't in plugin/skills/guide/SKILL.md`);
  }
});

test("the skill names only tools Resonant has", () => {
  const known = guidedTools();
  for (const [name] of skill.matchAll(/mcp__\w+/g)) assert.ok(known.includes(name), name);
});

test("the skill has the name and description Claude Code lists it by", () => {
  const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(skill)?.[1] ?? "";
  assert.match(head, /^name: guide$/m);
  const description = /^description: (.+)$/m.exec(head)?.[1] ?? "";
  assert.ok(description.length > 50 && description.length <= 1024, `${description.length} characters`);
  // Claude Code reads the line as YAML, where ": " would start a new value.
  assert.doesNotMatch(description, /: /);
});

test("sessions load Resonant's own plugin first", () => {
  assert.deepEqual(extraPlugins()[0], { type: "local", path: OWN_PLUGIN });
  const plugin = JSON.parse(fs.readFileSync(path.join(OWN_PLUGIN, ".claude-plugin", "plugin.json"), "utf8")) as { name: string };
  assert.equal(plugin.name, "resonant");
});
