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

/** A machine running Clod: this one ("local") or one paired with it. */
export interface MachineInfo {
  id: string;
  name: string;
  local: boolean;
  online: boolean;
  url?: string;
  hostname?: string;
  platform?: string;
  /** Why it can't be reached. */
  error?: string;
}

export interface PermissionRequest {
  requestId: string;
  toolName: string;
  input: Record<string, unknown>;
  title: string | null;
  reason: string | null;
}

/** A "/" command the session understands: Claude Code's own, a skill, or one a plugin or mod added. */
export interface SlashCommandInfo {
  name: string;
  description: string;
  argumentHint: string;
  aliases?: string[];
  /** Claude Code's own command. */
  builtin?: boolean;
  /** The plugin (or mod) that added it. */
  plugin?: string;
}

/** One mod's status line, from $.ui.status(). */
export interface ModStatus {
  plugin: string;
  text: string;
}

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

/** A model the account can pick, as Claude Code lists it. */
export interface ModelOption {
  /** What to pass back: an alias such as "default" or a full model name. */
  value: string;
  displayName: string;
  description: string;
  resolvedModel?: string;
  /** Effort levels this model takes; empty when it has none. */
  efforts: Effort[];
}

/** The model and effort for the next message. A missing key means Claude Code's own default. */
export interface SessionSettings {
  model?: string;
  effort?: Effort;
}

export type ClientMessage =
  | { type: "subscribe"; sessionId: string }
  | { type: "unsubscribe"; sessionId: string }
  /** Send a prompt to an existing session. fork: copy it first and continue the copy. */
  | { type: "send"; sessionId: string; text: string; fork?: boolean; settings?: SessionSettings }
  /** Start a brand-new session in a folder. clientRef lets the page match the reply. */
  | { type: "start"; clientRef: string; cwd: string; text: string; settings?: SessionSettings }
  | { type: "interrupt"; sessionId: string }
  | { type: "permission"; sessionId: string; requestId: string; allow: boolean }
  /** Ask for the session's "/" commands. Answered with a "commands" message. */
  | { type: "commands"; sessionId: string }
  /** You're at this page (a key, a click, the tab shown). Watchers use it to tell when you're away. */
  | { type: "presence" };

export type ServerMessage =
  | { type: "hello" }
  /** A raw Claude Agent SDK message from a running session. */
  | { type: "sdk"; sessionId: string; message: unknown }
  | { type: "status"; sessionId: string; status: SessionStatus }
  /** Replay for a page that subscribes while a turn is in progress. */
  | {
      type: "snapshot";
      sessionId: string;
      status: SessionStatus;
      messages: unknown[];
      permissions: PermissionRequest[];
      modStatus: ModStatus[];
    }
  | { type: "permission_request"; sessionId: string; request: PermissionRequest }
  | { type: "permission_resolved"; sessionId: string; requestId: string }
  /** A fork or a new session got its real id. */
  | { type: "session_started"; sessionId: string; clientRef?: string; forkedFrom?: string }
  | { type: "sessions_changed" }
  /** A routine, timer or watcher changed, or one ran. */
  | { type: "routines_changed" }
  /**
   * The session's "/" commands. live: read from the running session; otherwise a recent
   * list for the same folder, which may be missing commands added since.
   */
  | { type: "commands"; sessionId: string; commands: SlashCommandInfo[]; live: boolean }
  /** Every mod status line the session shows now (a mod clears its own by sending none). */
  | { type: "mod_status"; sessionId: string; status: ModStatus[] }
  | { type: "error"; sessionId?: string; clientRef?: string; message: string };
