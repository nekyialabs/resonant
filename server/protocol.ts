// The messages that travel over the WebSocket between the web page and the server.

import type { AgentTask } from "./agent-tasks.js";
import type { FeedUpdate } from "./feed.js";
import type { Gif } from "./gif-ref.js";

/** How much of a session's background picture shows through. */
export type BackdropStrength = "faint" | "soft" | "clear";

/** A session's background picture (backdrops.ts). */
export interface Backdrop {
  /** The stored picture's id, served at /api/backdrops/<file>. */
  file: string;
  /** What it was called when it was set. */
  name: string;
  mime: string;
  /** How much of the picture shows through: faint, soft (the default) or clear. */
  strength: BackdropStrength;
  /** Which part of the picture stays in view when it's cropped to fill, in percent across and down (50, 50: the middle). */
  position?: { x: number; y: number };
  /** Who set it. */
  by: "you" | "agent";
  at: string;
}

/** An agent Claude Code knows: built in, the person's own, the folder's, or a plugin's. */
export interface AgentTypeInfo {
  name: string;
  description: string;
}

export type { AgentTask } from "./agent-tasks.js";
export type { AgentFacts } from "./agent-facts.js";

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
  /** A home session (Settings' noResume list): Resonant shows it but never opens it. */
  home?: boolean;
  /** "Settled": archived in Claude Code's own session list. */
  archived: boolean;
  /** When it was pinned to the top of the sidebar, or null. */
  pinnedAt: number | null;
  /** Its folder is a git worktree (Resonant's or Claude Code's): the repository it belongs to, and which try it is. */
  worktree?: WorktreeTag;
}

export interface WorktreeTag {
  /** The repository's main folder, which the sidebar groups it under. */
  main: string;
  /** The worktree's folder name. */
  name: string;
  branch?: string;
  /** Resonant made it; otherwise Claude Code did (its EnterWorktree tool). */
  clod: boolean;
  /** One of several sessions started from one message ("Try 2 ways"). */
  try?: { group: string; index: number; of: number; label: string };
  /** Its folder was removed. */
  gone?: boolean;
}

/** A machine running Resonant: this one ("local") or one paired with it. */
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
  /** The git commit its Resonant was built from; different commits may not work together. */
  commit?: string | null;
  /** What the agent there is called ("Claude" until it's named in Settings). */
  agentName?: string;
}

/** What a machine runs, for Settings › Machines. */
export interface VersionInfo {
  /** The machine's display name. */
  name: string;
  /** Resonant itself: machines on the same commit run the same Resonant. */
  clod: { version: string; commit: string | null };
  /**
   * The Claude Code that Resonant runs, which comes with the Agent SDK. source "update": a newer SDK
   * installed from Settings (in data/claude-code), not the one the repository names (repo).
   */
  builtin: {
    version: string | null;
    sdk: string;
    latest: string | null;
    latestSdk: string | null;
    source: "repo" | "update";
    repo: string | null;
    /** Something to tell the person, like why Resonant went back to the repository's version. */
    note: string | null;
  };
  /** The `claude` command your terminal uses, if there is one. */
  cli: { version: string | null; latest: string | null };
  /** Resonant runs under PM2, so it can restart itself after an update. */
  canRestart: boolean;
  /** A session is working right now. */
  busy: boolean;
  job: ClaudeUpdateJob | null;
}

export interface ClaudeUpdateJob {
  target: "cli" | "builtin" | "repo";
  /** The update was stopped because mod panes would lose these; "Update anyway" installs it. */
  modPanesAtRisk?: string[];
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
  /** Claude Code's subtitle, such as "Claude will have read and write access to files in ~/Downloads". */
  description?: string | null;
  /** What "Allow always" would let Claude do from now on, when Claude Code offers it. */
  always?: AlwaysOffer | null;
  /** A subagent asked, not the main conversation: its kind and the job it was given. */
  agent?: { type: string | null; description: string | null } | null;
  /** For AskUserQuestion: Claude's questions, to answer on a card (Allow alone would send no answers). */
  questions?: UserQuestion[] | null;
  /** The tool call it's for, so a card can sit on that call's row (the message feed's toolId). */
  toolUseId?: string | null;
}

/** Where "Allow always" keeps its rule: this session, this project (just for you), or every project. */
export type AlwaysScope = "session" | "project" | "user";

export interface AlwaysOffer {
  /** What it covers, in words: "commands starting `npm test`", "file edits, for the rest of this session". */
  what: string[];
  /** Where Claude Code suggested keeping it. */
  scope: AlwaysScope;
  /** Where it can go: a mode switch lasts the session only. */
  scopes: AlwaysScope[];
}

/** One of Claude's multiple-choice questions (the AskUserQuestion tool). "Other" is always allowed. */
export interface UserQuestion {
  question: string;
  /** A short label, such as "Library". */
  header: string;
  multiSelect: boolean;
  options: { label: string; description: string; preview?: string }[];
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

/** Where mods draw in Resonant: a side panel pane, the band above the composer, or under a tool row. */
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

/**
 * A file sent with a message: an image, a PDF, a text file, or audio. data is base64, or the text
 * itself. Audio never reaches Claude as audio: Resonant listens to it and sends what it heard as text.
 */
/** What going back to before a message would do, shown before it happens. */
export interface RewindPreview {
  /** The conversation can go back (not past a compaction, say). Otherwise why not. */
  conversation: true | string;
  /** Files Claude changed since, which would go back as they were, as the page names them. */
  files: string[];
  insertions: number;
  deletions: number;
  /** Why files can't go back, when they can't (no checkpoint for this message, say). */
  filesNote?: string;
}

/** A rewind waiting for the next message. */
export interface RewindState {
  sessionId: string;
  /** The message gone back before; it and everything after it are out of the conversation. */
  uuid: string;
  /** Its words, for the band above the box. */
  text: string;
  at: number;
  /** Files put back as they were, as the page names them. */
  files: string[];
  /** Undo can put the files back as they were before the rewind. */
  undoFiles: boolean;
  /** The conversation as it was, kept as a session of its own. */
  keptAs?: { id: string; title: string };
}

export interface Attachment {
  /** gif: one the person picked from KLIPY; data is its Gif as JSON (gif-ref.ts), never the picture. */
  kind: "image" | "pdf" | "text" | "audio" | "gif";
  name: string;
  mediaType: string;
  data: string;
  /** Audio recorded with the microphone in Resonant's message box, not a file picked from disk. */
  voice?: boolean;
  /** A voice message's length in seconds: how long the file sent plays, as the page measured it. */
  seconds?: number;
  /** How long the recorder ran by the clock, when that's known (a recording cut short plays for less). */
  ranFor?: number;
  /** The microphone stopped by itself while recording (a call, the screen locking). */
  micEnded?: boolean;
  /** The browser's own recording came out short (it played this many seconds), so the page sent its own copy of the sound instead. */
  rescued?: number;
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

/**
 * Something Claude Code runs in the background for a session: a shell started with
 * run_in_background or moved there (type "local_bash"), a Monitor ("monitor"), a background
 * subagent ("local_agent"), or another kind it adds later.
 */
export interface BackgroundTask {
  taskId: string;
  type: string;
  /** Claude's one-line description, or the command. */
  description: string;
  /** For a subagent: its agent type ("Explore"). */
  subagentType?: string;
  /** The tool call that started it, when known. */
  toolUseId?: string;
  /** What it was asked, for a subagent. */
  prompt?: string;
  /** The subagent that started it, if one did. */
  parentTaskId?: string;
  /** Housekeeping, not activity: left out of "running" counts. */
  ambient?: boolean;
  /** When Resonant first saw it, ms since 1970. */
  startedAt: number;
}

/** How full a session's context window is: tokens in use against the window Claude Code compacts at. */
export interface ContextInfo {
  used: number;
  max: number;
  /** 0 to 100, or more when over. */
  percent: number;
  model: string | null;
  /** When it was read, ms. */
  at: number;
  /**
   * What fills the window, as /context lists it: the rows in use in Claude Code's order, then the
   * compaction reserve and the free space. Missing from a reading taken before Resonant kept them.
   */
  parts?: ContextPart[];
  /** Where Claude Code compacts on its own, in tokens. Null when auto-compact is off. */
  compactAt?: number | null;
  /** Tool details waiting behind tool search: not in the window until loaded. */
  deferred?: number;
  /** The Messages row split up: what the person wrote, Claude's replies, tool calls and results. */
  messages?: ContextMessages;
  /** Memory files (CLAUDE.md and friends) by size, largest first. */
  memory?: ContextItem[];
  /** MCP tools loaded into the window, by server, largest first. */
  mcp?: ContextItem[];
  /** Skills listed to Claude, by size, largest first. */
  skills?: ContextItem[];
}

/** Which row of /context a part is. Unknown ids from a newer Claude Code come through as "other". */
export type ContextPartId =
  | "system_prompt"
  | "system_tools"
  | "mcp_tools"
  | "mcp_instructions"
  | "custom_agents"
  | "memory_files"
  | "skills"
  | "messages"
  | "buffer"
  | "free"
  | "other";

export interface ContextPart {
  id: ContextPartId;
  /** Claude Code's own name for the row ("System prompt", "MCP tools"). */
  name: string;
  tokens: number;
  kind: "used" | "buffer" | "free";
}

export interface ContextItem {
  name: string;
  tokens: number;
}

export interface ContextMessages {
  you: number;
  replies: number;
  toolCalls: number;
  toolResults: number;
  attachments: number;
  other: number;
  /** The tools whose calls and results take the most room, largest first. */
  byTool: ContextItem[];
}

/** When the agent hears how full its context is, with each message (Settings › General). */
export type ContextNoteMode = "always" | "half" | "off";

/** Emoji on one message: the person's ("you") and Claude's. */
export interface MessageReactions {
  you?: string[];
  claude?: string[];
}

/** The message a prompt answers, picked with Reply. */
export interface ReplyTo {
  uuid: string;
  role: "user" | "assistant";
  /** A short excerpt, quoted to Claude and shown above the prompt. */
  text: string;
  /** The text is the words they selected in that message, not its start. */
  part?: boolean;
}

/** A process outside Resonant running a session (the Desktop app's Claude Code, a terminal's). */
export interface OutsideProcess {
  pid: number;
  /** The program's name, such as claude.exe. */
  name: string;
  /** When it started (ms), if the system says. */
  since: number | null;
}

export type ClientMessage =
  /** This page can search for GIFs for the agent (it has a KLIPY key), or can't any more. */
  | { type: "gif_ready"; ready: boolean }
  /** What this page found for a "gif_search", or why it couldn't look (gif-search.ts). */
  | { type: "gif_results"; id: string; gifs?: Gif[]; error?: string }
  /**
   * Follow a session. feed: 1 asks for the ready-made message feed (feed.ts) instead of raw SDK
   * messages: "feed" events take the place of "sdk" ones, and the snapshot comes without messages.
   */
  | { type: "subscribe"; sessionId: string; feed?: 1 }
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
      replyTo?: ReplyTo;
      /** What it was sent from, for the agent's HUD. */
      device?: DeviceKind;
      /**
       * The page's own id for this message (once.ts). Sent again with the same cid when no
       * "sent" came back, and taken only once. Answered with "sent".
       */
      cid?: string;
    }
  /**
   * Throw away Claude's last reply and run that prompt again: the session restarts at the
   * point before it (Claude Code's resume-at), so the old reply leaves the conversation.
   */
  | { type: "regenerate"; sessionId: string; settings?: SessionSettings }
  /**
   * "Edit from here": what going back to before one of your messages would do. Answered
   * with "rewind_preview". Opens the session here when files can go back, to ask Claude Code.
   */
  | { type: "rewind_preview"; sessionId: string; uuid: string }
  /**
   * Go back to before one of your messages. files: put the files Claude changed since back as
   * they were. keep: copy the conversation as it is now into a session of its own first.
   * Answered with "rewind_state"; the next "send" carries on from there.
   */
  | { type: "rewind"; sessionId: string; uuid: string; files: boolean; keep: boolean }
  /** Take back a rewind that's waiting for the next message, files too. */
  | { type: "rewind_undo"; sessionId: string }
  /** Copy the conversation up to and including this message into a new session, and open it. */
  | { type: "fork_at"; sessionId: string; uuid: string }
  /** Start a brand-new session in a folder. clientRef lets the page match the reply. */
  | {
      type: "start";
      clientRef: string;
      cwd: string;
      text: string;
      settings?: SessionSettings;
      attachments?: Attachment[];
      /** What it was sent from, for the agent's HUD. */
      device?: DeviceKind;
      /**
       * Start in a new git worktree of the folder's repository instead of the folder itself, on a
       * branch named `branch` (or one Claude suggests from the message). With `tries`, the same
       * message starts one session per entry, each in its own worktree with those settings.
       */
      worktree?: { branch?: string; tries?: (SessionSettings & { label?: string })[] };
    }
  /** Switch a running session's permission mode now. */
  | { type: "mode"; sessionId: string; mode: PermissionMode }
  /** Take back a message still waiting for the turn to end. */
  | { type: "unqueue"; sessionId: string; id: string }
  | { type: "interrupt"; sessionId: string }
  /** The end of a background shell's or Monitor's output. Answered with "task_output". */
  | { type: "task_output"; sessionId: string; taskId: string }
  /** "/btw": a side question about the conversation that never joins it. Answered with "aside". */
  | { type: "aside"; sessionId: string; id: string; question: string }
  /** Stop one background task (the rest of the turn carries on). */
  | { type: "stop_task"; sessionId: string; taskId: string }
  /** Move a running command (or subagent) to the background, so the turn can go on. */
  | { type: "to_background"; sessionId: string; toolUseId: string }
  /** Stop one subagent (its task id); the rest of the session carries on. */
  | { type: "stop_agent"; sessionId: string; taskId: string }
  /** Answer a permission request. mode: also switch to this permission mode (used when approving a plan). */
  | {
      type: "permission";
      sessionId: string;
      requestId: string;
      allow: boolean;
      mode?: PermissionMode;
      /** Allow, and keep allowing it here (from the request's `always` offer). */
      always?: AlwaysScope;
      /** Deny, and tell Claude why or what to do instead. */
      message?: string;
      /** Answers to an AskUserQuestion, by question text; several choices comma-separated. */
      answers?: Record<string, string>;
    }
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
  /** Ask for the session's MCP servers again (answered with "mcp_status"). */
  | { type: "mcp_status"; sessionId: string }
  /** Reconnect one MCP server, or turn it on or off in this session's folder. */
  | { type: "mcp"; sessionId: string; action: "reconnect" | "enable" | "disable"; name: string }
  /** Reload plugins, skills and MCP config in the running session (after this turn, if it's busy). */
  | { type: "reload_tools"; sessionId: string }
  /** Close Claude Code and start it again on the same conversation, so it reads everything afresh. */
  | { type: "restart"; sessionId: string }
  /** Look again for another app running this session (answered with "elsewhere"). */
  | { type: "check_elsewhere"; sessionId: string }
  /**
   * The person confirmed Take over: close these processes (as the page showed them) in the
   * other app, then open the session here. Never sent without the person's yes.
   */
  | { type: "take_over"; sessionId: string; pids: number[]; settings?: SessionSettings }
  /** Answer an MCP server's question (elicitation). action "accept" sends content. */
  | { type: "elicitation"; sessionId: string; id: string; action: "accept" | "decline" | "cancel"; content?: Record<string, unknown> }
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
  /** Another machine's Resonant asks for a "notice" whenever a session here would send a notification. */
  | { type: "watch" };

export type ServerMessage =
  /** The agent is looking for a GIF: this page searches KLIPY and answers with "gif_results". */
  | { type: "gif_search"; id: string; q: string }
  /** outbox: this machine answers a "send" with a cid with "sent", and takes each cid once. */
  | { type: "hello"; outbox?: 1 }
  /** A "send" with a cid arrived: taken (again: it came before), or turned down with error. */
  | { type: "sent"; cid: string; sessionId: string; again?: true; error?: string }
  /**
   * A "send" with a cid has audio this machine is hearing first (Whisper can take minutes):
   * it arrived whole, and "sent" follows once it goes in. Sent again to a copy that asks meanwhile.
   */
  | { type: "hearing"; cid: string; sessionId: string }
  /** For a "watch" socket: what a notification from this machine would say. */
  | { type: "notice"; notice: Notice }
  /** A raw Claude Agent SDK message from a running session. */
  | { type: "sdk"; sessionId: string; message: unknown }
  /** To a socket following with feed: 1, what changed in the session's message feed (feed.ts). */
  | ({ type: "feed"; sessionId: string } & FeedUpdate)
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
      mcp?: McpServerInfo[];
      elicitations?: ElicitationAsk[];
      context?: ContextInfo | null;
      /** Shells and Monitors running in the background now (agents are in `agents`). */
      background?: BackgroundTask[];
      /** Subagents started in this process: running ones, and ones that ended a moment ago. */
      agents?: AgentTask[];
    }
  /** What runs in the background changed. */
  | { type: "background"; sessionId: string; tasks: BackgroundTask[] }
  /** The end of a background task's output (at most the last 8 KB), or why it couldn't be read. */
  | { type: "task_output"; sessionId: string; taskId: string; output: string; truncated: boolean; totalBytes: number; error?: string }
  /** The answer to a side question (/btw), or why there isn't one. Never part of the conversation. */
  | { type: "aside"; sessionId: string; id: string; answer?: string; error?: string }
  /** The session's subagents changed: one started, made progress, or ended. */
  | { type: "agents"; sessionId: string; agents: AgentTask[] }
  /** The context window after a turn. */
  | { type: "context"; sessionId: string; context: ContextInfo }
  /** Reactions on one message changed (uuid is the message's id in the transcript). */
  | { type: "reactions"; sessionId: string; uuid: string; reactions: MessageReactions }
  /** Regenerate started: pages drop the last turn and show the new one as it comes. */
  | { type: "rewound"; sessionId: string }
  /** A restart of Resonant cut off this session's last turn and Resonant couldn't pick it up: why. */
  | { type: "restart_note"; sessionId: string; at: number; reason: string }
  /** What "Edit from here" on this message would do. */
  | { type: "rewind_preview"; sessionId: string; uuid: string; preview: RewindPreview }
  /**
   * A rewind waits for the next message (or Undo), or null when there's none now. carriedOn: the
   * next message went, so the page keeps what it shows. attachments: the message's files, for the box.
   */
  | { type: "rewind_state"; sessionId: string; rewind: RewindState | null; attachments?: Attachment[]; carriedOn?: boolean }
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
  | { type: "session_started"; sessionId: string; clientRef?: string; forkedFrom?: string; tryGroup?: string }
  /** The session's permission mode now (changed from the page, by a command, or by Claude leaving plan mode). */
  | { type: "mode"; sessionId: string; mode: PermissionMode }
  /** The session's background picture, set or changed by the person or the agent (null: taken away). */
  | { type: "backdrop"; sessionId: string; backdrop: Backdrop | null }
  /** Messages sent while Claude works that it hasn't taken in yet. */
  | { type: "queue"; sessionId: string; items: QueuedMessage[] }
  | { type: "sessions_changed" }
  /**
   * Other apps running this session right now (empty: none). Sent when a page opens a session
   * that isn't open here, and instead of resuming when one is found. text: the message that
   * wasn't sent, for the page to put back in the box.
   */
  | { type: "elsewhere"; sessionId: string; processes: OutsideProcess[]; text?: string; error?: string }
  /** A routine, timer or watcher changed, or one ran. */
  | { type: "routines_changed" }
  /** Something on Home or Command changed (Claude used a home tool, or another page did). */
  | { type: "home_changed" }
  /** Something in Keep changed (Claude used a keep tool, or another page did). */
  | { type: "keep_changed" }
  /** To a machine watching this one: your Home card changed here; fetch it. */
  | { type: "home_card" }
  /**
   * The session's "/" commands. live: read from the running session; otherwise a recent
   * list for the same folder, which may be missing commands added since.
   */
  | {
      type: "commands";
      sessionId: string;
      commands: SlashCommandInfo[];
      live: boolean;
      /** The agents Claude can be asked to use, for the "@" menu (writes @agent-<name>). */
      agents?: AgentTypeInfo[];
    }
  /** The session's MCP servers now. */
  | { type: "mcp_status"; sessionId: string; servers: McpServerInfo[] }
  /** A tools action finished (reconnect, reload, restart): a short line for a toast. */
  | { type: "tools_note"; sessionId: string; text: string; ok: boolean }
  /** An MCP server asks the person something (a form, or a page to open). */
  | { type: "elicitation"; sessionId: string; request: ElicitationAsk }
  | { type: "elicitation_resolved"; sessionId: string; id: string }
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
  question?: boolean;
}

/** A machine's own Resonant settings, from Settings on the page (GET /api/settings). */
export interface ClodSettings {
  /** Resonant's defaults for sessions it opens, when the page doesn't choose. */
  defaults: SessionSettings;
  /** The model and effort in Claude Code's own settings.json, which apply when Resonant has none. */
  claudeDefaults: SessionSettings;
  idleCloseMinutes: number;
  liveWindowMinutes: number;
  modPanes: boolean;
  timeZone: string;
  pluginDirs: string[];
  /** What the agent on this machine is called on the page and in notifications. */
  agentName: string;
  /** Sessions here start with Resonant's "your space" orientation. Missing from a Resonant older than it. */
  tellAgent?: boolean;
  /**
   * How the HUD says how full the context window is: with every message, only once it's past
   * half, or never (the agent can still ask with mcp__resonant__context). Missing from a
   * Resonant older than it.
   */
  contextNote?: ContextNoteMode;
  /** The HUD's "You, Home" line: how the agent looks on Home (hud.ts). Missing from a Resonant older than it. */
  homeNote?: boolean;
  /**
   * The HUD's other lines, each on or off (hud.ts). contextNote, homeNote and Keep's own note are
   * the switches for the window, "You, Home" and the day. Missing from a Resonant older than it.
   */
  hud?: HudSwitches;
  /** Sessions here get Claude Code's Artifact tool (pages on claude.ai). Missing from a Resonant older than it. */
  claudeArtifacts?: boolean;
  /** Home sessions: run by another app, so Resonant shows them but never opens them. */
  noResume: string[];
  /** After a restart, Resonant picks up the turns it cut off. Missing from a Resonant older than it. */
  carryOn?: boolean;
  /**
   * Voice messages recorded in the message box: "words" writes down what was said (Whisper
   * only, faster); "full" listens in full too (sounds, the mix, music pictures). Missing from a
   * Resonant older than it.
   */
  voiceListening?: VoiceListening;
  /** More than one voice in a recording is told apart, as "voice 1" and "voice 2". Missing from a Resonant older than it. */
  tellVoicesApart?: boolean;
  /** Which model writes down speech on this machine: "auto" (the recommended one, or the best one here while it downloads) or a model's id. Missing from a Resonant older than it. */
  speechModel?: string;
  /** The speech models it can use, and whether each is on this machine yet. */
  speechModels?: SpeechModelChoice[];
  /** What writes the words down right now, or why nothing can ("Whisper base on this machine; getting Parakeet…"). */
  speechStatus?: string | null;
}

/** The parts of the HUD, in the order they read (hud.ts). */
export type HudPart = "time" | "window" | "them" | "from" | "home" | "today" | "coming" | "mods" | "reach";
/** The HUD lines with a switch of their own in `hud`. */
export const HUD_SWITCHES = ["time", "them", "from", "coming", "mods", "reach"] as const;
export type HudSwitches = Record<(typeof HUD_SWITCHES)[number], boolean>;
/** What the person holds: a page says so with each message. */
export const DEVICE_KINDS = ["phone", "tablet", "computer"] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];

export type VoiceListening = "words" | "full";

export interface SpeechModelChoice {
  id: string;
  label: string;
  mb: number;
  english: boolean;
  installed: boolean;
  recommended: boolean;
}

// ---- Skills, MCP servers and plugins (Settings and the session's tools) ----

export type McpState = "connected" | "failed" | "needs-auth" | "pending" | "disabled";

/** One MCP server, as Claude Code reports it. Never carries env values or headers. */
export interface McpServerInfo {
  name: string;
  status: McpState;
  /**
   * Where it was set up: "user" (every folder), "project" (the folder's .mcp.json), "local"
   * (this folder, just you), "plugin", "claudeai" (a claude.ai connector), "sdk" (Resonant's
   * own), "managed", "dynamic", or another value Claude Code adds later.
   */
  source: string;
  transport: "stdio" | "http" | "sse" | "ws" | "sdk" | "claudeai" | "other";
  /** The command line for stdio, else the URL. */
  target: string;
  error?: string;
  version?: string;
  tools: { name: string; description?: string; readOnly?: boolean; destructive?: boolean }[];
  /** For a plugin's server: the plugin. */
  plugin?: string;
}

/** How Claude sees a skill: Claude Code's skillOverrides values ("on" when not set). */
export type SkillState = "on" | "name-only" | "user-invocable-only" | "off";

export interface SkillInfo {
  name: string;
  description: string;
  source: "user" | "project" | "plugin" | "builtin" | "other";
  /** A file in .claude/commands rather than a skill folder. */
  command?: boolean;
  plugin?: string;
  path?: string;
  state: SkillState;
}

export interface PluginInfo {
  /** name@marketplace, or name for a folder Resonant loads. */
  id: string;
  name: string;
  marketplace?: string;
  version?: string;
  scope?: string;
  enabled: boolean;
  /** "marketplace": installed with /plugin; "builtin": part of Claude Code; "folder": RESONANT_PLUGIN_DIRS or --plugin-dir. */
  kind: "marketplace" | "builtin" | "folder";
  description?: string;
  path?: string;
  errors: string[];
}

export interface MarketplaceInfo {
  name: string;
  source: string;
  where: string;
}

export interface AvailablePlugin {
  id: string;
  name: string;
  marketplace: string;
  description: string;
  version?: string;
  installed: boolean;
}

export interface ExtensionsInfo {
  /** The folder the lists are for (project and local servers and skills depend on it). */
  folder: string;
  home: string;
  mcp: McpServerInfo[];
  skills: SkillInfo[];
  agents: { name: string; description: string }[];
  plugins: PluginInfo[];
  marketplaces: MarketplaceInfo[];
  /** Sessions open on this machine now, which a change reaches. */
  openSessions: number;
  at: number;
}

/** A question from an MCP server. mode "url": open this page (a sign-in, usually). */
export interface ElicitationAsk {
  id: string;
  server: string;
  message: string;
  mode: "form" | "url";
  url?: string;
  title?: string;
  /** JSON Schema of the answer (form mode): a flat object of strings, numbers, booleans and enums. */
  schema?: Record<string, unknown>;
}

// ---- Settings › Diagnostics ----

export interface DiagnosticsInfo {
  machine: string;
  hostname: string;
  pid: number;
  startedAt: number;
  /** The server's clock when it answered, so the page can show ages without trusting its own. */
  now: number;
  node: string;
  platform: string;
  arch: string;
  clod: { version: string; commit: string | null };
  sdk: { version: string; claudeCodeVersion?: string };
  /** How the Resonant before this one stopped. */
  lastStop: { at: number | null; how: "clean" | "crash" | "unknown" | "first"; detail?: string };
  lastCrash: { at: number; message: string; stack?: string } | null;
  /** Turns the last restart cut off: picked up again, or why not. */
  carried: { sessionId: string; title: string; carried: boolean; reason?: string; queued: number; at: number }[];
  /** Sessions with Claude Code running here now. */
  sessions: {
    sessionId: string | null;
    title: string;
    cwd: string;
    status: SessionStatus;
    mode: PermissionMode;
    model: string | null;
    lastActivity: number;
    turnSince: number | null;
    waiting: number;
  }[];
  clientErrors: { at: number; where: string; message: string; stack?: string; url?: string; agent?: string }[];
  log: { at: number; stream: "out" | "err"; text: string; before?: boolean }[];
}

// ---- The side panel's terminal (terminal.ts) ----

export interface TerminalInfo {
  id: string;
  sessionId: string;
  cwd: string;
  /** The shell's id in TerminalState.shells. */
  shell: string;
  /** "pwsh 1", "bash 2": numbered within the session. */
  title: string;
  createdAt: number;
  /** null while it runs. */
  exitCode: number | null;
}

/** GET /api/terminals: whether shells can open here, for whom, and the ones open. */
export interface TerminalState {
  /** node-pty loaded. */
  available: boolean;
  unavailable?: string;
  /** This caller may open shells: on, and for another machine also on for other machines. */
  allowed: boolean;
  refused?: string;
  /** The caller is another machine (the page reached this one through a paired machine). */
  viaPeer: boolean;
  enabled: boolean;
  peers: boolean;
  shell: string | null;
  shells: { id: string; label: string }[];
  platform: string;
  terminals: TerminalInfo[];
}

/**
 * This machine's voice server (Settings › Hearing › Voice server): a Resonant Voice on another
 * machine's graphics card that hears voice notes first, with this machine's own hearing behind it.
 * The key never leaves the machine. Missing from a Resonant older than it.
 */
export interface VoiceServerInfo {
  connected: boolean;
  /** What the voice server calls itself ("studio-pc"). */
  server?: string;
  url?: string;
  /** The name the voice server knows this machine by. */
  keyName?: string;
  /** Hear on it when it's on. */
  on?: boolean;
  connectedAt?: string;
  lastUsed?: string | null;
  /** The last check: on (with what it offers), paused, off (didn't answer) or refused (the key no longer works). */
  status?: { state: "on" | "paused" | "off" | "refused"; jobs?: string[]; card?: string | null; why?: string; at: string } | null;
}

/** Who speaks the agent's words (Play under a reply, and its voice notes): Settings › Hearing › Speaking. */
export type SpeakingChoice = "off" | "voice-server" | "elevenlabs" | "cloud";

export interface SpeakingInfo {
  choice: SpeakingChoice;
  /** ElevenLabs, with the person's own account. The key never comes back to the page. */
  elevenlabs: { hasKey: boolean; voiceId: string; model: string };
  /** The models offered for ElevenLabs, best first. */
  elevenlabsModels: { id: string; label: string }[];
}

/** Voice in the cloud (Settings › Hearing › Cloud, server/cloud-voice.ts): an OpenRouter model offered for a job. */
export interface CloudModel {
  id: string;
  label: string;
  /** Speaking: the voice used when none is picked. */
  voice?: string;
  /** Speaking: gives raw 24 kHz samples only (no mp3), so Resonant makes the mp3 itself. */
  pcm?: boolean;
  /** Speaking: can copy a voice from a short sample. */
  clones?: boolean;
  /** Rough US dollars, for the month's estimate when OpenRouter doesn't say: per hour of audio, or per million characters. */
  perHour?: number;
  perMillionChars?: number;
}

export interface CloudUsage {
  /** "2026-12": the month these count. */
  month: string;
  words: { seconds: number; cost: number };
  listening: { seconds: number; cost: number };
  songs: { seconds: number; cost: number };
  speaking: { characters: number; cost: number };
}

/** Your usual (Settings › Hearing, server/usual.ts): what this machine knows of how the person's voice messages usually measure. */
export interface UsualInfo {
  on: boolean;
  /** Voice messages it goes by now. */
  notes: number;
  /** How many it needs before it compares. */
  enough: number;
}

/** What the page sees (never the key). */
export interface CloudVoiceInfo {
  hasKey: boolean;
  words: { on: boolean; model: string };
  listening: { on: boolean; model: string; maxSeconds: number };
  /** Songs heard a second time, whole, with their timeline (only while listening is on). */
  songs: { on: boolean; model: string };
  speaking: { model: string; voice: string; instructions: string; sample: { transcript: string; bytes: number } | null };
  hereToo: boolean;
  capUsd: number | null;
  capReached: boolean;
  usage: CloudUsage;
  /** This month's cost so far: what OpenRouter reported, plus an estimate where it didn't. */
  spentUsd: number;
  /** Every voice job in the cloud (Speaking set to Cloud too). */
  apiOnly: boolean;
  speakingChoice: SpeakingChoice;
  models: { words: CloudModel[]; listening: CloudModel[]; songs: CloudModel[]; speaking: CloudModel[] };
}
