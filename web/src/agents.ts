// Subagents in the page: what an Agent call's row shows (which agent, model, how it's doing,
// what it reported), from three sources. The call itself and its nested steps come from the
// transcript; what Claude Code saved about it (type, model, report, tokens) comes with the
// history as AgentFacts; and while Resonant runs the session, live task events come as AgentTask.

import { createContext, useContext } from "react";
import type { AgentTask } from "./api";

export type { AgentFacts, AgentTask } from "./api";
// Reading an agent's state is shared with the server's message feed.
export * from "../../server/agent-view";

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
