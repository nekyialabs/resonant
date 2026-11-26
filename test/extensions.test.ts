import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.ts";

const { cleanMcpConfig, setSkillState, toSkills } = await import("../server/extensions.ts");
const { toMcpInfo } = await import("../server/mcp-info.ts");
const { splitCommand, parsePairs, parseMcpJson, folderLabel } = await import("../web/src/settings/useExtensions.ts");

const claude = process.env.CLAUDE_CONFIG_DIR!;

test("cleanMcpConfig keeps the .mcp.json shape and refuses the rest", () => {
  assert.deepEqual(cleanMcpConfig({ command: " npx ", args: ["-y", "pkg"], env: { TOKEN: "x" }, extra: 1 }), { type: "stdio", command: "npx", args: ["-y", "pkg"], env: { TOKEN: "x" } });
  assert.deepEqual(cleanMcpConfig({ url: "https://mcp.example.com/mcp", headers: {} }), { type: "http", url: "https://mcp.example.com/mcp" });
  assert.deepEqual(cleanMcpConfig({ type: "sse", url: "https://x.dev/sse", headers: { Authorization: "Bearer y" } }), { type: "sse", url: "https://x.dev/sse", headers: { Authorization: "Bearer y" } });
  assert.throws(() => cleanMcpConfig({ type: "stdio", command: "" }), /command/);
  assert.throws(() => cleanMcpConfig({ url: "file:///etc/passwd" }), /https/);
  assert.throws(() => cleanMcpConfig({ command: "node", args: "a b" }), /list of strings/);
  assert.throws(() => cleanMcpConfig({ command: "node", env: { A: 1 } }), /map names/);
  assert.throws(() => cleanMcpConfig({ type: "carrier-pigeon" }), /stdio, http/);
  assert.throws(() => cleanMcpConfig([]), /JSON object/);
});

test("toMcpInfo never sends env values, headers or URL secrets", () => {
  const stdio = toMcpInfo({
    name: "db",
    status: "connected",
    scope: "user",
    config: { type: "stdio", command: "node", args: ["my server.js", "--port", "3"], env: { SECRET: "hunter2" } },
    tools: [{ name: "query", description: "Run SQL", annotations: { readOnly: true } }],
    serverInfo: { name: "db", version: "1.2.0" },
  } as never);
  assert.equal(stdio.target, 'node "my server.js" --port 3');
  assert.equal(stdio.transport, "stdio");
  assert.equal(stdio.version, "1.2.0");
  assert.deepEqual(stdio.tools, [{ name: "query", description: "Run SQL", readOnly: true }]);
  assert.ok(!JSON.stringify(stdio).includes("hunter2"));

  const http = toMcpInfo({
    name: "plugin:hearth:notes",
    status: "needs-auth",
    scope: "user",
    config: { type: "http", url: "https://me:pw@api.example.com/mcp?api_key=abc123&team=x", headers: { Authorization: "Bearer zzz" } },
  } as never);
  assert.equal(http.target, "https://api.example.com/mcp?api_key=…&team=…");
  assert.equal(http.plugin, "hearth");
  assert.ok(!/abc123|zzz|pw@/.test(JSON.stringify(http)));

  assert.equal(toMcpInfo({ name: "odd", status: "weird" } as never).status, "failed");
});

test("setSkillState writes skillOverrides and keeps the rest of settings.json", () => {
  const file = path.join(tmp, "skills-settings.json");
  fs.writeFileSync(file, JSON.stringify({ model: "opus", skillOverrides: { old: "off" } }));
  setSkillState("notes", "name-only", file);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { model: "opus", skillOverrides: { old: "off", notes: "name-only" } });
  setSkillState("notes", "on", file);
  setSkillState("old", "on", file);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { model: "opus" });
  // No file yet: it's made.
  const fresh = path.join(tmp, "nested", "settings.json");
  setSkillState("x", "off", fresh);
  assert.deepEqual(JSON.parse(fs.readFileSync(fresh, "utf8")), { skillOverrides: { x: "off" } });
  // Broken JSON: left alone.
  fs.writeFileSync(file, "{ not json");
  assert.throws(() => setSkillState("x", "off", file), /isn't valid JSON/);
  assert.equal(fs.readFileSync(file, "utf8"), "{ not json");
});

test("toSkills sorts skills by where they come from and keeps turned-off ones", () => {
  fs.mkdirSync(path.join(claude, "skills", "quiet"), { recursive: true });
  fs.writeFileSync(path.join(claude, "skills", "quiet", "SKILL.md"), "---\nname: quiet\ndescription: \"Hidden for now\"\n---\nbody");
  fs.mkdirSync(path.join(claude, "commands"), { recursive: true });
  fs.writeFileSync(path.join(claude, "commands", "ship.md"), "---\ndescription: Ship it\n---\n");
  fs.writeFileSync(path.join(claude, "settings.json"), JSON.stringify({ skillOverrides: { quiet: "off", ship: "user-invocable-only" } }));
  const work = path.join(tmp, "skills-work");
  fs.mkdirSync(work, { recursive: true });

  const list = toSkills(
    [
      { name: "ship", description: "Ship it (user)", argumentHint: "" },
      { name: "deploy", description: "Deploy the app (project)", argumentHint: "" },
      { name: "hearth-tools:notes", description: "(hearth-tools) Keep notes", argumentHint: "" },
      { name: "review", description: "Review a PR", argumentHint: "" },
    ],
    work,
  );
  const by = Object.fromEntries(list.map((s) => [s.name, s]));
  assert.equal(by.ship.source, "user");
  assert.equal(by.ship.description, "Ship it");
  assert.equal(by.ship.command, true);
  assert.equal(by.ship.state, "user-invocable-only");
  assert.equal(by.deploy.source, "project");
  assert.equal(by["hearth-tools:notes"].source, "plugin");
  assert.equal(by["hearth-tools:notes"].plugin, "hearth-tools");
  assert.equal(by["hearth-tools:notes"].description, "Keep notes");
  assert.equal(by.review.source, "builtin");
  assert.equal(by.quiet.state, "off");
  assert.equal(by.quiet.source, "user");
  assert.equal(by.quiet.description, "Hidden for now");
});

test("the add-server form reads commands, pairs and pasted JSON", () => {
  assert.deepEqual(splitCommand(`npx -y "@scope/pkg" --dir 'C:\\My Files' ""`), ["npx", "-y", "@scope/pkg", "--dir", "C:\\My Files", ""]);
  assert.deepEqual(splitCommand(`node "say \\"hi\\""`), ["node", 'say "hi"']);
  assert.deepEqual(parsePairs("A=1\n\n B = two=2 ", "="), { A: "1", B: "two=2" });
  assert.deepEqual(parsePairs("Authorization: Bearer x", ":"), { Authorization: "Bearer x" });
  assert.throws(() => parsePairs("nope", "="), /name=value/);

  assert.deepEqual(parseMcpJson('{"mcpServers":{"gh":{"type":"http","url":"https://x"},"junk":1}}', ""), [{ name: "gh", config: { type: "http", url: "https://x" } }]);
  assert.deepEqual(parseMcpJson('{"a":{"command":"node"},"b":{"url":"https://b"}}', "").map((s) => s.name), ["a", "b"]);
  assert.deepEqual(parseMcpJson('{"command":"node"}', "mine"), [{ name: "mine", config: { command: "node" } }]);
  assert.throws(() => parseMcpJson('{"command":"node"}', ""), /name/);
  assert.throws(() => parseMcpJson("{", ""), /valid JSON/);
  assert.throws(() => parseMcpJson('{"a":1}', ""), /No server/);

  assert.equal(folderLabel("/home/m", "/home/m"), "Home");
  assert.equal(folderLabel("C:\\AI\\rose-notes", "C:\\Users\\m"), "rose-notes");
});
