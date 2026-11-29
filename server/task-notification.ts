// The <task-notification> Claude Code queues when a background task (a subagent, a shell)
// finishes. Shared by the server (saved transcripts) and the page (live messages): no Node imports.

export interface ParsedNotification {
  taskId?: string;
  toolUseId?: string;
  status?: "completed" | "failed" | "stopped";
  summary?: string;
  report?: string;
  tokens?: number;
  tools?: number;
  durationMs?: number;
}

/** Reads a <task-notification> block. */
export function parseNotification(text: string): ParsedNotification | null {
  if (!text.includes("<task-notification>")) return null;
  const tag = (name: string) => {
    const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text);
    return m ? m[1].trim() : undefined;
  };
  const num = (name: string) => {
    const v = tag(name);
    return v !== undefined && /^\d+$/.test(v) ? Number(v) : undefined;
  };
  const status = tag("status");
  const report = tag("result");
  return {
    taskId: tag("task-id"),
    toolUseId: tag("tool-use-id"),
    status: status === "completed" || status === "failed" || status === "stopped" ? status : undefined,
    summary: tag("summary"),
    // Some hosts hand the report over another way and only say so here.
    report: report && !/^This agent's report was delivered/.test(report) ? report : undefined,
    tokens: num("subagent_tokens") ?? num("total_tokens"),
    tools: num("tool_uses"),
    durationMs: num("duration_ms"),
  };
}

