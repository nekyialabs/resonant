// The messages that travel over the WebSocket between the web page and the server.

export type SessionStatus = "idle" | "running" | "waiting";

export interface SessionSummary {
  sessionId: string;
  title: string;
  cwd: string | null;
  gitBranch: string | null;
  lastModified: number;
  createdAt: number | null;
  /** This server has the session loaded right now. */
  live: boolean;
  status: SessionStatus | null;
  /** Written to recently by something else, so it may still be open in a terminal. */
  maybeOpenElsewhere: boolean;
  /** "Settled": archived in Claude Code's own session list. */
  archived: boolean;
}

export interface PermissionRequest {
  requestId: string;
  toolName: string;
  input: Record<string, unknown>;
  title: string | null;
  reason: string | null;
}

export type ClientMessage =
  | { type: "subscribe"; sessionId: string }
  | { type: "unsubscribe"; sessionId: string }
  /** Send a prompt to an existing session. fork: copy it first and continue the copy. */
  | { type: "send"; sessionId: string; text: string; fork?: boolean }
  /** Start a brand-new session in a folder. clientRef lets the page match the reply. */
  | { type: "start"; clientRef: string; cwd: string; text: string }
  | { type: "interrupt"; sessionId: string }
  | { type: "permission"; sessionId: string; requestId: string; allow: boolean };

export type ServerMessage =
  | { type: "hello" }
  /** A raw Claude Agent SDK message from a running session. */
  | { type: "sdk"; sessionId: string; message: unknown }
  | { type: "status"; sessionId: string; status: SessionStatus }
  /** Replay for a page that subscribes while a turn is in progress. */
  | { type: "snapshot"; sessionId: string; status: SessionStatus; messages: unknown[]; permissions: PermissionRequest[] }
  | { type: "permission_request"; sessionId: string; request: PermissionRequest }
  | { type: "permission_resolved"; sessionId: string; requestId: string }
  /** A fork or a new session got its real id. */
  | { type: "session_started"; sessionId: string; clientRef?: string; forkedFrom?: string }
  | { type: "sessions_changed" }
  | { type: "error"; sessionId?: string; clientRef?: string; message: string };
