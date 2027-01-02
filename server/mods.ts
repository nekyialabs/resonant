// Claude Code mods and "/" commands, from public Agent SDK messages only:
//
//   system/ui_status         a mod's status line ({ plugin, text }, text null clears it)
//   system/ui_toast          a mod's toast ({ plugin, text, timeout_ms }); the page shows it
//   system/ui_log            a mod's log line ({ plugin, text }); the page shows a dim row
//   system/commands_changed  the session's full "/" command list after a change
//   system/init              terminal_slash_commands: commands only a terminal can run
//
// Drawing mod panes needs the SDK's internal surface protocol (ui_attach / ui_render) and is
// deliberately not here yet.

import path from "node:path";
import type { SDKUserMessage, SlashCommand } from "@anthropic-ai/claude-agent-sdk";
import { query } from "./sdk.js";
import { config, ROOT } from "./config.js";
import { tellAgent } from "./clod-settings.js";
import { onTrustChange, settingSourcesFor } from "./folder-trust.js";
import type { AgentTypeInfo, ModStatus, SlashCommandInfo } from "./protocol.js";

/** Resonant's own plugin: the /resonant:guide skill, always the copy that matches the running code. */
export const OWN_PLUGIN = path.join(ROOT, "plugin");

/**
 * The SDK's plugins option: Resonant's own plugin, unless this machine keeps what Resonant tells
 * the agent off (Settings › General), then RESONANT_PLUGIN_DIRS.
 */
export function extraPlugins(): { type: "local"; path: string }[] {
  return [...(tellAgent() ? [OWN_PLUGIN] : []), ...config.pluginDirs].map((dir) => ({ type: "local" as const, path: dir }));
}

/** Commands that only make sense in a terminal. Claude Code also lists its own in init. */
const terminalOnly = new Set(["exit", "quit", "statusline", "terminal-setup", "vim", "theme", "ide", "keybindings"]);

export function noteTerminalCommands(names: unknown): void {
  if (Array.isArray(names)) for (const n of names) if (typeof n === "string") terminalOnly.add(n);
}

export function toCommandInfo(list: SlashCommand[]): SlashCommandInfo[] {
  return list
    .filter((c) => c && typeof c.name === "string" && !terminalOnly.has(c.name))
    .map((c) => {
      const info: SlashCommandInfo = { name: c.name, description: c.description ?? "", argumentHint: c.argumentHint ?? "" };
      if (c.aliases?.length) info.aliases = c.aliases;
      if (c.builtin) info.builtin = true;
      // Not in the SDK's types yet, but sent for commands a plugin or mod registered.
      const plugin = (c as { plugin?: unknown }).plugin;
      if (typeof plugin === "string" && plugin) info.plugin = plugin;
      return info;
    });
}

/** A mod status line, or null to clear it. Returns null for any other message. */
export function readModStatus(message: unknown): { plugin: string; text: string | null } | null {
  const m = message as { type?: string; subtype?: string; plugin?: unknown; text?: unknown };
  if (m?.type !== "system" || m.subtype !== "ui_status" || typeof m.plugin !== "string") return null;
  return { plugin: m.plugin, text: typeof m.text === "string" && m.text.trim() ? m.text : null };
}

export function statusList(map: Map<string, string>): ModStatus[] {
  return [...map].map(([plugin, text]) => ({ plugin, text }));
}

/**
 * The last command list seen per folder, so a session that isn't open here yet can still
 * offer "/" commands. Project and plugin commands depend on the folder.
 */
const cache = new Map<string, { commands: SlashCommandInfo[]; at: number }>();
const inflight = new Map<string, Promise<SlashCommandInfo[]>>();
// A folder trusted just now brings its own commands: list them again.
onTrustChange(() => cache.clear());
const FRESH_MS = 10 * 60_000;

export function rememberCommands(cwd: string, commands: SlashCommandInfo[]): void {
  cache.set(cwd, { commands, at: Date.now() });
}

/** The agents Claude Code listed for each folder, read alongside its commands. */
const agentLists = new Map<string, AgentTypeInfo[]>();

export function toAgentTypes(list: { name: string; description?: string }[]): AgentTypeInfo[] {
  return list.map((a) => ({ name: a.name, description: (a.description ?? "").replace(/\s+/g, " ").trim().slice(0, 300) }));
}

export function rememberAgents(cwd: string, agents: AgentTypeInfo[]): void {
  agentLists.set(cwd, agents);
}

/** The agents last listed for a folder (by its session, or by commandsForFolder), or none yet. */
export function agentsForFolder(cwd: string): AgentTypeInfo[] {
  return agentLists.get(cwd) ?? [];
}

/**
 * The "/" commands for a folder whose session isn't running here. Uses a recent list when
 * there is one; otherwise starts Claude Code briefly in that folder (no prompt, nothing
 * saved, no model call) and asks it. Mods' session.start hooks run during that, as they
 * would when a terminal opens.
 */
export function commandsForFolder(
  cwd: string,
  env: Record<string, string | undefined>,
): Promise<SlashCommandInfo[]> {
  const hit = cache.get(cwd);
  if (hit && Date.now() - hit.at < FRESH_MS) return Promise.resolve(hit.commands);
  let pending = inflight.get(cwd);
  if (!pending) {
    pending = listCommands(cwd, env)
      .then((commands) => (rememberCommands(cwd, commands), commands))
      .catch((err) => {
        if (hit) return hit.commands;
        throw err;
      })
      .finally(() => inflight.delete(cwd));
    inflight.set(cwd, pending);
  }
  return pending;
}

async function listCommands(cwd: string, env: Record<string, string | undefined>): Promise<SlashCommandInfo[]> {
  // A prompt stream that never sends anything: the process starts, loads settings, plugins
  // and mods, answers supportedCommands(), and is closed before any turn.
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
      env,
      persistSession: false,
      systemPrompt: { type: "preset", preset: "claude_code" },
      // A folder nobody trusted yet lists the person's own commands only: its hooks and servers wait.
      settingSources: await settingSourcesFor(cwd),
      plugins: extraPlugins(),
      stderr: () => {},
    },
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    const [list] = await Promise.race([
      // The agents come from the same start, for the "@" menu.
      Promise.all([q.supportedCommands(), q.supportedAgents().then((a) => rememberAgents(cwd, toAgentTypes(a)), () => {})]),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Claude Code took too long to list its commands")), 30_000);
      }),
    ]);
    return toCommandInfo(list);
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
