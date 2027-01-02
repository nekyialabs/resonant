import path from "node:path";
import type { Express } from "express";
import { config, ROOT } from "./config.js";
import { requireAuth } from "./auth.js";
import { agentName, claudeArtifacts, keepSettings, tellAgent, terminalSettings } from "./clod-settings.js";
import { hudParts, hudPeek } from "./hud.js";
import { worktreeTag } from "./worktrees.js";
import { localName, pairedMachines, probe } from "./machines.js";
import { homeGlance } from "./home-tools.js";
import { routinesGlance } from "./routine-tools.js";
import { orientation } from "./agent-guide.js";
import { resonantVersion } from "./versions.js";
import type { ContextInfo, HudPart, McpServerInfo, SlashCommandInfo } from "./protocol.js";

// This machine's side of agent-guide.ts: the orientation as it reads here, and the space tool's
// answer, worked out from what's true when it's asked.
//
//   GET /api/agent-orientation   { on, text }  what a session here starts with (Settings shows it)

/** The orientation for a session starting now on this machine, in `cwd`, or null when it's turned off. */
export function orientationNow(cwd?: string): string | null {
  if (!tellAgent()) return null;
  return orientationText(cwd);
}

function orientationText(cwd?: string): string {
  const worktree = worktreeTag(cwd);
  return orientation({
    machine: localName(),
    agentName: agentName(),
    otherMachines: pairedMachines().map((m) => m.name),
    dataDir: config.dataDir,
    claudeArtifacts: claudeArtifacts(),
    keep: keepSettings().on ? keepSettings().shelves : [],
    hud: hudParts(),
    terminal: terminalSettings().enabled,
    ...(worktree ? { worktree: { main: worktree.main, ...(worktree.try ? { try: worktree.try } : {}) } } : {}),
  });
}

/** What a running session knows about itself, handed to spaceReport. */
export interface SessionFacts {
  sessionId: string | null;
  cwd: string;
  mode: string;
  model: string | null;
  mcp: McpServerInfo[];
  commands: SlashCommandInfo[] | null;
  /** For the HUD: how full the window is, and the mods' status lines by plugin. */
  context?: ContextInfo | null;
  mods?: Map<string, string>;
}

/** The HUD's lines as docs/hud.md names them. */
const HUD_LINES: Record<HudPart, string> = {
  time: "the time and where they are",
  window: "window",
  them: "Them",
  from: "From them",
  home: "You, Home",
  today: "Today",
  coming: "Coming up",
  mods: "Your mods",
  reach: "In reach",
};

/** The whole HUD as it stands, and which lines are off here. Looking doesn't count as being told. */
async function hudNow(s: SessionFacts): Promise<string[]> {
  const on = hudParts();
  if (!on.length) return ["- Every line is off on this machine, so none comes with their messages."];
  const text = await hudPeek({ sessionId: s.sessionId, context: s.context, mods: s.mods }).catch(() => "");
  const off = (Object.keys(HUD_LINES) as HudPart[]).filter((p) => !on.includes(p)).map((p) => HUD_LINES[p]);
  return [
    text.replace(/<\/?resonant-hud>\n?/g, "").trim() || "- Nothing to say right now.",
    ...(off.length ? [`- Not here: ${off.join(", ")}. Turned off in Settings, or there's nothing for it on this machine.`] : []),
  ];
}

/** The space tool's answer: this machine and session, what's connected, and where things are. */
export async function spaceReport(s: SessionFacts): Promise<string> {
  const others = await Promise.all(pairedMachines().map(probe));
  const lines: string[] = [];

  lines.push("## Where you are");
  lines.push(`- Machine: "${localName()}" (${process.platform}). The page calls you ${agentName()} here.`);
  lines.push(
    others.length
      ? `- Other machines: ${others.map((m) => `"${m.name}" ${m.online ? `online${m.agentName ? `, its agent is ${m.agentName}` : ""}` : `offline${m.error ? ` (${m.error})` : ""}`}`).join("; ")}. Each runs its own sessions; you act only on this one.`
      : "- No other machines paired.",
  );
  lines.push(`- This session: ${s.sessionId ?? "not saved yet"}, folder ${s.cwd}, mode ${s.mode}${s.model ? `, model ${s.model}` : ""}.`);
  const wt = worktreeTag(s.cwd);
  if (wt)
    lines.push(
      `- This folder is a git worktree of ${wt.main}${wt.branch ? ` on branch ${wt.branch}` : ""}${wt.try ? `, try ${wt.try.index} of ${wt.try.of} (${wt.try.label}) of the same message: they'll compare the tries and keep one` : ""}. Stay in it; they merge back from the page.`,
    );
  lines.push(`- Now: ${new Date().toString()}.`);

  lines.push("", "## Your HUD, all of it", ...(await hudNow(s)));

  lines.push("", "## MCP servers");
  if (!s.mcp.length) lines.push("- None reported yet.");
  for (const m of [...s.mcp].sort((a, b) => Number(a.source === "sdk") - Number(b.source === "sdk") || a.name.localeCompare(b.name))) {
    const tools = m.tools.length ? `, ${m.tools.length} tool${m.tools.length === 1 ? "" : "s"}` : "";
    const where = m.source === "sdk" ? "Resonant's own" : m.source === "claudeai" ? "claude.ai connector" : m.source;
    lines.push(`- ${m.name} (${where}): ${m.status}${tools}${m.error ? `: ${m.error.slice(0, 160)}` : ""}`);
  }

  const own: string[] = [];
  const byPlugin = new Map<string, string[]>();
  for (const c of s.commands ?? []) {
    const from = commandSource(c);
    if (from === "own") own.push(c.name);
    else if (from) byPlugin.set(from, [...(byPlugin.get(from) ?? []), c.name]);
  }
  lines.push("", "## Skills and commands");
  if (s.commands === null) lines.push("- Claude Code hasn't listed them yet.");
  else {
    lines.push(own.length ? `- Yours and this folder's: ${own.map((n) => `/${n}`).join(", ")}` : "- No skills or commands of your own here.");
    lines.push(
      byPlugin.size
        ? `- From plugins and mods: ${[...byPlugin].map(([p, names]) => `${p} (${names.map((n) => `/${n}`).join(", ")})`).join("; ")}`
        : "- No plugin or mod commands.",
    );
  }

  const home = homeGlance();
  const routines = routinesGlance(s.sessionId);
  const keep = keepSettings();
  lines.push("", keep.on ? "## Home, Keep and routines" : "## Home and routines");
  lines.push(`- Home: ${home ?? "not running here"}. home look shows all of it.`);
  if (keep.on) lines.push(`- Keep: on here, with ${keep.shelves.length ? keep.shelves.join(", ") : "no shelves"}. keep ledger shows the day.`);
  lines.push(`- Routines: ${routines ?? "not running here"}`);

  const d = config.dataDir;
  lines.push("", "## Where things live");
  lines.push(`- Resonant itself: ${ROOT}, version ${resonantVersion()}. ${path.join("docs", "for-your-agent.md")} there says how to run, update and fix it${tellAgent() ? "; the /resonant:guide skill says which page to read for what" : ""}.`);
  lines.push(`- Resonant's data: ${d}. Use the tools rather than editing these files.`);
  lines.push(`- Files you've sent: ${path.join(d, "sent-files")}`);
  lines.push(`- Kept artifacts and the person's edits: ${path.join(d, "library")}`);
  lines.push(`- Audio sent in chat: ${path.join(d, "chat-audio")}`);
  lines.push(`- Home's files (audio notes, note pictures, selfies, pictures of sound): ${path.join(d, "home-files")}`);
  if (keep.on) lines.push(`- Keep's records, never synced to another machine: ${path.join(d, "keep")}`);
  lines.push(`- Claude Code's own settings, skills and MCP config are where the terminal keeps them; Resonant's Settings page changes them.`);
  return lines.join("\n");
}

/**
 * Where a "/" command came from: "own" (the person's or this folder's skills and commands), a
 * plugin's name, or null for Claude Code's built-ins. Claude Code marks them the way Settings
 * reads them (extensions.ts toSkills): "(user)" or "(project)" at the end of the description,
 * "plugin:name", "(plugin) " in front, or a plugin field for a mod's.
 */
function commandSource(c: SlashCommandInfo): string | null {
  if (c.plugin) return c.plugin;
  if (c.builtin) return null;
  if (/ \((user|project|local)\)$/.test(c.description)) return "own";
  if (c.name.includes(":")) return c.name.split(":")[0]!;
  const head = /^\(([^)]+)\) /.exec(c.description);
  if (head) return head[1] === "plugin" ? "a plugin" : head[1]!;
  return null;
}

export function registerAgentSpace(app: Express): void {
  app.get("/api/agent-orientation", requireAuth, (_req, res) => {
    res.json({ on: tellAgent(), text: orientationText() });
  });
}
