// Subagents in the page: what an Agent call's row shows (which agent, model, how it's doing,
// what it reported), from three sources. The call itself and its nested steps come from the
// transcript; what Claude Code saved about it (type, model, report, tokens) comes with the
// history as AgentFacts; and while Resonant runs the session, live task events come as AgentTask.

import { createContext, useContext } from "react";
import type { AgentFacts, AgentTask } from "./api";
import type { Item, ToolItem } from "./transcript";

export type { AgentFacts, AgentTask };

export const AGENT_TOOLS = new Set(["Agent", "Task"]);

export function isAgentCall(item: Item): item is ToolItem {
  return item.kind === "tool" && AGENT_TOOLS.has(item.name);
}

/** The tool result a background agent's call gets at once: not its report. */
export function isLaunchNote(text: string): boolean {
  return /^Async agent launched/i.test(text.trim());
}

/** Facts from the SDK's tool_use_result on a live Agent result (the same shape Claude Code saves). */
export function factsFromToolResult(toolUseId: string, r: unknown): Partial<AgentFacts> | null {
  if (!r || typeof r !== "object") return null;
  const v = r as Record<string, unknown>;
  if (typeof v.agentId !== "string") return null;
  const out: Partial<AgentFacts> = { toolUseId, agentId: v.agentId };
  if (typeof v.agentType === "string") out.type = v.agentType;
  if (typeof v.resolvedModel === "string") out.model = v.resolvedModel;
  if (v.status === "async_launched" || v.isAsync) return { ...out, background: true };
  if (v.status === "completed") out.status = "completed";
  if (typeof v.totalTokens === "number") out.tokens = v.totalTokens;
  if (typeof v.totalToolUseCount === "number") out.tools = v.totalToolUseCount;
  if (typeof v.totalDurationMs === "number") out.durationMs = v.totalDurationMs;
  return out;
}

export type AgentState = "running" | "done" | "failed" | "stopped";

/** Everything an agent row shows, worked out once. */
export interface AgentView {
  description: string;
  /** "Explore", "security-reviewer". */
  type: string | null;
  /** "haiku", "sonnet", "opus". */
  model: string | null;
  background: boolean;
  state: AgentState;
  /** ms since 1970, while it runs (for the clock). */
  startedAt: number | null;
  durationMs: number | null;
  tools: number;
  tokens: number | null;
  /** What it reported, as Markdown; null while it works. */
  report: string | null;
  /** What it's doing right now, while it runs. */
  now: string | null;
  task: AgentTask | null;
}

/** busy: the session is working now (an Agent call with no answer yet can only be running then). */
export function agentView(tool: ToolItem, task: AgentTask | null, busy = true): AgentView {
  const f = tool.facts ?? null;
  const input = tool.input;
  const launch = tool.result && isLaunchNote(tool.result.text);
  const background = Boolean(f?.background || task?.background || launch || input.run_in_background === true);
  const steps = tool.children.filter((c) => c.kind === "tool").length;

  let state: AgentState;
  if (task) state = task.status === "running" ? "running" : task.status === "completed" ? "done" : task.status;
  else if (f?.status) state = f.status === "completed" ? "done" : f.status;
  else if (tool.result?.isError) state = "failed";
  else if (tool.result && !launch) state = "done";
  // A background agent with no word yet: running if this page saw it start, else we can't
  // tell (an old session whose agent never reported back), so don't claim it's still going.
  else if (launch) state = "done";
  else state = busy ? "running" : "stopped";

  // The report: a foreground agent's tool result, a background one's notification, or else
  // the last thing it wrote.
  let report: string | null = f?.report ?? null;
  if (!report && tool.result && !launch && !tool.result.isError) report = tool.result.text.trim() || null;
  if (!report && state !== "running") {
    const last = tool.children[tool.children.length - 1];
    if (last?.kind === "assistant") report = last.text;
  }

  const startedAt = task?.startedAt ?? null;
  let durationMs = f?.durationMs ?? null;
  if (task?.endedAt) durationMs = task.endedAt - task.startedAt;
  return {
    description: String(input.description ?? "") || task?.description || "Subagent",
    type: (typeof input.subagent_type === "string" && input.subagent_type) || task?.type || f?.type || null,
    model: shortModel((typeof input.model === "string" && input.model) || f?.model || null),
    background,
    state,
    startedAt,
    durationMs: durationMs || null,
    tools: Math.max(steps, task?.tools ?? 0, f?.tools ?? 0),
    tokens: task?.tokens || f?.tokens || null,
    report,
    now: state === "running" ? nowLine(tool, task) : null,
    task,
  };
}

/** "haiku" from "claude-haiku-5-5" or "haiku". */
export function shortModel(id: string | null): string | null {
  if (!id) return null;
  return /(opus|sonnet|haiku|fable)/i.exec(id)?.[1].toLowerCase() ?? id;
}

/** The newest step it streamed, or else what Claude Code's progress events say. */
function nowLine(tool: ToolItem, task: AgentTask | null): string | null {
  if (task?.summary) return task.summary;
  for (let i = tool.children.length - 1; i >= 0; i--) {
    const c = tool.children[i];
    if (c.kind === "tool") return `${c.result ? "Used" : "Using"} ${c.name}${summaryOf(c)}`;
    if (c.kind === "thinking") return "Thinking";
  }
  if (task?.lastTool) return `Using ${task.lastTool}`;
  return null;
}

function summaryOf(c: ToolItem): string {
  const i = c.input;
  const s = typeof i.file_path === "string" ? i.file_path.split(/[\\/]/).slice(-2).join("/") : typeof i.command === "string" ? i.command.split("\n")[0] : typeof i.pattern === "string" ? i.pattern : "";
  return s ? ` ${s.length > 60 ? s.slice(0, 60) + "…" : s}` : "";
}

/** "38 s", "1:34", "1 h 02". */
export function clock(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}:${String(s % 60).padStart(2, "0")}`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}`;
}

/** "41k tokens". */
export function tokens(n: number): string {
  return n >= 1000 ? `${Math.round(n / 1000)}k tokens` : `${n} tokens`;
}

/** What the session page shares with agent rows. */
export interface AgentsContext {
  /** Live tasks by the Agent call's tool_use id. */
  byTool: Map<string, AgentTask>;
  /** The session is working now. */
  busy: boolean;
  /** Read an agent's steps so far from its file (for a background agent whose steps don't stream). */
  loadSteps(toolUseId: string): Promise<void>;
  stop(taskId: string): void;
}

const Ctx = createContext<AgentsContext | null>(null);
export const AgentsProvider = Ctx.Provider;
export function useAgents(): AgentsContext | null {
  return useContext(Ctx);
}

/** Open an agent's row and bring it into view (the strip's View). */
export const OPEN_AGENT_EVENT = "clod:open-agent";
export function openAgent(toolUseId: string): void {
  window.dispatchEvent(new CustomEvent(OPEN_AGENT_EVENT, { detail: toolUseId }));
}

/** Show an agent in the side panel's Agents tab. */
export const PANEL_AGENT_EVENT = "clod:panel-agent";
export function openAgentInPanel(toolUseId: string): void {
  window.dispatchEvent(new CustomEvent(PANEL_AGENT_EVENT, { detail: toolUseId }));
}
