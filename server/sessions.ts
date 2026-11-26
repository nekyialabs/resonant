import { archiveSession, getSessionInfo, getSessionMessages, listSessions, unarchiveSession } from "@anthropic-ai/claude-agent-sdk";
import { config } from "./config.js";
import type { RunnerRegistry } from "./runner.js";
import type { SessionSummary } from "./protocol.js";

// Claude Code keeps every session as a JSONL transcript under ~/.claude/projects.
// The Agent SDK reads those files for us; this module shapes them for the page.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isSessionId = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

export async function listAllSessions(registry: RunnerRegistry): Promise<SessionSummary[]> {
  const infos = await listSessions({ limit: 500, includeProgrammatic: true });
  const liveCutoff = Date.now() - config.liveWindowMinutes * 60_000;
  return infos
    .map((info) => {
      const runner = registry.get(info.sessionId);
      const closedHere = registry.closedAt.get(info.sessionId) ?? 0;
      return {
        sessionId: info.sessionId,
        title: info.customTitle || info.summary || info.firstPrompt || "Untitled session",
        cwd: info.cwd ?? null,
        gitBranch: info.gitBranch ?? null,
        lastModified: info.lastModified,
        createdAt: info.createdAt ?? null,
        live: Boolean(runner),
        status: runner?.status ?? null,
        maybeOpenElsewhere: !runner && info.lastModified > liveCutoff && info.lastModified > closedHere + 5_000,
        archived: Boolean(info.archived),
      };
    })
    .sort((a, b) => b.lastModified - a.lastModified);
}

export async function sessionInfo(sessionId: string) {
  return getSessionInfo(sessionId);
}

/** The last `limit` user/assistant messages of a session, oldest first. */
export async function sessionHistory(sessionId: string, cwd: string | undefined, limit = 300) {
  const all = await getSessionMessages(sessionId, { dir: cwd });
  return { total: all.length, messages: all.slice(-limit) };
}

/** Settle (archive) or unsettle a session. Claude Code's own /resume list follows this too. */
export async function setArchived(sessionId: string, archived: boolean) {
  const info = await getSessionInfo(sessionId);
  if (!info) throw new Error("Session not found");
  if (archived) await archiveSession(sessionId, { dir: info.cwd });
  else await unarchiveSession(sessionId, { dir: info.cwd });
}
