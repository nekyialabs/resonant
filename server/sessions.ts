import {
  archiveSession,
  getSessionInfo,
  getSessionMessages,
  getSubagentMessages,
  listSessions,
  listSubagents,
  renameSession,
  unarchiveSession,
} from "./sdk.js";
import type { SessionMessage } from "@anthropic-ai/claude-agent-sdk";
import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import { findTranscript, listTranscripts, subagentFiles } from "./transcripts.js";
import { readMeta } from "./agent-facts.js";
import { pins } from "./pins.js";
import { isNoResume } from "./clod-settings.js";
import { worktreeTag } from "./worktrees.js";
import type { RunnerRegistry } from "./runner.js";
import type { SessionSummary } from "./protocol.js";
import { forPage, withoutContextNotes } from "./hidden-notes.js";
import { gifsAsWords } from "./gif-ref.js";

// Claude Code keeps every session as a JSONL transcript under ~/.claude/projects.
// The Agent SDK reads those files for us; this module shapes them for the page.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isSessionId = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

export async function listAllSessions(registry: RunnerRegistry): Promise<SessionSummary[]> {
  const infos = await listSessions({ limit: 500, includeProgrammatic: true });
  const liveCutoff = Date.now() - config.liveWindowMinutes * 60_000;
  const pinned = pins();
  return infos
    .map((info) => {
      const runner = registry.get(info.sessionId);
      const closedHere = registry.closedAt.get(info.sessionId) ?? 0;
      return {
        sessionId: info.sessionId,
        title: info.customTitle || info.summary || gifsAsWords(withoutContextNotes(info.firstPrompt ?? "")).trim() || "Untitled session",
        cwd: info.cwd ?? null,
        gitBranch: info.gitBranch ?? null,
        lastModified: info.lastModified,
        createdAt: info.createdAt ?? null,
        live: Boolean(runner),
        status: runner?.status ?? null,
        maybeOpenElsewhere: !runner && info.lastModified > liveCutoff && info.lastModified > closedHere + 5_000,
        archived: Boolean(info.archived),
        ...(isNoResume(info.sessionId) ? { home: true } : {}),
        pinnedAt: pinned[info.sessionId] ?? null,
        ...worktreeField(info.cwd ?? runner?.cwd),
      };
    })
    .sort((a, b) => b.lastModified - a.lastModified);
}

function worktreeField(cwd: string | null | undefined) {
  const worktree = worktreeTag(cwd);
  return worktree ? { worktree } : {};
}

export async function sessionInfo(sessionId: string) {
  return getSessionInfo(sessionId);
}

/**
 * The last `limit` user/assistant messages of a session, oldest first, plus the messages
 * of the subagents those messages started. Claude Code keeps each subagent in its own
 * file, so the main history alone shows Agent calls with nothing under them.
 */
export async function sessionHistory(sessionId: string, cwd: string | undefined, limit = 300) {
  // Reading a big session takes seconds, and the same history is asked for again and again
  // (a reload, the phone and the computer, coming back to a conversation). Its files only
  // grow, so while none of them changed size the last answer still holds.
  const stamp = limit <= MAX_KEPT_LIMIT ? await historyStamp(sessionId, limit) : null;
  const kept = stamp ? historyKept.get(sessionId) : undefined;
  if (kept && kept.stamp === stamp) {
    historyKept.delete(sessionId);
    historyKept.set(sessionId, kept);
    return kept.history;
  }
  const history = await readHistory(sessionId, cwd, limit);
  if (stamp) {
    historyKept.delete(sessionId);
    historyKept.set(sessionId, { stamp, history });
    while (historyKept.size > MAX_KEPT_HISTORIES) historyKept.delete(historyKept.keys().next().value!);
  }
  return history;
}

const historyKept = new Map<string, { stamp: string; history: Awaited<ReturnType<typeof readHistory>> }>();
const MAX_KEPT_HISTORIES = 4;
/** A whole conversation asked for at once (an export) isn't kept. */
const MAX_KEPT_LIMIT = 2000;

/** The sizes of a session's files, and how much of it was asked for. Null when it can't be found. */
async function historyStamp(sessionId: string, limit: number): Promise<string | null> {
  const transcript = await findTranscript(sessionId);
  if (!transcript) return null;
  const subs = await subagentFiles(transcript);
  const sizes = await Promise.all(subs.map((f) => fs.promises.stat(f).then((st) => `${path.basename(f)}=${st.size}`, () => "")));
  return `${limit}|${transcript.size}|${sizes.join(",")}`;
}

async function readHistory(sessionId: string, cwd: string | undefined, limit: number) {
  const all = await getSessionMessages(sessionId, { dir: cwd });
  // The hidden lines on the person's messages are for the agent, not the page (hidden-notes.ts).
  const messages = all.slice(-limit).map(forPage);
  const subagents = await subagentHistory(sessionId, cwd, messages).catch(() => []);
  return { total: all.length, messages, subagents };
}

/**
 * The `limit` messages before message number `end` (counted from the first, oldest), with the
 * subagents they started: an earlier page of the message feed. from: where this page starts.
 */
export async function sessionHistoryBefore(sessionId: string, cwd: string | undefined, end: number, limit: number) {
  const all = await getSessionMessages(sessionId, { dir: cwd });
  const stop = Math.max(0, Math.min(end, all.length));
  const from = Math.max(0, stop - limit);
  const messages = all.slice(from, stop).map(forPage);
  const subagents = await subagentHistory(sessionId, cwd, messages).catch(() => []);
  return { total: all.length, from, messages, subagents };
}

/**
 * One subagent's messages, read from its own file, each with parent_tool_use_id naming the
 * Agent call that started it. For an agent still working in the background: its steps so far.
 */
export async function agentSteps(sessionId: string, cwd: string | undefined, agentId: string, toolUseId: string): Promise<SessionMessage[]> {
  const list = await getSubagentMessages(sessionId, agentId, { dir: cwd });
  return list.slice(-MAX_SUBAGENT_MESSAGES).map((m) => (m.parent_tool_use_id ? m : { ...m, parent_tool_use_id: toolUseId }));
}

const AGENT_TOOLS = new Set(["Agent", "Task"]);
/** Enough for a long session with many agents, without sending megabytes on open. */
const MAX_SUBAGENT_MESSAGES = 4000;

/**
 * Subagent messages whose Agent call is in `main` (or in another subagent shown here),
 * each with parent_tool_use_id naming that call, ordered so a parent comes before the
 * agents it started.
 */
export async function subagentHistory(sessionId: string, cwd: string | undefined, main: SessionMessage[]): Promise<SessionMessage[]> {
  const ids = await listSubagents(sessionId, { dir: cwd });
  if (!ids.length) return [];
  // A long session can have hundreds of subagents, most started long before the messages shown.
  // Each one's sidecar says which call started it, so only those under a shown call are read.
  // One without a sidecar (older transcripts) is read and matched as before.
  const transcript = await findTranscript(sessionId);
  const folder = transcript && path.join(path.dirname(transcript.file), sessionId, "subagents");
  const starters = await Promise.all(
    ids.map(async (id) => {
      const meta = folder ? await readMeta(path.join(folder, `agent-${id}.meta.json`)) : null;
      return typeof meta?.toolUseId === "string" ? meta.toolUseId : null;
    }),
  );
  const read = (id: string) => getSubagentMessages(sessionId, id, { dir: cwd }).catch(() => [] as SessionMessage[]);

  // Agent calls by id, and by prompt: transcripts written before Claude Code saved which
  // call started each subagent can only be matched on the prompt it was given.
  const known = new Set<string>();
  const byPrompt = new Map<string, string>();
  const noteCalls = (list: SessionMessage[]) => {
    for (const call of agentCalls(list)) {
      known.add(call.id);
      if (call.prompt && !byPrompt.has(call.prompt)) byPrompt.set(call.prompt, call.id);
    }
  };
  noteCalls(main);

  type Pending = { id: string; starter: string | null; list: SessionMessage[] | null; parent: string | null };
  const pending: Pending[] = ids.map((id, i) => ({ id, starter: starters[i], list: null, parent: starters[i] }));
  const load = async (p: Pending) => {
    p.list = await read(p.id);
    p.parent = p.list.find((m) => m.parent_tool_use_id)?.parent_tool_use_id ?? p.starter;
  };
  await Promise.all(pending.filter((p) => !p.starter).map(load));

  const out: SessionMessage[] = [];
  // Place agents whose parent call is already known; repeat for agents they started.
  let placed = true;
  while (placed && pending.length) {
    placed = false;
    // Agents known by their sidecar, whose call is now shown: read them.
    await Promise.all(pending.filter((p) => !p.list && p.starter && known.has(p.starter)).map(load));
    for (let i = 0; i < pending.length; i++) {
      const p = pending[i];
      if (!p.list) continue;
      if (!p.list.length) {
        pending.splice(i--, 1);
        continue;
      }
      const parent = p.parent ?? byPrompt.get(firstPrompt(p.list)) ?? null;
      if (!parent || !known.has(parent)) continue;
      pending.splice(i--, 1);
      placed = true;
      if (out.length + p.list.length > MAX_SUBAGENT_MESSAGES) continue;
      for (const m of p.list) out.push(m.parent_tool_use_id ? m : { ...m, parent_tool_use_id: parent });
      noteCalls(p.list);
    }
  }
  return out;
}

function agentCalls(list: SessionMessage[]): { id: string; prompt: string }[] {
  const out: { id: string; prompt: string }[] = [];
  for (const m of list) {
    if (m.type !== "assistant") continue;
    const content = (m.message as { content?: unknown })?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content as { type?: string; id?: string; name?: string; input?: { prompt?: unknown } }[]) {
      if (block?.type === "tool_use" && block.id && AGENT_TOOLS.has(block.name ?? "")) {
        out.push({ id: block.id, prompt: typeof block.input?.prompt === "string" ? block.input.prompt.trim() : "" });
      }
    }
  }
  return out;
}

/** The text of a subagent's first message: the prompt its Agent call gave it. */
function firstPrompt(list: SessionMessage[]): string {
  const first = list.find((m) => m.type === "user");
  const content = (first?.message as { content?: unknown })?.content;
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    return (content as { type?: string; text?: string }[])
      .filter((b) => b?.type === "text" && typeof b.text === "string")
      .map((b) => b.text)
      .join("\n")
      .trim();
  }
  return "";
}

/** Settle (archive) or unsettle a session. Claude Code's own /resume list follows this too. */
export async function setArchived(sessionId: string, archived: boolean) {
  const info = await getSessionInfo(sessionId);
  if (!info) throw new Error("Session not found");
  if (archived) await archiveSession(sessionId, { dir: info.cwd });
  else await unarchiveSession(sessionId, { dir: info.cwd });
}

/** Longest title kept; Claude Code's own titles are much shorter. */
export const MAX_TITLE = 200;

/**
 * Give a session its own title, as /rename does in the terminal. Claude Code keeps the last
 * custom title it finds in the transcript, so the terminal sees the new name too.
 */
export async function setTitle(sessionId: string, title: string) {
  const clean = title.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE);
  if (!clean) throw new Error("A title can't be empty");
  const info = await getSessionInfo(sessionId);
  if (!info) throw new Error("Session not found");
  // Renaming appends a line to the transcript. Put its modified time back, so a rename
  // doesn't move the session to the top or make it look open in a terminal.
  const file = (await listTranscripts()).find((t) => t.sessionId === sessionId);
  await renameSession(sessionId, clean, { dir: info.cwd });
  if (file) await fs.promises.utimes(file.file, new Date(), new Date(file.mtimeMs)).catch(() => {});
  return clean;
}
