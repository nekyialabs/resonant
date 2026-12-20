import type { Express } from "express";
import { requireAuth } from "./auth.js";
import { agentFacts } from "./agent-facts.js";
import { FEED_VERSION, toRows, type FeedRow } from "./feed.js";
import type { Hub } from "./hub.js";
import type { Backdrop } from "./protocol.js";
import { sessionReactions } from "./reactions.js";
import { isSessionId, sessionHistory, sessionHistoryBefore, sessionInfo } from "./sessions.js";
import { Transcript } from "./transcript-items.js";

// The message feed's history (feed.ts), for an app that draws rows rather than reading Claude
// Code's messages itself. Live changes come on the socket (subscribe with feed: 1).
//
//   GET /api/sessions/:id/feed                 the newest page
//   GET /api/sessions/:id/feed?before=<from>   the page before one already shown (its `from`)
//       &limit=<n>                             messages read for a page: 300 unless asked, 2000 at most

export interface FeedPage {
  v: typeof FEED_VERSION;
  sessionId: string;
  rows: FeedRow[];
  /** Where this page starts, counted in Claude Code's saved messages: pass it as `before` for the page above. */
  from: number;
  /** How many saved messages the conversation has. */
  total: number;
  /** There are earlier pages. */
  more: boolean;
  /** The session is working now. */
  busy: boolean;
  /** The folder it works in, when known. */
  cwd: string | null;
  /** The conversation's background picture, served at /backdrops/<file> under the API base. */
  backdrop: Backdrop | null;
  /** Reactions on its messages, by message uuid (a row's uuid). */
  reactions: Awaited<ReturnType<typeof sessionReactions>>;
}

export const FEED_LIMIT = 300;
const MAX_LIMIT = 2000;

export function registerFeed(app: Express, hub: Hub): void {
  app.get("/api/sessions/:id/feed", requireAuth, async (req, res, next) => {
    try {
      const id = String(req.params.id);
      if (!isSessionId(id)) return void res.status(404).json({ error: "Unknown session" });
      const asked = Number(req.query.limit);
      const limit = Number.isInteger(asked) && asked > 0 ? Math.min(asked, MAX_LIMIT) : FEED_LIMIT;
      const before = req.query.before === undefined ? null : Number(req.query.before);
      if (before !== null && !(Number.isInteger(before) && before >= 0)) return void res.status(400).json({ error: "before must be a page's from." });
      const info = await sessionInfo(id);
      if (!info) return void res.status(404).json({ error: "Unknown session" });
      res.json(await feedPage(hub, id, info.cwd, limit, before));
    } catch (err) {
      next(err);
    }
  });
}

export async function feedPage(hub: Hub, sessionId: string, cwd: string | undefined, limit: number, before: number | null): Promise<FeedPage> {
  const newest = before === null;
  const [history, agents, reactions] = await Promise.all([
    newest
      ? sessionHistory(sessionId, cwd, limit).then((h) => ({ ...h, from: h.total - h.messages.length }))
      : sessionHistoryBefore(sessionId, cwd, before, limit),
    agentFacts(sessionId).catch(() => []),
    sessionReactions(sessionId).catch(() => ({})),
  ]);
  const t = new Transcript();
  // What Claude Code saved about each agent; first, so "reported back" lines land in place.
  t.setAgentFacts(agents);
  for (const m of history.messages) t.add(m, false);
  for (const m of history.subagents) t.add(m, false);
  // Agents that reported back after the newest message; on an earlier page, they belong to a later one.
  if (newest) t.flushAgentBacks();

  const runner = hub.registry.get(sessionId);
  const busy = Boolean(runner && runner.status !== "idle");
  const asks = new Map<string, string>();
  for (const p of runner?.permissions.values() ?? []) if (p.request.toolUseId) asks.set(p.request.toolUseId, p.request.requestId);
  const rows = toRows(t.items, { busy, asks, scope: `h${history.from}` });
  return {
    v: FEED_VERSION,
    sessionId,
    rows,
    from: history.from,
    total: history.total,
    more: history.from > 0,
    busy,
    cwd: cwd ?? null,
    backdrop: hub.backdrops.get(sessionId),
    reactions,
  };
}
