import { createContext, useContext } from "react";
import type { MachineInfo } from "./api";

// What the agent you talk to is called. Each machine names its own in Settings › General
// ("Sage", "Wren"); until then it's "Claude". Only the agent's own name changes: Claude Code,
// model names and docs keep theirs.

export const DEFAULT_AGENT = "Claude";

/** The agent's name on one machine. */
export function agentNameOf(machines: readonly MachineInfo[], machine: string | null | undefined): string {
  return machines.find((m) => m.id === machine)?.agentName || DEFAULT_AGENT;
}

/** Every machine's agent at once, for what isn't about one machine: "Sage", or "Sage or Wren". */
export function agentNamesOf(machines: readonly MachineInfo[]): string {
  const names = [...new Set(machines.map((m) => m.agentName || DEFAULT_AGENT))];
  if (names.length <= 1) return names[0] ?? DEFAULT_AGENT;
  return `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
}

// Renaming the agent (from Settings or Home) asks the machine list to load again, so the new
// name shows everywhere at once instead of at the next 30-second check.
const RENAMED = "clod:agent-renamed";
export const agentRenamed = () => window.dispatchEvent(new Event(RENAMED));
export function onAgentRenamed(fn: () => void): () => void {
  window.addEventListener(RENAMED, fn);
  return () => window.removeEventListener(RENAMED, fn);
}

/** The agent's name for whatever is on the page now: a session, Home, a Settings section. */
export const AgentNameContext = createContext<string>(DEFAULT_AGENT);

export const useAgentName = () => useContext(AgentNameContext);

/** A sentence written with "Claude" in it, with the agent's name instead. "Claude Code" stays. */
export const withAgent = (text: string, agent: string): string => (agent === DEFAULT_AGENT ? text : text.replace(/\bClaude\b(?! Code)/g, agent));
