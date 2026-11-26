import type { ClientMessage, ModelOption, ServerMessage, SessionSettings, SessionSummary } from "../../server/protocol";

export type { ClientMessage, ServerMessage, SessionSummary };

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error || `Request failed (${res.status})`);
  return body as T;
}

export const api = {
  me: () => fetch("/api/me").then((r) => json<{ authenticated: boolean }>(r)),
  login: (password: string) =>
    fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    }).then((r) => json<{ ok: true }>(r)),
  logout: () => fetch("/api/logout", { method: "POST" }).then((r) => json<{ ok: true }>(r)),
  info: () => fetch("/api/info").then((r) => json<{ hostname: string; platform: string }>(r)),
  sessions: () => fetch("/api/sessions").then((r) => json<{ sessions: SessionSummary[] }>(r)),
  setArchived: (id: string, archived: boolean) =>
    fetch(`/api/sessions/${encodeURIComponent(id)}/archive`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ archived }),
    }).then((r) => json<{ ok: true }>(r)),
  usage: (id: string) => fetch(`/api/sessions/${encodeURIComponent(id)}/usage`).then((r) => json<{ usage: SessionUsage }>(r)),
  usageOverview: (days: number) => fetch(`/api/usage?days=${days}`).then((r) => json<UsageOverview>(r)),
  search: (q: string, limit = 20) =>
    fetch(`/api/search?${new URLSearchParams({ q, limit: String(limit) })}`).then((r) => json<{ query: string; results: SearchResult[] }>(r)),
  models: () => fetch("/api/models").then((r) => json<{ models: ModelOption[]; defaults: SessionSettings }>(r)),
  history: (id: string) =>
    fetch(`/api/sessions/${encodeURIComponent(id)}/messages`).then((r) =>
      json<{ total: number; messages: HistoryMessage[]; subagents?: HistoryMessage[]; info: { cwd?: string } | null }>(r),
    ),
};

export interface UsageTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  /** What these tokens would cost on the API: an estimate, since a subscription bills differently. */
  costUsd: number;
  messages: number;
}
export interface SessionUsage extends UsageTotals {
  byModel: Record<string, UsageTotals>;
  unpricedModels: string[];
  subagents: UsageTotals | null;
  lastAt: number | null;
}
export interface UsageOverview {
  since: number;
  total: UsageTotals;
  /** Biggest cost first. */
  sessions: { sessionId: string; project: string; usage: UsageTotals }[];
}
export interface SearchResult {
  sessionId: string;
  project: string;
  cwd: string | null;
  lastModified: number;
  matchCount: number;
  /** snippet is plain text: render it as text, never as HTML. */
  hits: { uuid: string | null; role: "user" | "assistant"; timestamp: number | null; snippet: string }[];
}

export interface HistoryMessage {
  type: "user" | "assistant" | "system";
  uuid: string;
  message: unknown;
  parent_tool_use_id: string | null;
}

type Listener = (msg: ServerMessage) => void;

/** One WebSocket for the whole page, reconnecting with backoff. */
export class Socket {
  private ws: WebSocket | null = null;
  private listeners = new Set<Listener>();
  private retry = 0;
  private queue: ClientMessage[] = [];
  private stopped = false;
  connected = false;
  onConnectionChange: (connected: boolean) => void = () => {};

  connect(): void {
    const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.connected = true;
      this.onConnectionChange(true);
      for (const msg of this.queue.splice(0)) ws.send(JSON.stringify(msg));
    };
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data) as ServerMessage;
      for (const listener of this.listeners) listener(msg);
    };
    ws.onclose = () => {
      this.connected = false;
      this.onConnectionChange(false);
      if (this.stopped) return;
      const delay = Math.min(10_000, 500 * 2 ** this.retry++);
      setTimeout(() => this.connect(), delay);
    };
  }

  close(): void {
    this.stopped = true;
    this.ws?.close();
  }

  send(msg: ClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
    else this.queue.push(msg);
  }

  on(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
