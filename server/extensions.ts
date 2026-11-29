import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SDKUserMessage, SlashCommand } from "@anthropic-ai/claude-agent-sdk";
import { query } from "./sdk.js";
import type { Express, Request } from "express";
import { requireAuth } from "./auth.js";
import { claudeDir, cliError, lastJson, runClaude, wholeJson } from "./claude-cli.js";
import { toMcpInfo } from "./mcp-info.js";
import { extraPlugins } from "./mods.js";
import { needsTrust, onTrustChange, settingSourcesFor, untrustedMessage } from "./folder-trust.js";
import { sessionEnv, type Runner } from "./runner.js";
import type {
  AvailablePlugin,
  ExtensionsInfo,
  MarketplaceInfo,
  McpServerInfo,
  PluginInfo,
  SkillInfo,
  SkillState,
} from "./protocol.js";

// Skills, MCP servers and plugins on this machine, for Settings.
//
//   GET  /api/extensions?cwd=&fresh=1        what a new session in that folder would get (home if none)
//   POST /api/extensions/mcp                 { action: "add", name, scope, config, cwd }
//                                            { action: "remove", name, scope, cwd }
//                                            { action: "enable" | "disable" | "reconnect", name, cwd }
//   POST /api/extensions/skills              { name, state: on | name-only | user-invocable-only | off }
//   POST /api/extensions/plugins             { action: install | uninstall | enable | disable | update, id, scope?, accept? }
//   GET  /api/extensions/plugins/available   every plugin the added marketplaces offer
//   POST /api/extensions/marketplaces        { action: add | remove | update, source | name }
//   POST /api/extensions/reload              reload plugins, skills and MCP config in every open session
//
// Lists come from Claude Code itself: Resonant starts it briefly in the folder (no prompt, no
// model call, nothing saved), as `claude mcp list` does, and asks. Changes go through
// Claude Code's own command line, so its config files stay as it writes them. After a
// change every open session reloads, a busy one once its turn ends: no restart needed.

interface Deps {
  /** The sessions open on this machine now. */
  runners: () => Runner[];
}

const home = os.homedir();

// ---- Reading what's there ----

interface Probe {
  mcp: McpServerInfo[];
  skills: SlashCommand[];
  agents: { name: string; description: string }[];
  loaded: { name: string; path: string; source?: string; version?: string }[];
  at: number;
}

const probes = new Map<string, { at: number; value: Promise<Probe> }>();
const FRESH_MS = 60_000;

function forget(): void {
  probes.clear();
}
onTrustChange(forget);

/** Start Claude Code in a folder without a prompt and ask what it loaded. */
async function probe(cwd: string, fresh: boolean): Promise<Probe> {
  const hit = probes.get(cwd);
  if (hit && !fresh && Date.now() - hit.at < FRESH_MS) return hit.value;
  const value = runProbe(cwd);
  probes.set(cwd, { at: Date.now(), value });
  value.catch(() => probes.delete(cwd));
  return value;
}

async function runProbe(cwd: string): Promise<Probe> {
  let release = () => {};
  const idle: AsyncIterable<SDKUserMessage> = {
    [Symbol.asyncIterator]: () => ({
      next: () => new Promise<IteratorResult<SDKUserMessage>>((resolve) => (release = () => resolve({ value: undefined, done: true }))),
    }),
  };
  const q = query({
    prompt: idle,
    options: {
      cwd,
      env: sessionEnv(),
      persistSession: false,
      systemPrompt: { type: "preset", preset: "claude_code" },
      // A folder nobody trusted yet shows the person's own setup only: its hooks and servers wait.
      settingSources: await settingSourcesFor(cwd),
      plugins: extraPlugins(),
      stderr: () => {},
    },
  });
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Claude Code took too long to start in that folder.")), 45_000);
  });
  try {
    return await Promise.race([
      (async () => {
        await q.initializationResult();
        // Servers connect in the background: wait for them, a little.
        let status = await q.mcpServerStatus();
        for (let i = 0; i < 16 && status.some((s) => s.status === "pending"); i++) {
          await new Promise((r) => setTimeout(r, 500));
          status = await q.mcpServerStatus();
        }
        const [plugins, skills, agents] = await Promise.all([q.reloadPlugins(), q.reloadSkills(), q.supportedAgents()]);
        return {
          mcp: status.map(toMcpInfo),
          skills: skills.skills,
          agents: agents.map((a) => ({ name: a.name, description: (a.description ?? "").slice(0, 300) })),
          loaded: plugins.plugins,
          at: Date.now(),
        };
      })(),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
    release();
    try {
      q.close();
    } catch {
      // already closed
    }
  }
}

// Skills: Claude Code lists the ones that are on, with " (user)" or " (project)" after the
// description and "(plugin) " before a plugin's. Off ones are only in settings.json.

function settingsFile(): string {
  return path.join(claudeDir(), "settings.json");
}

function readUserSettings(): Record<string, unknown> {
  try {
    return JSON.parse(fs.readFileSync(settingsFile(), "utf8")) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function skillOverrides(): Record<string, SkillState> {
  const v = readUserSettings().skillOverrides;
  return v && typeof v === "object" ? (v as Record<string, SkillState>) : {};
}

/** Skill folders and command files on disk, so an "off" skill still shows. */
function skillsOnDisk(cwd: string): Map<string, { description: string; source: "user" | "project"; command: boolean; path: string }> {
  const out = new Map<string, { description: string; source: "user" | "project"; command: boolean; path: string }>();
  const roots: [string, "user" | "project"][] = [[claudeDir(), "user"]];
  if (path.resolve(cwd) !== path.resolve(home)) roots.push([path.join(cwd, ".claude"), "project"]);
  for (const [root, source] of roots) {
    const skills = path.join(root, "skills");
    for (const dir of safeList(skills)) {
      const file = path.join(skills, dir, "SKILL.md");
      const meta = frontmatter(file);
      if (!meta) continue;
      const name = meta.name || dir;
      if (!out.has(name)) out.set(name, { description: meta.description, source, command: false, path: path.join(skills, dir) });
    }
    const commands = path.join(root, "commands");
    for (const f of walk(commands, 3)) {
      if (!f.endsWith(".md")) continue;
      const rel = path.relative(commands, f).replace(/\.md$/, "").split(path.sep).join(":");
      const meta = frontmatter(f);
      if (!out.has(rel)) out.set(rel, { description: meta?.description ?? "", source, command: true, path: f });
    }
  }
  return out;
}

function safeList(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

function walk(dir: string, depth: number): string[] {
  if (depth < 0) return [];
  const out: string[] = [];
  for (const e of safeList(dir)) {
    const p = path.join(dir, e);
    let st: fs.Stats;
    try {
      st = fs.statSync(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) out.push(...walk(p, depth - 1));
    else out.push(p);
  }
  return out;
}

function frontmatter(file: string): { name: string; description: string } | null {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8").slice(0, 8000);
  } catch {
    return null;
  }
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const get = (key: string) => {
    const line = m?.[1].split(/\r?\n/).find((l) => l.startsWith(`${key}:`));
    return line ? line.slice(key.length + 1).trim().replace(/^["']|["']$/g, "") : "";
  };
  return { name: get("name"), description: get("description") };
}

export function toSkills(listed: SlashCommand[], cwd: string): SkillInfo[] {
  const disk = skillsOnDisk(cwd);
  const overrides = skillOverrides();
  const seen = new Set<string>();
  const out: SkillInfo[] = [];
  for (const s of listed) {
    seen.add(s.name);
    let description = s.description ?? "";
    let source: SkillInfo["source"] = "builtin";
    let plugin: string | undefined;
    const tail = / \((user|project|local|managed)\)$/.exec(description);
    const head = /^\(([^)]+)\) /.exec(description);
    if (tail) {
      description = description.slice(0, tail.index);
      source = tail[1] === "user" ? "user" : tail[1] === "project" || tail[1] === "local" ? "project" : "other";
    } else if (s.name.includes(":") || head) {
      source = "plugin";
      plugin = s.name.includes(":") ? s.name.split(":")[0] : head && head[1] !== "plugin" ? head[1] : undefined;
      if (head) description = description.slice(head[0].length);
    }
    const onDisk = disk.get(s.name);
    out.push({
      name: s.name,
      description,
      source,
      ...(plugin ? { plugin } : {}),
      ...(onDisk?.command ? { command: true } : {}),
      ...(onDisk ? { path: onDisk.path } : {}),
      state: overrides[s.name] ?? "on",
    });
  }
  // Turned off: Claude Code leaves them out, so add them back from disk and settings.
  for (const [name, state] of Object.entries(overrides)) {
    if (seen.has(name) || state === "on") continue;
    const onDisk = disk.get(name);
    seen.add(name);
    out.push({
      name,
      description: onDisk?.description ?? "",
      source: onDisk?.source ?? (name.includes(":") ? "plugin" : "builtin"),
      ...(name.includes(":") ? { plugin: name.split(":")[0] } : {}),
      ...(onDisk?.command ? { command: true } : {}),
      ...(onDisk ? { path: onDisk.path } : {}),
      state,
    });
  }
  return out;
}

// Plugins: `claude plugin list --json` for installed ones; the probe adds folders Resonant loads.

interface CliPlugin {
  id: string;
  version?: string;
  scope?: string;
  enabled?: boolean;
  installPath?: string;
}

async function listPlugins(probeLoaded: Probe["loaded"], cwd: string): Promise<PluginInfo[]> {
  const r = await runClaude(["plugin", "list", "--json"], { cwd, timeoutMs: 60_000 });
  const list = wholeJson<CliPlugin[]>(r.stdout) ?? [];
  const out: PluginInfo[] = list.map((p) => {
    const [name, marketplace] = p.id.split("@");
    const builtin = marketplace === "builtin";
    return {
      id: p.id,
      name,
      ...(marketplace ? { marketplace } : {}),
      ...(p.version && p.version !== "unknown" ? { version: p.version } : {}),
      ...(p.scope ? { scope: p.scope } : {}),
      enabled: p.enabled !== false,
      kind: builtin ? "builtin" : "marketplace",
      ...(p.installPath ? { path: p.installPath } : {}),
      ...pluginMeta(p.installPath),
      errors: [],
    };
  });
  // Folders loaded with the SDK's plugins option (RESONANT_PLUGIN_DIRS): not installed, always on.
  for (const l of probeLoaded) {
    if (!l.source?.endsWith("@inline")) continue;
    out.push({ id: l.name, name: l.name, ...(l.version ? { version: l.version } : {}), enabled: true, kind: "folder", path: l.path, ...pluginMeta(l.path), errors: [] });
  }
  return out;
}

function pluginMeta(dir: string | undefined): { description?: string } {
  if (!dir) return {};
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, ".claude-plugin", "plugin.json"), "utf8")) as { description?: unknown };
    return typeof m.description === "string" ? { description: m.description.slice(0, 300) } : {};
  } catch {
    return {};
  }
}

async function listMarketplaces(): Promise<MarketplaceInfo[]> {
  const r = await runClaude(["plugin", "marketplace", "list", "--json"], { timeoutMs: 30_000 });
  const list = wholeJson<{ name: string; source?: string; repo?: string; url?: string; path?: string }[]>(r.stdout) ?? [];
  return list.map((m) => ({ name: m.name, source: m.source ?? "", where: m.repo ?? m.url ?? m.path ?? "" }));
}

let available: { at: number; list: AvailablePlugin[] } | null = null;

async function listAvailable(fresh: boolean): Promise<AvailablePlugin[]> {
  if (available && !fresh && Date.now() - available.at < 10 * 60_000) return available.list;
  const r = await runClaude(["plugin", "list", "--json", "--available"], { timeoutMs: 90_000 });
  const data = wholeJson<{ installed?: { id: string }[]; available?: { pluginId: string; name: string; description?: string; marketplaceName: string; version?: string }[] }>(r.stdout);
  if (!data) throw new Error(cliError(r, "Couldn't list the marketplaces' plugins."));
  const installed = new Set((data.installed ?? []).map((p) => p.id));
  const list = (data.available ?? []).map((p) => ({
    id: p.pluginId,
    name: p.name,
    marketplace: p.marketplaceName,
    description: (p.description ?? "").slice(0, 300),
    ...(p.version ? { version: p.version } : {}),
    installed: installed.has(p.pluginId),
  }));
  available = { at: Date.now(), list };
  return list;
}

export async function extensionsFor(cwd: string, fresh: boolean, deps: Deps): Promise<ExtensionsInfo> {
  const p = await probe(cwd, fresh);
  const [plugins, marketplaces] = await Promise.all([listPlugins(p.loaded, cwd).catch(() => [] as PluginInfo[]), listMarketplaces().catch(() => [] as MarketplaceInfo[])]);
  return {
    folder: cwd,
    home,
    mcp: p.mcp,
    skills: toSkills(p.skills, cwd),
    agents: p.agents,
    plugins,
    marketplaces,
    openSessions: deps.runners().length,
    at: p.at,
  };
}

// ---- Changing things ----

const NAME = /^[\w.-]{1,64}$/;
const SCOPES = new Set(["user", "project", "local"]);

/** An MCP server's config from the page: the .mcp.json shape, checked. */
export function cleanMcpConfig(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("The server's settings should be a JSON object.");
  const c = raw as Record<string, unknown>;
  const type = typeof c.type === "string" ? c.type : typeof c.command === "string" ? "stdio" : typeof c.url === "string" ? "http" : "";
  const strings = (v: unknown, what: string) => {
    if (v === undefined) return undefined;
    if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) throw new Error(`${what} should be a list of strings.`);
    return v as string[];
  };
  const record = (v: unknown, what: string) => {
    if (v === undefined) return undefined;
    if (!v || typeof v !== "object" || Array.isArray(v) || !Object.values(v).every((x) => typeof x === "string")) throw new Error(`${what} should map names to text.`);
    return v as Record<string, string>;
  };
  if (type === "stdio") {
    if (typeof c.command !== "string" || !c.command.trim()) throw new Error("Give the command that starts the server.");
    const out: Record<string, unknown> = { type: "stdio", command: c.command.trim() };
    const args = strings(c.args, "Arguments");
    const env = record(c.env, "Environment variables");
    if (args?.length) out.args = args;
    if (env && Object.keys(env).length) out.env = env;
    return out;
  }
  if (type === "http" || type === "sse" || type === "ws") {
    if (typeof c.url !== "string" || !/^(https?|wss?):\/\//i.test(c.url.trim())) throw new Error("Give the server's address, starting with https://.");
    const out: Record<string, unknown> = { type, url: c.url.trim() };
    const headers = record(c.headers, "Headers");
    if (headers && Object.keys(headers).length) out.headers = headers;
    if (c.oauth && typeof c.oauth === "object") out.oauth = c.oauth;
    return out;
  }
  throw new Error("The server type should be stdio, http, sse or ws.");
}

/** A folder on this machine, or home when none is given. */
function folder(raw: unknown): string {
  if (raw === undefined || raw === null || raw === "") return home;
  if (typeof raw !== "string") throw new Error("Unknown folder.");
  const dir = path.resolve(raw);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(`Folder not found: ${raw}`);
  return dir;
}

async function cli(args: string[], cwd: string, failed: string): Promise<Record<string, unknown> | null> {
  const r = await runClaude(args, { cwd });
  if (r.code !== 0) throw new Error(cliError(r, failed));
  return lastJson(r.stdout);
}

/**
 * After a change: every open session reads its config again. Claude Code notices a changed
 * config file a moment after it's written, so this waits a little first.
 */
let reloadTimer: NodeJS.Timeout | null = null;
function reloadOpenSessions(deps: Deps, delay = 1200): void {
  forget();
  if (reloadTimer) clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => {
    reloadTimer = null;
    for (const r of deps.runners()) r.reloadTools().catch(() => {});
  }, delay);
  reloadTimer.unref?.();
}

const wrap =
  (fn: (req: Request) => Promise<unknown>) =>
  async (req: Request, res: import("express").Response) => {
    try {
      res.json(await fn(req));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  };

export function registerExtensions(app: Express, deps: Deps): void {
  app.get(
    "/api/extensions",
    requireAuth,
    wrap(async (req) => extensionsFor(folder(req.query.cwd), req.query.fresh === "1", deps)),
  );

  app.post(
    "/api/extensions/mcp",
    requireAuth,
    wrap(async (req) => {
      const b = (req.body ?? {}) as Record<string, unknown>;
      const name = String(b.name ?? "");
      const cwd = folder(b.cwd);
      if ((b.action === "add" || b.action === "remove") && !NAME.test(name)) throw new Error("Names can use letters, numbers, dots, dashes and underscores.");
      if (!name || name.length > 200) throw new Error("Unknown server.");
      switch (b.action) {
        case "add": {
          const scope = String(b.scope ?? "user");
          if (!SCOPES.has(scope)) throw new Error("Pick where the server applies.");
          const config = cleanMcpConfig(b.config);
          await cli(["mcp", "add-json", "-s", scope, name, JSON.stringify(config)], cwd, `Couldn't add ${name}.`);
          reloadOpenSessions(deps);
          return { ok: true };
        }
        case "remove": {
          const scope = String(b.scope ?? "");
          await cli(["mcp", "remove", ...(SCOPES.has(scope) ? ["-s", scope] : []), name], cwd, `Couldn't remove ${name}.`);
          reloadOpenSessions(deps);
          return { ok: true };
        }
        case "enable":
        case "disable":
        case "reconnect": {
          // The same change in open sessions in that folder, so they don't wait for a reload.
          const enabled = b.action === "enable";
          const here = deps.runners().filter((r) => r.mcp.some((s) => s.name === name));
          const sameFolder = here.filter((r) => path.resolve(r.cwd) === cwd);
          if (b.action === "reconnect") {
            await Promise.all(here.map((r) => r.reconnectMcp(name).catch(() => {})));
          } else {
            // Claude Code keeps on/off per folder; a probe in that folder writes it.
            await toggleInFolder(cwd, name, enabled);
            await Promise.all(sameFolder.map((r) => r.toggleMcp(name, enabled).catch(() => {})));
          }
          forget();
          const sessions = here.map((r) => r.mcp.find((s) => s.name === name)?.status ?? "failed");
          return { ok: true, sessions };
        }
        default:
          throw new Error("Unknown action.");
      }
    }),
  );

  app.post(
    "/api/extensions/skills",
    requireAuth,
    wrap(async (req) => {
      const b = (req.body ?? {}) as Record<string, unknown>;
      const name = String(b.name ?? "");
      const state = String(b.state ?? "") as SkillState;
      if (!/^[\w.:-]{1,128}$/.test(name)) throw new Error("Unknown skill.");
      if (!["on", "name-only", "user-invocable-only", "off"].includes(state)) throw new Error("Unknown state.");
      setSkillState(name, state);
      reloadOpenSessions(deps, 300);
      return { ok: true };
    }),
  );

  app.post(
    "/api/extensions/plugins",
    requireAuth,
    wrap(async (req) => {
      const b = (req.body ?? {}) as Record<string, unknown>;
      const id = String(b.id ?? "");
      if (!/^[\w.-]{1,100}(@[\w.-]{1,100})?$/.test(id)) throw new Error("Unknown plugin.");
      const scope = typeof b.scope === "string" && SCOPES.has(b.scope) ? ["-s", b.scope] : [];
      const accept = typeof b.accept === "string" && /^[0-9a-f]{64}$/.test(b.accept) ? ["--accept-command", b.accept] : [];
      let args: string[];
      switch (b.action) {
        case "install":
          args = ["plugin", "install", "--json", ...accept, ...scope, id];
          break;
        case "update":
          args = ["plugin", "update", "--json", ...accept, ...scope, id];
          break;
        case "uninstall":
          args = ["plugin", "uninstall", "--json", ...scope, id];
          break;
        case "enable":
        case "disable":
          args = ["plugin", b.action, "--json", ...scope, id];
          break;
        default:
          throw new Error("Unknown action.");
      }
      const r = await runClaude(args, { timeoutMs: 180_000 });
      const json = lastJson(r.stdout);
      // A marketplace can declare a command to run for the install: show it, and run it only when asked.
      const shown = json?.shownCommand as { sha256?: string; command?: string } | undefined;
      if (shown?.sha256 && r.code !== 0) return { ok: false, confirm: { sha256: shown.sha256, command: String(shown.command ?? "") } };
      if (r.code !== 0) throw new Error(cliError(r, `Couldn't ${String(b.action)} ${id}.`));
      available = null;
      reloadOpenSessions(deps);
      return { ok: true, message: typeof json?.message === "string" ? json.message : "" };
    }),
  );

  app.get(
    "/api/extensions/plugins/available",
    requireAuth,
    wrap(async (req) => {
      // Marketplaces can list thousands: the page gets the matches for what was typed.
      const all = await listAvailable(req.query.fresh === "1");
      const q = String(req.query.q ?? "").trim().toLowerCase();
      const hits = q ? all.filter((p) => `${p.name} ${p.description} ${p.marketplace}`.toLowerCase().includes(q)) : all;
      hits.sort((a, b) => Number(b.name.toLowerCase() === q) - Number(a.name.toLowerCase() === q) || Number(b.name.toLowerCase().includes(q)) - Number(a.name.toLowerCase().includes(q)));
      return { plugins: hits.slice(0, 40), total: all.length, matches: hits.length };
    }),
  );

  app.post(
    "/api/extensions/marketplaces",
    requireAuth,
    wrap(async (req) => {
      const b = (req.body ?? {}) as Record<string, unknown>;
      if (b.action === "add") {
        const source = String(b.source ?? "").trim();
        if (!source || source.length > 500 || source.startsWith("-")) throw new Error("Give a GitHub repo (owner/name), a URL or a folder.");
        await cli(["plugin", "marketplace", "add", "--json", source], home, "Couldn't add that marketplace.");
      } else if (b.action === "remove" || b.action === "update") {
        const name = String(b.name ?? "");
        if (!NAME.test(name)) throw new Error("Unknown marketplace.");
        await cli(["plugin", "marketplace", b.action, name], home, `Couldn't ${b.action} ${name}.`);
      } else if (b.action === "update-all") {
        await cli(["plugin", "marketplace", "update"], home, "Couldn't update the marketplaces.");
      } else throw new Error("Unknown action.");
      available = null;
      forget();
      return { ok: true };
    }),
  );

  app.post(
    "/api/extensions/reload",
    requireAuth,
    wrap(async () => {
      forget();
      const results = await Promise.all(deps.runners().map((r) => r.reloadTools().catch(() => "failed" as const)));
      return { done: results.filter((r) => r === "done").length, later: results.filter((r) => r === "later").length, failed: results.filter((r) => r === "failed").length };
    }),
  );
}

/** Turn a server on or off for a folder, the way /mcp in a terminal does (Claude Code saves it per folder). */
async function toggleInFolder(cwd: string, name: string, enabled: boolean): Promise<void> {
  const untrusted = await needsTrust(cwd);
  if (untrusted) throw new Error(untrustedMessage(untrusted));
  let release = () => {};
  const idle: AsyncIterable<SDKUserMessage> = {
    [Symbol.asyncIterator]: () => ({
      next: () => new Promise<IteratorResult<SDKUserMessage>>((resolve) => (release = () => resolve({ value: undefined, done: true }))),
    }),
  };
  const q = query({
    prompt: idle,
    options: { cwd, env: sessionEnv(), persistSession: false, settingSources: ["user", "project", "local"], plugins: extraPlugins(), stderr: () => {} },
  });
  try {
    await q.initializationResult();
    await q.toggleMcpServer(name, enabled);
  } finally {
    release();
    try {
      q.close();
    } catch {
      // already closed
    }
  }
}

/** skillOverrides in Claude Code's user settings.json; "on" removes the entry. */
export function setSkillState(name: string, state: SkillState, file = settingsFile()): void {
  let data: Record<string, unknown> = {};
  let raw = "";
  try {
    raw = fs.readFileSync(file, "utf8");
    data = JSON.parse(raw) as Record<string, unknown>;
  } catch (err) {
    if (raw) throw new Error(`Claude Code's settings.json isn't valid JSON, so Resonant won't change it: ${(err as Error).message}`);
  }
  const overrides = { ...((data.skillOverrides as Record<string, string> | undefined) ?? {}) };
  if (state === "on") delete overrides[name];
  else overrides[name] = state;
  if (Object.keys(overrides).length) data.skillOverrides = overrides;
  else delete data.skillOverrides;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.clod-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
  fs.renameSync(tmp, file);
}
