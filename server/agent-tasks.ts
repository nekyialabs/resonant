// Live state of a session's subagents, from Claude Code's task events (task_started,
// task_progress, task_updated, task_notification). The runner keeps one per session and sends
// the list to pages whenever it changes, so a page opened later still sees agents that were
// started in an earlier turn and are still working in the background.

export interface AgentTask {
  /** Claude Code's task id (also the agent's id). */
  taskId: string;
  /** The Agent call that started it, when Claude Code says. */
  toolUseId: string | null;
  description: string;
  /** "Explore", "general-purpose", a custom agent's name. */
  type: string | null;
  background: boolean;
  status: "running" | "completed" | "failed" | "stopped";
  /** ms since 1970. */
  startedAt: number;
  endedAt: number | null;
  tokens: number;
  tools: number;
  /** The tool it used last, while it runs. */
  lastTool: string | null;
  /** Claude Code's one-line progress summary, when it writes one. */
  summary: string | null;
  /** The task of the agent that started this one, if it was another agent. */
  parentTaskId: string | null;
}

/** How long a finished agent stays in the list, so a page that reconnects still sees it end. */
const KEEP_ENDED_MS = 10 * 60_000;

interface TaskEvent {
  type?: string;
  subtype?: string;
  task_id?: string;
  tool_use_id?: string;
  task_type?: string;
  description?: string;
  subagent_type?: string;
  is_backgrounded?: boolean;
  parent_task_id?: string;
  skip_transcript?: boolean;
  ambient?: boolean;
  status?: string;
  usage?: { total_tokens?: number; tool_uses?: number; duration_ms?: number };
  last_tool_name?: string;
  summary?: string;
  patch?: { status?: string; description?: string; end_time?: number; is_backgrounded?: boolean };
}

export class AgentTasks {
  private tasks = new Map<string, AgentTask>();

  /** Take one SDK message. Returns true if the list changed. */
  note(message: unknown, now = Date.now()): boolean {
    const m = message as TaskEvent;
    if (m?.type !== "system" || typeof m.task_id !== "string") return false;
    const known = this.tasks.get(m.task_id);
    switch (m.subtype) {
      case "task_started": {
        // Only subagents: shells, monitors and housekeeping tasks have their own rows elsewhere.
        if (m.skip_transcript || m.ambient) return false;
        if (m.task_type !== "local_agent" && !m.subagent_type) return false;
        this.prune(now);
        this.tasks.set(m.task_id, {
          taskId: m.task_id,
          toolUseId: m.tool_use_id ?? known?.toolUseId ?? null,
          description: m.description || known?.description || "Subagent",
          type: m.subagent_type ?? known?.type ?? null,
          background: Boolean(m.is_backgrounded),
          status: "running",
          startedAt: known?.status === "running" ? known.startedAt : now,
          endedAt: null,
          tokens: known?.tokens ?? 0,
          tools: known?.tools ?? 0,
          lastTool: null,
          summary: null,
          parentTaskId: m.parent_task_id ?? null,
        });
        return true;
      }
      case "task_progress": {
        if (!known) return false;
        if (m.usage) {
          if (typeof m.usage.total_tokens === "number") known.tokens = m.usage.total_tokens;
          if (typeof m.usage.tool_uses === "number") known.tools = m.usage.tool_uses;
        }
        if (m.last_tool_name) known.lastTool = m.last_tool_name;
        if (m.summary) known.summary = m.summary;
        return true;
      }
      case "task_updated": {
        if (!known || !m.patch) return false;
        if (m.patch.is_backgrounded !== undefined) known.background = m.patch.is_backgrounded;
        if (m.patch.description) known.description = m.patch.description;
        const s = m.patch.status;
        if (s === "completed" || s === "failed") this.end(known, s, m.patch.end_time ?? now);
        else if (s === "killed") this.end(known, "stopped", m.patch.end_time ?? now);
        return true;
      }
      case "task_notification": {
        if (!known) return false;
        if (m.usage) {
          if (typeof m.usage.total_tokens === "number") known.tokens = m.usage.total_tokens;
          if (typeof m.usage.tool_uses === "number") known.tools = m.usage.tool_uses;
        }
        const s = m.status === "failed" || m.status === "stopped" ? m.status : "completed";
        this.end(known, s, now);
        return true;
      }
    }
    return false;
  }

  /** Claude Code's process ended: nothing it started can still be running. */
  stopAll(now = Date.now()): boolean {
    let changed = false;
    for (const t of this.tasks.values()) if (t.status === "running") (this.end(t, "stopped", now), (changed = true));
    return changed;
  }

  get running(): AgentTask[] {
    return this.list().filter((t) => t.status === "running");
  }

  has(taskId: string): boolean {
    return this.tasks.has(taskId);
  }

  list(): AgentTask[] {
    return [...this.tasks.values()].map((t) => ({ ...t }));
  }

  private end(t: AgentTask, status: AgentTask["status"], at: number): void {
    if (t.status !== "running") return;
    t.status = status;
    t.endedAt = at;
    t.lastTool = null;
  }

  private prune(now: number): void {
    for (const [id, t] of this.tasks) if (t.endedAt && now - t.endedAt > KEEP_ENDED_MS) this.tasks.delete(id);
  }
}
