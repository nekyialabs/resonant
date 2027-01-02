import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { config } from "./config.js";
import type { ContextInfo, ContextItem, ContextNoteMode, ContextPart, ContextPartId } from "./protocol.js";

// How full a session's context window is. Claude Code works it out (the same numbers as
// /context) and the runner asks after every turn. The last reading per session is kept in
// data/context.json, so a session that isn't running still shows where it stood.

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SESSIONS = 1000;
const file = () => path.join(config.dataDir, "context.json");

type RawUsage = {
  totalTokens?: unknown;
  rawMaxTokens?: unknown;
  maxTokens?: unknown;
  percentage?: unknown;
  model?: unknown;
  categories?: { id?: unknown; name?: unknown; tokens?: unknown; kind?: unknown; isDeferred?: unknown }[];
  autoCompactThreshold?: unknown;
  isAutoCompactEnabled?: unknown;
  memoryFiles?: { path?: unknown; tokens?: unknown }[];
  mcpTools?: { serverName?: unknown; tokens?: unknown; isLoaded?: unknown }[];
  skills?: { skillFrontmatter?: { name?: unknown; tokens?: unknown }[] };
  messageBreakdown?: {
    toolCallTokens?: unknown;
    toolResultTokens?: unknown;
    attachmentTokens?: unknown;
    assistantMessageTokens?: unknown;
    userMessageTokens?: unknown;
    redirectedContextTokens?: unknown;
    unattributedTokens?: unknown;
    toolCallsByType?: { name?: unknown; callTokens?: unknown; resultTokens?: unknown }[];
  };
};

/** At most this many names in each list (memory files, MCP servers, skills, tools). */
const LIST = 8;
const num = (v: unknown): number => (Number.isFinite(Number(v)) ? Math.max(0, Math.round(Number(v))) : 0);
const PART_IDS = new Set<ContextPartId>(["system_prompt", "system_tools", "mcp_tools", "mcp_instructions", "custom_agents", "memory_files", "skills", "messages"]);

/** A /context row's id, from its id when Claude Code sends one, else from its English name. */
function partId(id: unknown, name: string, kind: string): ContextPartId {
  if (kind === "free" || id === "free_space") return "free";
  if (kind === "buffer" || id === "autocompact_buffer" || id === "compact_buffer") return "buffer";
  if (typeof id === "string" && PART_IDS.has(id as ContextPartId)) return id as ContextPartId;
  const n = name.toLowerCase();
  if (n.startsWith("system prompt")) return "system_prompt";
  if (n.startsWith("system tools")) return "system_tools";
  if (n.startsWith("mcp tools")) return "mcp_tools";
  if (n.startsWith("mcp instructions")) return "mcp_instructions";
  if (n.startsWith("custom agents")) return "custom_agents";
  if (n.startsWith("memory files")) return "memory_files";
  if (n.startsWith("skills")) return "skills";
  if (n.startsWith("messages")) return "messages";
  if (n.startsWith("free")) return "free";
  if (n.includes("buffer")) return "buffer";
  return "other";
}

/** Largest first, cut to LIST, empty ones left out. */
function top(items: ContextItem[]): ContextItem[] {
  return items.filter((i) => i.tokens > 0 && i.name).sort((a, b) => b.tokens - a.tokens).slice(0, LIST);
}

/** A memory file's path, short enough to read: its folder and name. */
function shortPath(p: string): string {
  const parts = p.split(/[\\/]+/).filter(Boolean);
  return parts.slice(-2).join("/") || p;
}

/** Claude Code's getContextUsage answer, cut down to what the gauge and its breakdown show. */
export function toContextInfo(raw: unknown): ContextInfo | null {
  const r = raw as RawUsage | null;
  const used = Number(r?.totalTokens);
  const max = Number(r?.rawMaxTokens) || Number(r?.maxTokens);
  if (!Number.isFinite(used) || !Number.isFinite(max) || max <= 0) return null;
  const pct = Number(r?.percentage);
  const info: ContextInfo = {
    used: Math.max(0, Math.round(used)),
    max: Math.round(max),
    percent: Number.isFinite(pct) ? Math.max(0, Math.round(pct)) : Math.round((used / max) * 100),
    model: typeof r?.model === "string" ? r.model : null,
    at: Date.now(),
  };
  if (Array.isArray(r?.categories) && r.categories.length) {
    const parts: ContextPart[] = [];
    let deferred = 0;
    for (const c of r.categories) {
      const tokens = num(c?.tokens);
      const kind = typeof c?.kind === "string" ? c.kind : c?.isDeferred ? "deferred" : "used";
      if (kind === "deferred" || c?.isDeferred) {
        deferred += tokens;
        continue;
      }
      const name = typeof c?.name === "string" ? c.name.slice(0, 60) : "Other";
      const id = partId(c?.id, name, kind);
      if (!tokens && id !== "free") continue;
      parts.push({ id, name, tokens, kind: id === "free" ? "free" : id === "buffer" ? "buffer" : "used" });
    }
    // In use first, in Claude Code's order, then the reserve, then what's free.
    const rank = (p: ContextPart) => (p.kind === "used" ? 0 : p.kind === "buffer" ? 1 : 2);
    info.parts = parts.map((p, i) => [p, i] as const).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([p]) => p);
    if (deferred) info.deferred = deferred;
  }
  if (r?.isAutoCompactEnabled === false) info.compactAt = null;
  else if (num(r?.autoCompactThreshold) > 0) info.compactAt = num(r?.autoCompactThreshold);
  const mb = r?.messageBreakdown;
  if (mb) {
    info.messages = {
      you: num(mb.userMessageTokens),
      replies: num(mb.assistantMessageTokens),
      toolCalls: num(mb.toolCallTokens),
      toolResults: num(mb.toolResultTokens),
      attachments: num(mb.attachmentTokens),
      other: num(mb.redirectedContextTokens) + num(mb.unattributedTokens),
      byTool: top((mb.toolCallsByType ?? []).map((t) => ({ name: String(t?.name ?? ""), tokens: num(t?.callTokens) + num(t?.resultTokens) }))),
    };
  }
  if (Array.isArray(r?.memoryFiles)) {
    const memory = top(r.memoryFiles.map((m) => ({ name: shortPath(String(m?.path ?? "")), tokens: num(m?.tokens) })));
    if (memory.length) info.memory = memory;
  }
  if (Array.isArray(r?.mcpTools)) {
    const by = new Map<string, number>();
    for (const t of r.mcpTools) {
      if (t?.isLoaded === false) continue;
      const server = String(t?.serverName ?? "");
      by.set(server, (by.get(server) ?? 0) + num(t?.tokens));
    }
    const mcp = top([...by].map(([name, tokens]) => ({ name, tokens })));
    if (mcp.length) info.mcp = mcp;
  }
  const skills = top((r?.skills?.skillFrontmatter ?? []).map((s) => ({ name: String(s?.name ?? ""), tokens: num(s?.tokens) })));
  if (skills.length) info.skills = skills;
  return info;
}

// ---- Telling the agent ----

/** "124k", "1.2M", "850": tokens as people read them. */
export function tokensShort(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  if (n < 999_500) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

/** Room left before Claude Code compacts on its own, or before the window ends when it won't. */
function roomLeft(info: ContextInfo): { tokens: number; until: string } {
  const at = info.compactAt ?? info.max;
  return { tokens: Math.max(0, at - info.used), until: info.compactAt ? "it compacts" : "the window is full" };
}

/** How full the window is, in a few words: "window 62% full, about 70k left before it compacts". */
export function windowWords(info: ContextInfo): string {
  const left = roomLeft(info);
  return `window ${info.percent}% full, about ${tokensShort(left.tokens)} left before ${left.until}`;
}

/** Points the window has to fill before the HUD says so again, below WINDOW_FULL. */
const WINDOW_STEP = 5;
/** From here the HUD says it with every message. */
const WINDOW_FULL = 80;

/**
 * Whether the HUD says how full the window is now, under the machine's setting. Past half, it's
 * said when they come back and as it fills (`told`: what was last said, null when nothing was).
 */
export function wantsWindow(mode: ContextNoteMode, info: ContextInfo | null, told: number | null = null): info is ContextInfo {
  if (!info || mode === "off") return false;
  if (mode === "always") return true;
  return info.percent >= 50 && (told === null || info.percent >= WINDOW_FULL || info.percent - told >= WINDOW_STEP);
}

const PART_LABEL: Partial<Record<ContextPartId, string>> = { buffer: "Kept free for compacting", free: "Free" };

/** The context tool's answer: how full, what's taking the room, and what can be done about it. */
export function contextReport(info: ContextInfo): string {
  const left = roomLeft(info);
  const pct = (n: number) => `${Math.round((n / info.max) * 1000) / 10}%`;
  const names = (list: ContextItem[] | undefined) => (list?.length ? ` (${list.slice(0, 5).map((i) => `${i.name} ${tokensShort(i.tokens)}`).join(", ")})` : "");
  const lines = [
    `Context window: ${info.percent}% full, ${info.used.toLocaleString("en-US")} of ${info.max.toLocaleString("en-US")} tokens${info.model ? ` (${info.model})` : ""}.`,
    info.compactAt
      ? `Claude Code compacts on its own at about ${tokensShort(info.compactAt)}: ${tokensShort(left.tokens)} from now. Compacting swaps older messages for a summary.`
      : `Auto-compact is off: ${tokensShort(left.tokens)} left before the window is full.`,
  ];
  if (info.parts?.length) {
    lines.push("", "What's in it:");
    for (const p of info.parts) {
      let extra = "";
      if (p.id === "memory_files") extra = names(info.memory);
      else if (p.id === "mcp_tools") extra = names(info.mcp);
      else if (p.id === "skills") extra = names(info.skills);
      else if (p.id === "messages" && info.messages) {
        const m = info.messages;
        const bits = [
          ["the person's messages", m.you],
          ["your replies", m.replies],
          ["tool calls", m.toolCalls],
          ["tool results", m.toolResults],
          ["attachments", m.attachments],
        ]
          .filter(([, n]) => (n as number) > 0)
          .map(([what, n]) => `${what} ${tokensShort(n as number)}`);
        if (bits.length) extra = ` (${bits.join(", ")})`;
        if (m.byTool.length) extra += `. Heaviest tools: ${m.byTool.slice(0, 4).map((t) => `${t.name} ${tokensShort(t.tokens)}`).join(", ")}`;
      }
      lines.push(`- ${PART_LABEL[p.id] ?? p.name}: ${tokensShort(p.tokens)} (${pct(p.tokens)})${extra}`);
    }
  }
  if (info.deferred) lines.push(`Not loaded: ${tokensShort(info.deferred)} of tool details wait behind tool search and only count once loaded.`);
  lines.push("", "The person sees the same numbers in Resonant's context gauge. Long tool results and file reads fill it fastest; they can compact from the page, or you can suggest it.");
  return lines.join("\n");
}

let chain: Promise<unknown> = Promise.resolve();

async function readAll(): Promise<Record<string, ContextInfo>> {
  try {
    return JSON.parse(await fs.promises.readFile(file(), "utf8"));
  } catch {
    return {};
  }
}

export function rememberContext(sessionId: string, info: ContextInfo): Promise<void> {
  if (!SESSION_ID.test(sessionId)) return Promise.resolve();
  const step = async () => {
    const all = await readAll();
    delete all[sessionId];
    all[sessionId] = info;
    const keys = Object.keys(all);
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX_SESSIONS))) delete all[k];
    await fs.promises.mkdir(path.dirname(file()), { recursive: true });
    const tmp = `${file()}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    await fs.promises.writeFile(tmp, JSON.stringify(all));
    await fs.promises.rename(tmp, file());
  };
  const next = chain.then(step, step);
  chain = next.catch(() => {});
  return next;
}

export async function storedContext(sessionId: string): Promise<ContextInfo | null> {
  if (!SESSION_ID.test(sessionId)) return null;
  return (await readAll())[sessionId] ?? null;
}
