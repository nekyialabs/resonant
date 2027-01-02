import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { tmp } from "./helpers.ts";

const express = (await import("express")).default;
const auth = await import("../server/auth.ts");
const settings = await import("../server/clod-settings.ts");
const { GUIDES, KEEP_SHELF_TOOLS, guidedTools, orientation, serverInstructions } = await import("../server/agent-guide.ts");
const { RESONANT_TOOLS } = await import("../server/clod-tools.ts");
const { orientationNow, registerAgentSpace, spaceReport } = await import("../server/agent-space.ts");
const { artifactServer } = await import("../server/artifacts.ts");
const { homeServer, setHomeBackend } = await import("../server/home-tools.ts");
const { routineServer, setRoutineBackend } = await import("../server/routine-tools.ts");
const { HomeStore } = await import("../server/home.ts");
const { keepServer, setKeepBackend } = await import("../server/keep-tools.ts");
const { KeepStore } = await import("../server/keep.ts");
const { extraPlugins, OWN_PLUGIN } = await import("../server/mods.ts");
const { Orchestrator } = await import("../server/orchestrator.ts");
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");

const THIS = "77777777-7777-4777-8777-777777777777";
const folder = fs.mkdtempSync(path.join(tmp, "guide-"));
setHomeBackend(new HomeStore(fs.mkdtempSync(path.join(tmp, "guide-home-"))));
setKeepBackend(new KeepStore(fs.mkdtempSync(path.join(tmp, "guide-keep-"))));
setRoutineBackend(
  new Orchestrator({ startNew: async () => "x", sendTo: async () => null, changed: () => {} }, { file: path.join(tmp, "guide-routines.json"), timeZone: "UTC" }),
);

/** Talk to one of Resonant's servers through a real MCP client, as Claude Code would. */
async function connect(server: { instance: unknown }) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await (server.instance as { connect: (t: unknown) => Promise<void> }).connect(serverSide);
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(clientSide);
  after(() => client.close());
  return client;
}

const servers = {
  resonant: await connect(artifactServer({ cwd: folder, sessionId: () => THIS, space: async () => "the space report" })),
  home: await connect(homeServer({ sessionId: () => THIS, cwd: folder })),
  routines: await connect(routineServer({ sessionId: () => THIS, cwd: folder })),
  keep: await connect(keepServer({ sessionId: () => THIS })),
};

test("every tool Resonant allows has a guide line, and every guide line is a tool Resonant allows", () => {
  assert.deepEqual([...guidedTools()].sort(), [...RESONANT_TOOLS].sort());
});

test("every tool each server really has is in the guide", async () => {
  for (const [name, client] of Object.entries(servers)) {
    const listed = (await client.listTools()).tools.map((t) => t.name).sort();
    assert.deepEqual(listed, Object.keys(GUIDES[name as keyof typeof GUIDES].tools).sort(), `${name} server`);
  }
});

test("each server hands Claude Code its guide as instructions", () => {
  for (const [name, client] of Object.entries(servers)) {
    const text = client.getInstructions() ?? "";
    assert.equal(text, serverInstructions(name as keyof typeof GUIDES));
    for (const tool of Object.keys(GUIDES[name as keyof typeof GUIDES].tools)) assert.match(text, new RegExp(`^- ${tool}: `, "m"), `${name} ${tool}`);
  }
});

const BASE = { machine: "home-server", agentName: "Wren", otherMachines: [] as string[], dataDir: "/srv/resonant/data" };
const ALL_SHELVES = ["ledger", "shelf", "stickers"];
const flat = (text: string) => text.replace(/\s+/g, " ");

test("the room names the machine, the agent, the other machines, and how they reach you", () => {
  const text = orientation({ ...BASE, otherMachines: ["studio-pc", "attic-pi"] });
  assert.match(text, /^# Your space in Resonant/);
  assert.match(flat(text), /This machine is "home-server", and the page calls you Wren\./);
  assert.match(flat(text), /Resonant also reaches "studio-pc" and "attic-pi"\./);
  assert.match(text, /\/srv\/resonant\/data/);
  for (const tag of ["<resonant-note>", "<resonant-reply>", "<resonant-gif>", "What Resonant heard", "[Resonant · "]) assert.ok(text.includes(tag), tag);
  // Nothing that changes during a session, so the prompt cache holds.
  assert.doesNotMatch(text, /\b\d{1,2}:\d{2}\b/);
  // It reads as one page: no line runs past it.
  assert.ok(text.split("\n").every((l) => l.length <= 80), text.split("\n").find((l) => l.length > 80));
  // With the default name, the agent isn't renamed.
  assert.doesNotMatch(orientation({ ...BASE, agentName: "Claude" }), /calls you|also reaches/);
});

/** The tools the room names, in a line of their own: "  react   your emoji…", "  care, routine, door   …". */
const named = (text: string) =>
  new Set(
    text.split("\n").flatMap((l) => /^ {2}([a-z_]+(?:, [a-z_]+)*) {2,}\S/.exec(l)?.[1]!.split(", ") ?? []),
  );

test("every tool has a line in the room that says what the person gets", () => {
  const tools = named(orientation({ ...BASE, keep: ALL_SHELVES }));
  for (const [server, g] of Object.entries(GUIDES)) for (const t of Object.keys(g.tools)) assert.ok(tools.has(t), `${server} ${t}`);
});

test("the keep tools are in the room only where Keep is on, shelf by shelf", () => {
  // Every keep tool belongs to one shelf.
  assert.deepEqual(Object.values(KEEP_SHELF_TOOLS).flat().sort(), Object.keys(GUIDES.keep.tools).sort());
  for (const shelf of ALL_SHELVES) {
    const text = orientation({ ...BASE, keep: [shelf] });
    const tools = named(text);
    for (const [s, list] of Object.entries(KEEP_SHELF_TOOLS)) for (const t of list) assert.equal(tools.has(t), s === shelf, `${t} with ${shelf}`);
    assert.match(text, new RegExp(`mcp__keep__${KEEP_SHELF_TOOLS[shelf]![0]}`));
  }
  for (const off of [orientation(BASE), orientation({ ...BASE, keep: [] })]) assert.doesNotMatch(off, /mcp__keep__|Keep/);
});

test("the room follows this machine's switches", () => {
  const plain = orientation(BASE);
  assert.match(flat(plain), /a terminal of their own, which you can't see/);
  assert.doesNotMatch(plain, /Claude Code's own: a page|resonant-hud|Your HUD|worktree/);
  const changed = orientation({ ...BASE, terminal: false, claudeArtifacts: true, hud: ["time", "reach"] });
  assert.doesNotMatch(changed, /terminal of their own/);
  assert.match(changed, /Claude Code's own: a page on claude\.ai/);
  // The HUD's paragraph names the lines that are on.
  assert.match(flat(changed), /<resonant-hud> that only you see\. It's your glance around the room: the time and how long since you last talked and what's in reach\./);
  const tried = flat(orientation({ ...BASE, worktree: { main: "/srv/garden", try: { index: 2, of: 3 } } }));
  assert.match(tried, /a git worktree of \/srv\/garden, try 2 of 3 of the same message/);
});

test("the space tool answers from the running session", async () => {
  const res = (await servers.resonant.callTool({ name: "space", arguments: {} })) as { content: { text: string }[]; isError?: boolean };
  assert.equal(res.isError, undefined);
  assert.equal(res.content[0]!.text, "the space report");
});

test("the space report lists MCP servers, skills, mods, Home, routines and folders", async () => {
  const text = await spaceReport({
    sessionId: THIS,
    cwd: folder,
    mode: "default",
    model: "claude-fake-1",
    mcp: [
      { name: "resonant", status: "connected", source: "sdk", transport: "sdk", target: "", tools: [{ name: "artifact" }, { name: "space" }] },
      { name: "aware", status: "needs-auth", source: "claudeai", transport: "claudeai", target: "", tools: [] },
      { name: "github", status: "failed", source: "user", transport: "http", target: "", error: "401 Unauthorized", tools: [] },
    ],
    commands: [
      { name: "compact", description: "", argumentHint: "", builtin: true },
      { name: "standup", description: "Write the morning standup (user)", argumentHint: "" },
      { name: "review", description: "Review this folder's changes (project)", argumentHint: "" },
      { name: "init", description: "Initialize a new CLAUDE.md file", argumentHint: "" },
      { name: "pdf:fill", description: "Fill a PDF form", argumentHint: "" },
      { name: "theme", description: "", argumentHint: "", plugin: "glow-mod" },
    ],
  });
  assert.match(text, new RegExp(`This session: ${THIS}, folder `));
  assert.match(text, /mode default, model claude-fake-1/);
  assert.match(text, /- aware \(claude\.ai connector\): needs-auth/);
  assert.match(text, /- github \(user\): failed: 401 Unauthorized/);
  assert.match(text, /- resonant \(Resonant's own\): connected, 2 tools/);
  // Resonant's own servers come last: the agent looks for the others first.
  assert.ok(text.indexOf("- resonant (") > text.indexOf("- github ("));
  assert.match(text, /Yours and this folder's: \/standup, \/review\n/);
  // Claude Code's own commands aren't news to the agent.
  assert.doesNotMatch(text, /\/compact|\/init/);
  assert.match(text, /From plugins and mods: pdf \(\/pdf:fill\); glow-mod \(\/theme\)/);
  assert.match(text, /Home: 0 notes from them on the wall/);
  assert.match(text, /Routines: none yet/);
  assert.match(text, /No other machines paired/);
  assert.match(text, /home-files/);
  // Where Resonant itself is, and the page on looking after it.
  assert.match(text, /- Resonant itself: .+, version \d+\.\d+\.\d+.*for-your-agent\.md/);
  assert.match(text, /\/resonant:guide/);
});

test("the space report has the whole HUD, says which lines are off, and marks nothing as told", async () => {
  const facts = { sessionId: THIS, cwd: folder, mode: "default", model: null, mcp: [], commands: [], mods: new Map([["garden", "3 seeds growing"]]) };
  const hudOf = (report: string) => report.split("## Your HUD, all of it\n")[1]!.split("\n\n## ")[0]!;
  const text = hudOf(await spaceReport(facts));
  assert.match(text, /^You, Home +your mantel isn't set yet/m);
  assert.match(text, /^Your mods +garden: 3 seeds growing$/m);
  assert.match(text, /^In reach +/m);
  assert.doesNotMatch(text, /resonant-hud/);
  // Asked again, it's all still there: looking isn't being told.
  assert.match(hudOf(await spaceReport(facts)), /garden: 3 seeds growing/);
  assert.match(text, /- Not here: .*Today/, "Keep is off on this machine");
});

test("the orientation is on unless this machine turns it off, and the page can read it", async () => {
  const app = express();
  app.use(express.json());
  app.post("/api/login", (req, res) => {
    auth.setSessionCookie(req, res);
    res.json({ ok: true });
  });
  settings.registerSettings(app);
  registerAgentSpace(app);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const cookie = (await fetch(`${base}/api/login`, { method: "POST" })).headers.get("set-cookie")!.split(";")[0]!;
  const get = (p: string) => fetch(base + p, { headers: { cookie } });
  const patch = (body: unknown) => fetch(`${base}/api/settings`, { method: "PATCH", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });

  assert.equal((await fetch(`${base}/api/agent-orientation`)).status, 401);
  assert.equal(settings.currentSettings().tellAgent, true);
  assert.match(orientationNow() ?? "", /# Your space in Resonant/);
  let body = (await (await get("/api/agent-orientation")).json()) as { on: boolean; text: string };
  assert.equal(body.on, true);
  assert.match(body.text, /# Your space in Resonant/);

  assert.equal(((await (await patch({ tellAgent: false })).json()) as { tellAgent: boolean }).tellAgent, false);
  assert.equal(orientationNow(), null);
  // The same switch takes the /resonant:guide skill out of new sessions.
  assert.ok(!extraPlugins().some((p) => p.path === OWN_PLUGIN));
  body = (await (await get("/api/agent-orientation")).json()) as { on: boolean; text: string };
  // Off, Settings can still show what it would say.
  assert.equal(body.on, false);
  assert.match(body.text, /# Your space in Resonant/);

  await patch({ tellAgent: true });
  assert.match(orientationNow() ?? "", /# Your space in Resonant/);
  const saved = JSON.parse(fs.readFileSync(path.join(tmp, "data", "settings.json"), "utf8")) as Record<string, unknown>;
  assert.equal("tellAgent" in saved, false, "on is the default, so nothing is stored");
});

test("the space report says when this session's folder is a worktree", async () => {
  const facts = { sessionId: THIS, mode: "default", model: null, mcp: [], commands: [] };
  const wt = path.join(folder, ".claude", "worktrees", "fix-login");
  assert.match(await spaceReport({ ...facts, cwd: wt }), new RegExp(`This folder is a git worktree of ${folder.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}\\. Stay in it`));
  assert.doesNotMatch(await spaceReport({ ...facts, cwd: folder }), /worktree of/);
});
