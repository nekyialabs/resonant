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
  /** When it was pinned to the top of the sidebar, or null. */
  pinnedAt: number | null;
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
  /** The git commit its Clod was built from; different commits may not work together. */
  commit?: string | null;
}

/** What a machine runs, for Settings › Machines. */
export interface VersionInfo {
  /** The machine's display name. */
  name: string;
  /** Clod itself: machines on the same commit run the same Clod. */
  clod: { version: string; commit: string | null };
  /** The Claude Code that Clod runs, which comes with the Agent SDK. */
  builtin: { version: string | null; sdk: string; latest: string | null; latestSdk: string | null };
  /** The `claude` command your terminal uses, if there is one. */
  cli: { version: string | null; latest: string | null };
  /** Clod runs under PM2, so it can restart itself after an update. */
  canRestart: boolean;
  /** A session is working right now. */
  busy: boolean;
  job: ClaudeUpdateJob | null;
}

export interface ClaudeUpdateJob {
  target: "cli" | "builtin";
  state: "running" | "done" | "failed";
  output: string;
  startedAt: number;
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

/**
 * A pane a mod opened with $.ui.open. Where it stands follows what its open asked for: rows
 * (a size for its content) seats it as a dialog over the composer, widget starts it as a small
 * card, and anything else docks it in the side panel's Mods section.
 */
export interface ModPane {
  id: string;
  title: string;
  plugin: string;
  /** Body rows its content asked for while seated inline. */
  rows?: number;
  /** Its open asked to start as a widget, the small form of a pane. */
  widget?: boolean;
  /** Escape closes it, as its close control does. */
  closeOnEscape?: boolean;
}

/** A row a mod put in the conversation with $.ui.place, drawn by its "Placed" hook. */
export interface ModPlaced {
  plugin: string;
  id: string;
  /** The instance its drawing is asked for under. */
  requestId: string;
  /** The conversation message the row follows; null at the conversation's start. */
  afterUuid: string | null;
}

/**
 * A mod's drawing, as Claude Code's surface protocol sends it: plain data, never HTML.
 * Strings and numbers are text; elements are { type, props, children, press }.
 */
export type ModNode = string | number | null | ModElement;
export interface ModElement {
  type: string;
  props?: Record<string, unknown>;
  children?: ModNode[];
  /** For Button, Input and Select: what to send back when it is used. */
  press?: { plugin: string; handle: number };
  /** An engine-drawn part (the mod's own tree was refused, or none was given). */
  ref?: number;
  /** For Client: whose surface module draws it. */
  client?: { plugin: string };
  /** Inside a Client's own drawing: the handle of a Button, Input or Select's handler. */
  held?: number;
}

/** Where mods draw in Clod: a side panel pane, the band above the composer, or under a tool row. */
export type ModSite = "Pane" | "AbovePrompt" | "ToolUse" | "Placed";

/** Where a Client widget sits: what its presses, posts and faults name. */
export interface ClientAddress {
  plugin: string;
  component: string;
  instance_id: string;
  /** The Client node's own key. */
  client: string;
  module: string;
}

/** What happened to an element a Client widget drew. */
export type ClientEvent = { type: "press" } | { type: "input"; kind: "change" | "submit"; value: string } | { type: "select"; value: string };

/**
 * A theme a mod set with $.theme.set: Claude Code's colour inputs for each mode (a gray
 * scale, gray-0 to gray-900, and role colours such as role-accent-400), hex values only.
 */
export interface ModTheme {
  plugin: string;
  label: string;
  light: Record<string, string>;
  dark: Record<string, string>;
}

/** Something done to an element in a mod pane. */
export type PaneAct =
  | { act: "press"; plugin: string; handle: number; key?: string }
  | {
      act: "input";
      plugin: string;
      handle: number;
      key?: string;
      kind: "change" | "submit";
      value: string;
    }
  | {
      act: "select";
      plugin: string;
      handle: number;
      key?: string;
      value: string;
    };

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

/** How much Claude may do without asking, as Claude Code names its permission modes. */
export type PermissionMode = "default" | "acceptEdits" | "plan" | "bypassPermissions";

/** The model, effort and permission mode for the next message. A missing key means Claude Code's own default. */
export interface SessionSettings {
  model?: string;
  effort?: Effort;
  mode?: PermissionMode;
}

/** A file sent with a message: an image, a PDF, or a text file. data is base64, or the text itself. */
export interface Attachment {
  kind: "image" | "pdf" | "text";
  name: string;
  mediaType: string;
  data: string;
}

/**
 * A message sent while Claude was working. "steer" goes in at Claude's next step;
 * "queue" waits for the turn to end and can still be taken back.
 */
export interface QueuedMessage {
  id: string;
  text: string;
  when: "steer" | "queue";
  /** How many files go with it. */
  files: number;
}

export type ClientMessage =
  | { type: "subscribe"; sessionId: string }
  | { type: "unsubscribe"; sessionId: string }
  /**
   * Send a prompt to an existing session. fork: copy it first and continue the copy.
   * While Claude works, when says whether it goes in at the next step ("steer", the default)
   * or waits for the turn to end ("queue"). id names it in "queue" messages.
   */
  | {
      type: "send";
      sessionId: string;
      text: string;
      fork?: boolean;
      settings?: SessionSettings;
      attachments?: Attachment[];
      when?: "steer" | "queue";
      id?: string;
    }
  /** Start a brand-new session in a folder. clientRef lets the page match the reply. */
  | { type: "start"; clientRef: string; cwd: string; text: string; settings?: SessionSettings; attachments?: Attachment[] }
  /** Switch a running session's permission mode now. */
  | { type: "mode"; sessionId: string; mode: PermissionMode }
  /** Take back a message still waiting for the turn to end. */
  | { type: "unqueue"; sessionId: string; id: string }
  | { type: "interrupt"; sessionId: string }
  /** Answer a permission request. mode: also switch to this permission mode (used when approving a plan). */
  | { type: "permission"; sessionId: string; requestId: string; allow: boolean; mode?: PermissionMode }
  /** Ask for the session's "/" commands. Answered with a "commands" message. */
  | { type: "commands"; sessionId: string }
  /**
   * Draw a mod site: a pane (instanceId the pane id), the band above the composer, or a tool
   * row (instanceId the tool_use_id, props the row's). seq comes back so a page can drop stale ones.
   */
  | {
      type: "mod_render";
      sessionId: string;
      component: ModSite;
      instanceId: string;
      props?: Record<string, unknown>;
      columns: number;
      rows: number;
      seq: number;
    }
  /** The person picked a pane's tab. */
  | { type: "pane_show"; sessionId: string; paneId: string }
  /** The person closed a pane (the mod may keep it open). */
  | { type: "pane_close"; sessionId: string; paneId: string }
  /** The keyboard went into a pane (its id), or back to the composer (null). Settles a focus request. */
  | { type: "pane_focus"; sessionId: string; paneId: string | null }
  /** A button press, a field edit or a pick in a mod pane. */
  | ({ type: "pane_act"; sessionId: string } & PaneAct)
  /** A Client widget's code: answered with client_module. */
  | { type: "client_module"; sessionId: string; plugin: string }
  /** A Button, Input or Select inside a Client widget was used. Answered with client_reached. */
  | {
      type: "client_press";
      sessionId: string;
      address: ClientAddress;
      element: string;
      event: ClientEvent;
      ref: number;
    }
  /** A Client widget posted to its mod (surface.post). */
  | {
      type: "client_post";
      sessionId: string;
      address: ClientAddress;
      data: unknown;
    }
  /** A Client widget failed in its frame. */
  | {
      type: "client_fault";
      sessionId: string;
      address: ClientAddress;
      phase: "load" | "render" | "run";
      reason: string;
    }
  /** You're at this page (a key, a click, the tab shown). Watchers use it to tell when you're away. */
  | { type: "presence" }
  /** Another machine's Clod asks for a "notice" whenever a session here would send a notification. */
  | { type: "watch" };

export type ServerMessage =
  | { type: "hello" }
  /** For a "watch" socket: what a notification from this machine would say. */
  | { type: "notice"; notice: Notice }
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
      modPanes: ModPanes;
      modTheme: ModTheme | null;
      modPlaced: ModPlaced[];
      mode: PermissionMode;
      queue: QueuedMessage[];
    }
  | {
      type: "permission_request";
      sessionId: string;
      request: PermissionRequest;
    }
  | { type: "permission_resolved"; sessionId: string; requestId: string }
  /**
   * A fork or a new session got its real id. forkedFrom: the session it continues, which the
   * page should leave for this one (a fork, or /clear starting a fresh conversation).
   */
  | { type: "session_started"; sessionId: string; clientRef?: string; forkedFrom?: string }
  /** The session's permission mode now (changed from the page, by a command, or by Claude leaving plan mode). */
  | { type: "mode"; sessionId: string; mode: PermissionMode }
  /** Messages sent while Claude works that it hasn't taken in yet. */
  | { type: "queue"; sessionId: string; items: QueuedMessage[] }
  | { type: "sessions_changed" }
  /** A routine, timer or watcher changed, or one ran. */
  | { type: "routines_changed" }
  /**
   * The session's "/" commands. live: read from the running session; otherwise a recent
   * list for the same folder, which may be missing commands added since.
   */
  | {
      type: "commands";
      sessionId: string;
      commands: SlashCommandInfo[];
      live: boolean;
    }
  /** Every mod status line the session shows now (a mod clears its own by sending none). */
  | { type: "mod_status"; sessionId: string; status: ModStatus[] }
  /** The mod panes open in the session now. */
  | { type: "mod_panes"; sessionId: string; panes: ModPanes }
  /**
   * Something a mod draws changed: ask again for what's on screen. instances, when given,
   * names the only sites that changed.
   */
  | {
      type: "mod_redraw";
      sessionId: string;
      instances?: { component: string; instanceId: string }[];
    }
  /**
   * A site's drawing, or why it couldn't be drawn. hooked false: no mod draws this kind of
   * site, so the page can stop asking until the next mod_redraw.
   */
  | {
      type: "mod_tree";
      sessionId: string;
      component: ModSite;
      instanceId: string;
      seq: number;
      tree: ModNode | null;
      hooked: boolean;
      error?: string;
    }
  /** The theme a mod set, or null for none. */
  | { type: "mod_theme"; sessionId: string; theme: ModTheme | null }
  /** Every row mods have placed in the conversation, in order. */
  | { type: "mod_placed"; sessionId: string; rows: ModPlaced[] }
  /** A plugin's Client widget code, as Claude Code serves it to a desktop frame. */
  | {
      type: "client_module";
      sessionId: string;
      plugin: string;
      module: ClientModule | null;
      error?: string;
    }
  /** Whether a Client widget press reached its handler, and with what argument. */
  | {
      type: "client_reached";
      sessionId: string;
      ref: number;
      reached: Record<string, unknown> | null;
    }
  | { type: "error"; sessionId?: string; clientRef?: string; message: string };

/**
 * The session's mod panes. unavailable says why panes can't be drawn in this session
 * (the feature is off, or this Claude Code version doesn't speak the surface protocol).
 */
export interface ModPanes {
  panes: ModPane[];
  shownId: string | null;
  /** A pane a mod asked to bring forward ($.ui.open with focus). */
  focusId?: string | null;
  unavailable: string | null;
}

/** A plugin's surface modules: the runtime, each module's files, and where each starts. */
export interface ClientModule {
  plugin: string;
  hash: string;
  modules: { module: string; entry: string; component: string }[];
  runtime: string;
  limits: Record<string, number>;
  files: { key: string; source: string }[];
}

/** A notification a paired machine would send, passed to the machine watching it. */
export interface Notice {
  kind: "approval" | "done" | "failed" | "resolved" | "test";
  title: string;
  body: string;
  sessionId: string;
  requestId?: string;
}

/** A machine's own Clod settings, from Settings on the page (GET /api/settings). */
export interface ClodSettings {
  /** Clod's defaults for sessions it opens, when the page doesn't choose. */
  defaults: SessionSettings;
  /** The model and effort in Claude Code's own settings.json, which apply when Clod has none. */
  claudeDefaults: SessionSettings;
  idleCloseMinutes: number;
  liveWindowMinutes: number;
  modPanes: boolean;
  timeZone: string;
  pluginDirs: string[];
}
