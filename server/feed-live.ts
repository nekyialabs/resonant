// The message feed, live: for each session a socket follows with feed: 1, a transcript of what
// happened since it was opened, turned into "feed" events (feed.ts) as the session's own events
// come in. The hub hands every event it publishes to a session here first; a session nobody
// follows with the feed has no LiveFeed, and costs nothing.

import type { AgentTask } from "./agent-tasks.js";
import { FEED_VERSION, opensTurn, rowId, toRow, toRows, type FeedRow, type FeedUpdate } from "./feed.js";
import type { PermissionRequest, ServerMessage, SessionStatus } from "./protocol.js";
import { revOf, Transcript } from "./transcript-items.js";

/** What a running session can tell a new LiveFeed: this turn so far, and what waits on the person. */
export interface LiveState {
  turnMessages: unknown[];
  status: SessionStatus;
  permissions: PermissionRequest[];
  agents: AgentTask[];
}

export class LiveFeed {
  private readonly t = new Transcript();
  /** Each item's change count when it was last sent, by key. */
  private readonly sent = new Map<string, number>();
  /** Pending permission requests: tool call id → request id. */
  private readonly asks = new Map<string, string>();
  /** Subagents as the last "agents" event listed them, to see one end. */
  private tasks = new Map<string, AgentTask>();
  private busy = false;
  /** Claude's reply so far, before its row arrives: a socket that joins mid-reply starts from it. */
  private draft = "";
  /** In front of made-up ids (i3), so they can't clash with a history page's. */
  private readonly scope = `live${Date.now().toString(36)}`;

  constructor(state?: LiveState) {
    if (!state) return;
    for (const m of state.turnMessages) {
      this.noteDraft(m);
      this.addMessage(m);
    }
    for (const p of state.permissions) if (p.toolUseId) this.asks.set(p.toolUseId, p.requestId);
    this.busy = state.status !== "idle";
    this.tasks = new Map(state.agents.map((a) => [a.taskId, a]));
    this.changes();
  }

  /** Every row now, and the reply being written, for a socket that just started following. */
  all(): FeedUpdate {
    return { v: FEED_VERSION, rows: toRows(this.t.items, this.opts()), draft: { reset: true, ...(this.draft ? { append: this.draft } : {}) } };
  }

  /** What one of the session's events changes in the feed, or null when nothing. */
  take(message: ServerMessage): FeedUpdate | null {
    switch (message.type) {
      case "sdk":
        return this.sdk(message.message);
      case "status": {
        const busy = message.status !== "idle";
        if (busy === this.busy) return null;
        this.busy = busy;
        // An Agent call with no answer reads as running only while the session works.
        const update = this.changes(this.openAgents());
        if (!busy) this.draft = "";
        return busy ? update : with_(update, { draft: { reset: true } });
      }
      case "permission_request": {
        const id = message.request.toolUseId;
        if (!id) return null;
        this.asks.set(id, message.request.requestId);
        return this.changes(new Set([id]));
      }
      case "permission_resolved": {
        const tool = [...this.asks].find(([, requestId]) => requestId === message.requestId)?.[0];
        if (!tool) return null;
        this.asks.delete(tool);
        return this.changes(new Set([tool]));
      }
      case "agents":
        return this.agents(message.agents);
      case "rewound": {
        // Regenerate: the last turn goes; the same prompt comes back as the new turn starts.
        const before = new Set(this.t.items.map((i) => i.key));
        if (!this.t.dropLastTurn()) return null;
        for (const i of this.t.items) before.delete(i.key);
        for (const k of before) this.sent.delete(k);
        this.draft = "";
        return { v: FEED_VERSION, removed: [...before].map((k) => rowId(k, this.scope)), draft: { reset: true } };
      }
      case "rewind_state":
        // The first message after going back: the saved conversation now follows another branch.
        return message.carriedOn ? { v: FEED_VERSION, reload: true } : null;
      default:
        return null;
    }
  }

  private sdk(raw: unknown): FeedUpdate | null {
    const m = raw as { type?: string } | null;
    if (!m || typeof m !== "object") return null;
    const draft = this.noteDraft(raw);
    if (m.type === "stream_event") return draft && { v: FEED_VERSION, draft };
    const changed = this.addMessage(raw);
    const update = changed ? this.changes() : null;
    return draft ? with_(update, { draft }) : update;
  }

  /**
   * What a message does to the reply being written: a piece more, or a fresh start (a new
   * message began, the reply's row is here, or the turn ended). Null when nothing.
   * A subagent's words show in its row once they're whole.
   */
  private noteDraft(raw: unknown): NonNullable<FeedUpdate["draft"]> | null {
    const m = raw as { type?: string; parent_tool_use_id?: string | null; event?: { type?: string; delta?: { type?: string; text?: string } } } | null;
    if (!m || typeof m !== "object" || (m.parent_tool_use_id && m.type !== "result")) return null;
    const ev = m.type === "stream_event" ? m.event : undefined;
    if (ev?.type === "content_block_delta" && ev.delta?.type === "text_delta" && ev.delta.text) {
      this.draft += ev.delta.text;
      return { append: ev.delta.text };
    }
    if (ev?.type !== "message_start" && m.type !== "assistant" && m.type !== "result") return null;
    this.draft = "";
    return { reset: true };
  }

  private addMessage(raw: unknown): boolean {
    if ((raw as { type?: string })?.type === "tool_progress") {
      this.t.progress(raw);
      return true;
    }
    return this.t.add(raw, true);
  }

  /** A background agent that was running and has now ended reported back to Claude. */
  private agents(list: AgentTask[]): FeedUpdate | null {
    let changed = false;
    for (const task of list) {
      const before = this.tasks.get(task.taskId);
      if (before?.status === "running" && task.status !== "running" && task.toolUseId && task.background) {
        changed = this.t.agentBack(task.toolUseId, task.status, task.endedAt ?? Date.now()) || changed;
      }
    }
    this.tasks = new Map(list.map((a) => [a.taskId, a]));
    return changed ? this.changes() : null;
  }

  /** Agent calls still without an answer, by tool id. */
  private openAgents(): Set<string> {
    const out = new Set<string>();
    for (const i of this.t.items) if (i.kind === "tool" && !i.result && (i.name === "Agent" || i.name === "Task")) out.add(i.id);
    return out;
  }

  /** Rows that are new or changed since last sent, plus the tool calls in `also`. */
  private changes(also?: Set<string>): FeedUpdate | null {
    const rows: FeedRow[] = [];
    const opts = this.opts();
    let turn: string | null = null;
    for (const item of this.t.items) {
      const id = rowId(item.key, this.scope);
      if (opensTurn(item)) turn = id;
      const rev = revOf(item);
      const forced = item.kind === "tool" && also?.has(item.id);
      if (this.sent.get(item.key) === rev && !forced) continue;
      this.sent.set(item.key, rev);
      const row = toRow(item, id, turn, opts);
      if (row) rows.push(row);
    }
    return rows.length ? { v: FEED_VERSION, rows } : null;
  }

  private opts() {
    return { busy: this.busy, asks: this.asks, scope: this.scope };
  }
}

function with_(update: FeedUpdate | null, extra: Partial<FeedUpdate>): FeedUpdate {
  return { ...(update ?? { v: FEED_VERSION }), ...extra };
}

/** The live feeds of the sessions sockets follow with feed: 1. */
export class FeedHub {
  private readonly feeds = new Map<string, LiveFeed>();

  /** A socket starts following a session's feed: every row so far. */
  open(sessionId: string, state?: LiveState): FeedUpdate {
    let feed = this.feeds.get(sessionId);
    if (!feed) this.feeds.set(sessionId, (feed = new LiveFeed(state)));
    return feed.all();
  }

  /** What one of the session's events changes in its feed. state: the session as it is now, if a feed must start. */
  take(sessionId: string, message: ServerMessage, state?: () => LiveState | undefined): FeedUpdate | null {
    let feed = this.feeds.get(sessionId);
    if (!feed) this.feeds.set(sessionId, (feed = new LiveFeed(state?.())));
    return feed.take(message);
  }

  /** Nobody follows this session's feed any more. */
  close(sessionId: string): void {
    this.feeds.delete(sessionId);
  }

  has(sessionId: string): boolean {
    return this.feeds.has(sessionId);
  }
}
