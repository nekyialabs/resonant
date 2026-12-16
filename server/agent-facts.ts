import fs from "node:fs";
import { findTranscript, subagentFiles } from "./transcripts.js";
import { holdsAny, transcriptEvents } from "./transcript-events.js";
import { parseNotification } from "./task-notification.js";

// What the saved transcript knows about each subagent that the Agent SDK's history leaves out:
// which agent it was, the model, whether it ran in the background, how it ended, what it
// reported, and what it cost in tokens, tools and time.
//
// Claude Code keeps these in three places: the Agent call's tool result (toolUseResult), the
// <task-notification> it queues when a background agent finishes, and a sidecar next to each
// subagent transcript (subagents/agent-<id>.meta.json).

export interface AgentFacts {
  /** The Agent call's tool_use id. */
  toolUseId: string;
  /** Claude Code's id for the agent (the task id of its task_* events). */
  agentId?: string;
  /** The agent's type: "Explore", "general-purpose", a custom agent's name. */
  type?: string;
  /** The model it ran on: a full id ("claude-haiku-5-5") or an alias ("haiku"). */
  model?: string;
  /** Started in the background: the call came back at once and the report came later. */
  background?: boolean;
  status?: "completed" | "failed" | "stopped";
  /** What it reported back, as Markdown. */
  report?: string;
  tokens?: number;
  tools?: number;
  durationMs?: number;
  /** When a background agent reported back (ISO time), to place the line saying so. */
  backAt?: string;
}

const NOTIFICATION = /<task-notification>[\s\S]*?<\/task-notification>/;

type Notice = NonNullable<ReturnType<typeof parseNotification>>;
type AgentEvent = { kind: "result"; id: string; result: Record<string, any> } | { kind: "notice"; notice: Notice; at: string | null };

// The lines that matter: an Agent call's result (it names the agent) and a finished agent's notice.
const agentEvents = transcriptEvents<AgentEvent>({
  context: () => undefined,
  mayMatch: (line) => holdsAny(line, ['"agentId"', "<task-notification>"]),
  extract: (entry, push) => {
    const result = entry.toolUseResult;
    if (entry.type === "user" && result && typeof result === "object" && typeof result.agentId === "string") {
      const id = toolResultId(entry);
      if (id) push({ kind: "result", id, result });
    }
    const text = notificationText(entry);
    const notice = text ? parseNotification(text) : null;
    if (notice) push({ kind: "notice", notice, at: typeof entry.timestamp === "string" ? entry.timestamp : null });
  },
});

/** Facts for every Agent call in a session that has any, keyed by tool_use id. */
export async function agentFacts(sessionId: string): Promise<AgentFacts[]> {
  const transcript = await findTranscript(sessionId);
  if (!transcript) return [];
  const facts = new Map<string, AgentFacts>();
  const get = (id: string) => {
    let f = facts.get(id);
    if (!f) facts.set(id, (f = { toolUseId: id }));
    return f;
  };
  // A finished agent can notify more than once (it was resumed); the same notice is also
  // written as a queue entry and an attachment. Keep the first time and the last report.
  for (const event of await agentEvents(transcript.file)) {
    if (event.kind === "result") {
      fromToolResult(get(event.id), event.result);
      continue;
    }
    const n = event.notice;
    if (!n.toolUseId) continue;
    const f = get(n.toolUseId);
    f.background = true;
    if (n.status) f.status = n.status;
    if (n.report) f.report = n.report;
    if (n.tokens !== undefined) f.tokens = n.tokens;
    if (n.tools !== undefined) f.tools = n.tools;
    if (n.durationMs !== undefined) f.durationMs = n.durationMs;
    if (event.at && (!f.backAt || event.at < f.backAt)) f.backAt = event.at;
  }
  for (const file of await subagentFiles(transcript)) {
    const meta = await readMeta(file.replace(/\.jsonl$/, ".meta.json"));
    if (!meta || typeof meta.toolUseId !== "string") continue;
    const f = get(meta.toolUseId);
    f.agentId ??= file.match(/agent-([^/\\]+)\.jsonl$/)?.[1];
    if (typeof meta.agentType === "string") f.type ??= meta.agentType;
    if (typeof meta.model === "string") f.model ??= meta.model;
    if (meta.requestShape === "background") f.background = true;
  }
  return [...facts.values()];
}

function fromToolResult(f: AgentFacts, r: Record<string, any>): void {
  f.agentId = r.agentId;
  if (typeof r.agentType === "string") f.type = r.agentType;
  if (typeof r.resolvedModel === "string") f.model = r.resolvedModel;
  if (r.status === "async_launched" || r.isAsync) {
    f.background = true;
    return;
  }
  if (r.status === "completed") f.status ??= "completed";
  if (typeof r.totalTokens === "number") f.tokens = r.totalTokens;
  if (typeof r.totalToolUseCount === "number") f.tools = r.totalToolUseCount;
  if (typeof r.totalDurationMs === "number") f.durationMs = r.totalDurationMs;
  if (Array.isArray(r.content)) {
    const text = r.content
      .filter((b: any) => b?.type === "text" && typeof b.text === "string")
      .map((b: any) => b.text)
      .join("\n\n")
      .trim();
    if (text) f.report = text;
  }
}

function toolResultId(entry: any): string | null {
  const content = entry.message?.content;
  if (!Array.isArray(content)) return null;
  const block = content.find((b: any) => b?.type === "tool_result" && typeof b.tool_use_id === "string");
  return block?.tool_use_id ?? null;
}

/** The notice text, wherever this line keeps it: a user line, a queued command, a queue entry. */
function notificationText(entry: any): string | null {
  const candidates: unknown[] = [];
  if (entry.type === "user") {
    const c = entry.message?.content;
    if (typeof c === "string") candidates.push(c);
    else if (Array.isArray(c)) for (const b of c) if (b?.type === "text") candidates.push(b.text);
  }
  if (entry.type === "attachment") candidates.push(entry.attachment?.prompt);
  if (entry.type === "queue-operation" && entry.operation === "enqueue") candidates.push(entry.content);
  for (const c of candidates) {
    if (typeof c !== "string" || !c.includes("<task-notification>")) continue;
    const m = NOTIFICATION.exec(c);
    if (m) return m[0];
  }
  return null;
}

// A subagent's sidecar is written when it starts and says which call started it. A session can
// have hundreds of subagents, so each sidecar is read once and kept.
const metaKept = new Map<string, Record<string, unknown>>();
const MAX_META = 5000;

export async function readMeta(file: string): Promise<Record<string, unknown> | null> {
  const kept = metaKept.get(file);
  if (kept) return kept;
  try {
    const v = JSON.parse(await fs.promises.readFile(file, "utf8"));
    if (!v || typeof v !== "object") return null;
    if (typeof v.toolUseId === "string") {
      if (metaKept.size >= MAX_META) metaKept.delete(metaKept.keys().next().value!);
      metaKept.set(file, v);
    }
    return v;
  } catch {
    return null;
  }
}
