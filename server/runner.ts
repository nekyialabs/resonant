import crypto from "node:crypto";
import type { ElicitationRequest, ElicitationResult, PermissionResult, PermissionUpdate, Query, RewindFilesResult, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { QUESTION_TOOL, alwaysOffer, questionsOf, toResult, type AnswerExtras } from "./answers.js";
import { query } from "./sdk.js";
import { BackgroundTasks } from "./background.js";
import type { Gif } from "./gif-ref.js";
import { ARTIFACT_SERVER, artifactServer, type ReactArgs } from "./artifacts.js";
import { RESONANT_TOOLS } from "./clod-tools.js";
import { orientationNow, spaceReport } from "./agent-space.js";
import { cleanEmoji, excerpt, findPrompt, mergePrompts, personsMessage, savedPrompts, setReaction, type Prompt } from "./reactions.js";
import { contextReport, rememberContext, storedContext, toContextInfo } from "./context.js";
import { ROUTINE_SERVER, routineServer } from "./routine-tools.js";
import { HOME_SERVER, homeServer } from "./home-tools.js";
import { KEEP_SERVER, keepServer } from "./keep-tools.js";
import { config } from "./config.js";
import { syncSession, takeNotes } from "./library.js";
import { isMode, rememberModels, toModelOptions } from "./models.js";
import { toContent, withNoteBlock, withNotes, withReply, type ContentBlock, type ReplyTo } from "./prompt.js";
import { greetDoors } from "./keep-note.js";
import { SessionHud, type HudMoment } from "./hud.js";
import { extraPlugins, noteTerminalCommands, readModStatus, rememberAgents, rememberCommands, statusList, toAgentTypes, toCommandInfo } from "./mods.js";
import { ModSurface } from "./surface.js";
import { sameMcp, toMcpInfo } from "./mcp-info.js";
import { agentName, claudeArtifacts, hudSwitches, keepSettings } from "./clod-settings.js";
import { ARTIFACT_ENV, CLAUDE_ARTIFACT_TOOL, resultText, snapshot } from "./claude-artifacts.js";
import { AgentTasks } from "./agent-tasks.js";
import { askLive, type SideAsk } from "./aside.js";
import { ClosedHere } from "./closed-here.js";
import type {
  AgentTypeInfo,
  Attachment,
  ContextInfo,
  DeviceKind,
  ElicitationAsk,
  McpServerInfo,
  MessageReactions,
  PermissionMode,
  PermissionRequest,
  QueuedMessage,
  ServerMessage,
  SessionSettings,
  SessionStatus,
  SlashCommandInfo,
} from "./protocol.js";

/** A push-based prompt stream: the session stays open between turns. */
class InputQueue implements AsyncIterable<SDKUserMessage> {
  private items: SDKUserMessage[] = [];
  private waiting: ((r: IteratorResult<SDKUserMessage>) => void) | null = null;
  private closed = false;

  push(content: string | ContentBlock[], extra: { priority?: "next" | "later"; uuid?: string; shouldQuery?: false } = {}): void {
    if (this.closed) throw new Error("Session input is closed");
    const msg = {
      type: "user",
      message: { role: "user", content },
      parent_tool_use_id: null,
      origin: { kind: "human" },
      ...extra,
    } as SDKUserMessage;
    if (this.waiting) {
      const resolve = this.waiting;
      this.waiting = null;
      resolve({ value: msg, done: false });
    } else {
      this.items.push(msg);
    }
  }

  close(): void {
    this.closed = true;
    if (this.waiting) {
      const resolve = this.waiting;
      this.waiting = null;
      resolve({ value: undefined, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const item = this.items.shift();
        if (item) return Promise.resolve({ value: item, done: false });
        if (this.closed) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => (this.waiting = resolve));
      },
    };
  }
}

interface PendingPermission {
  request: PermissionRequest;
  /** Claude Code's suggested rules for "Allow always", kept here: the page only sees them in words. */
  suggestions?: PermissionUpdate[];
  resolve: (result: PermissionResult) => void;
}

interface PendingElicitation {
  ask: ElicitationAsk;
  resolve: (result: ElicitationResult) => void;
}

/** "Full access" needs Claude Code started in it: the session has to be reopened. */
export class NeedsRestart extends Error {
  constructor() {
    super("Full access starts when the session reopens.");
  }
}

/** A message sent while Claude works, waiting to go in. */
interface Waiting extends QueuedMessage {
  content: string | ContentBlock[];
  settings?: SessionSettings;
  from: TurnFrom;
}

/** Who began a turn, and on what: the agent's HUD says so (hud.ts). */
export type TurnFrom = Pick<HudMoment, "who" | "device">;

export interface SendOptions {
  attachments?: Attachment[];
  /** While Claude works: in at the next step, or after the turn. */
  when?: "steer" | "queue";
  id?: string;
  /** The message the person is answering. */
  replyTo?: ReplyTo;
  /** The person typed it (not a routine or Resonant itself), so it may tick a door by its greeting. */
  person?: boolean;
  /** What the person sent it from. */
  device?: DeviceKind;
  /** A routine, timer or watcher sent it. */
  routine?: boolean;
}

/** Start a resumed session at an earlier point, leaving out the turn after it (regenerate). */
export interface RewindTo {
  /** The last transcript entry to keep. */
  at: string;
  /**
   * The prompt of the turn that goes (regenerate): Claude Code refuses if anything else would
   * go too. Left out when going back several turns ("Edit from here"), where all of it goes.
   */
  drops?: string;
}

export interface RunnerEvents {
  /** Called once the session id is known (immediately for resumed sessions). */
  onSessionId(runner: Runner, sessionId: string): void;
  /** /clear started a fresh conversation, which Claude Code keeps under a new id. */
  onSessionSwitch(runner: Runner, from: string, to: string): void;
  emit(sessionId: string, message: ServerMessage): void;
  onExit(runner: Runner, error: Error | null): void;
  /** Claude reacted to one of the person's messages. */
  onReaction?(sessionId: string, uuid: string, reactions: MessageReactions): void;
  /** Claude is looking for a GIF: an open page searches (gif-search.ts). */
  onGifSearch?(sessionId: string | null, q: string): Promise<Gif[]>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * One Claude Code session running inside this server, via the Agent SDK.
 * Resumed sessions keep their id; new sessions learn it from the init message.
 */
export class Runner {
  sessionId: string | null;
  status: SessionStatus = "idle";
  lastActivity = Date.now();
  /** Everything streamed since the current turn began, for pages that join mid-turn. */
  turnMessages: unknown[] = [];
  readonly permissions = new Map<string, PendingPermission>();
  /** Each mod's current status line, by plugin name. Kept for pages that open later. */
  readonly modStatus = new Map<string, string>();
  /** The session's "/" commands, once Claude Code has listed them. */
  commands: SlashCommandInfo[] | null = null;
  /** The agents Claude can be asked to use, for the "@" menu, once Claude Code has listed them. */
  agentTypes: AgentTypeInfo[] | null = null;
  /** Mod panes: Resonant drawing as one of Claude Code's display surfaces. */
  readonly surface: ModSurface;
  /** The session's MCP servers, as Claude Code last reported them. */
  mcp: McpServerInfo[] = [];
  /** Subagents this process started, by agent id: which kind, and the job, for labelling their approvals. */
  private readonly subagents = new Map<string, { type: string | null; description: string | null }>();
  /** Questions MCP servers asked that the person hasn't answered. */
  readonly elicitations = new Map<string, PendingElicitation>();
  /** Subagents this process started: live status for the agent rows and the "working" strip. */
  readonly agents = new AgentTasks();
  /** A reload asked for while Claude worked: it runs when the turn ends. */
  private reloadAfterTurn = false;
  /** A routine ran this turn in a mode of its own: the mode to go back to when it ends. */
  private modeAfterTurn: PermissionMode | null = null;
  private mcpPoll: NodeJS.Timeout | null = null;
  private themeAsked = false;
  /** The person's messages sent through this process, newest last: what Claude can react to. */
  private readonly prompts: Prompt[] = [];
  /** How full the context window is, after the last turn. */
  context: ContextInfo | null = null;
  /** Doors the person's greeting ticked since the last turn began, for the HUD. */
  private greeted: string[] = [];
  /** The agent's glance around the room, with the messages that begin a turn (hud.ts). */
  private readonly hud = new SessionHud(() => ({ sessionId: this.sessionId, fresh: this.begunHere, context: this.context, mods: this.modStatus }));
  /** The conversation began in this process (or with its /clear), rather than being carried on. */
  private begunHere = false;
  /** Shells and Monitors running in the background (background.ts). */
  readonly background = new BackgroundTasks();

  private readonly input = new InputQueue();
  private markClosed!: () => void;
  /** Resolves once the Claude Code process has gone. */
  readonly closed = new Promise<void>((resolve) => (this.markClosed = resolve));
  private startedBypass = false;
  /** /clear ran: the next new session id is this conversation's. */
  private cleared = false;
  private readonly q: Query;
  private exited = false;
  /** The model and effort the process runs with now. */
  private applied: SessionSettings;
  /** Claude Code's permission mode now. */
  mode: PermissionMode;
  /** Sent while Claude worked: steered ones until Claude takes them in, queued ones until the turn ends. */
  private waiting: Waiting[] = [];

  constructor(
    readonly cwd: string,
    resumeId: string | null,
    private readonly events: RunnerEvents,
    settings: SessionSettings = {},
    rewind?: RewindTo,
  ) {
    this.sessionId = resumeId;
    this.begunHere = !resumeId;
    this.applied = { ...settings };
    this.mode = settings.mode ?? "default";
    this.startedBypass = this.mode === "bypassPermissions";
    this.q = query({
      prompt: this.input,
      options: {
        cwd,
        resume: resumeId ?? undefined,
        ...(resumeId && rewind ? { resumeSessionAt: rewind.at, ...(rewind.drops ? { resumeDropsTurn: rewind.drops } : {}) } : {}),
        // Claude Code copies each file before its tools change it, so "Edit from here" can put
        // files back as they were at any of the person's messages (rewindFiles below).
        enableFileCheckpointing: true,
        includePartialMessages: true,
        // hook_started / hook_response messages, so a hook that fails or pushes back shows up.
        includeHookEvents: true,
        // Resonant shows each background task with its own Stop (BackgroundStrip), so Stop on the
        // turn leaves background shells and agents running, as Esc does in the terminal.
        perTaskStopAffordance: true,
        // Behave like the Claude Code CLI: its system prompt, settings, and CLAUDE.md files.
        // Plus, unless this machine turned it off, Resonant's "your space" orientation at the end
        // (agent-guide.ts): read once when the session starts, never per turn.
        systemPrompt: systemPrompt(cwd),
        settingSources: ["user", "project", "local"],
        plugins: extraPlugins(),
        permissionMode: this.mode,
        // Claude Code only takes "Full access" when the process starts with it (and never as root).
        allowDangerouslySkipPermissions: this.mode === "bypassPermissions" ? true : undefined,
        model: settings.model,
        effort: settings.effort,
        // The artifact tool only draws in this page, the preview tool only looks at pages on
        // this computer, and send_file only hands a file to the person signed in to this page,
        // so none of them needs asking about. The
        // routine tools are allowed too, so Claude can manage its own routines without asking,
        // and so are the home tools, which only change this machine's Home and Command pages.
        mcpServers: {
          [ARTIFACT_SERVER]: artifactServer({ cwd, react: (args) => this.react(args), sessionId: () => this.sessionId, space: () => this.space(), context: () => this.contextNow(), gifs: (q) => this.searchGifs(q) }),
          [ROUTINE_SERVER]: routineServer({ sessionId: () => this.sessionId, cwd }),
          [HOME_SERVER]: homeServer({ sessionId: () => this.sessionId, cwd }),
          // Keep's tools only where Keep is on (Settings › Keep); they only change this machine's Keep.
          ...(keepSettings().on ? { [KEEP_SERVER]: keepServer({ sessionId: () => this.sessionId }) } : {}),
        },
        allowedTools: RESONANT_TOOLS,
        canUseTool: (toolName, input, opts) => this.askPermission(toolName, input, opts),
        // An MCP server asking the person something: a sign-in page, or a short form.
        onElicitation: (request, opts) => this.askElicitation(request, opts.signal),
        stderr: (data) => process.stderr.write(`[claude ${this.sessionId ?? "new"}] ${data}`),
        // Claude Code's own Artifact tool (pages on claude.ai) is off under the SDK unless this is set.
        env: claudeArtifacts() ? { ...sessionEnv(), [ARTIFACT_ENV]: "1" } : sessionEnv(),
      },
    });
    this.surface = new ModSurface(
      this.q,
      config.modPanes,
      (panes) => this.emit({ type: "mod_panes", sessionId: this.sessionId!, panes }),
      (theme) => this.emit({ type: "mod_theme", sessionId: this.sessionId!, theme }),
      (rows) => this.emit({ type: "mod_placed", sessionId: this.sessionId!, rows }),
    );
    void this.pump();
    // Claude's thinking as words (a summary of it, as the terminal shows in verbose mode),
    // not an empty block: under the SDK, Claude Code otherwise leaves it out. A Claude Code
    // too old to know the request turns it down, and thinking shows as before.
    this.q.setMaxThinkingTokens(null, "summarized").catch((err) => console.warn(`[session ${this.sessionId ?? "new"}] Couldn't ask for thinking summaries: ${errText(err)}`));
    // A resumed session starts from where its gauge last stood, so the first message can say so.
    if (resumeId && !rewind) storedContext(resumeId).then((c) => (this.context ??= c)).catch(() => {});
    this.q
      .supportedCommands()
      .then((list) => this.setCommands(toCommandInfo(list)))
      .catch(() => {});
    this.q
      .supportedAgents()
      .then((list) => {
        this.agentTypes = toAgentTypes(list);
        if (this.cwd) rememberAgents(this.cwd, this.agentTypes);
        if (this.commands) this.setCommands(this.commands);
      })
      .catch(() => {});
    this.q
      .supportedModels()
      .then((list) => rememberModels(toModelOptions(list)))
      .catch(() => {});
    void this.refreshMcp();
  }

  // ---- Where the agent is (the space tool) ----

  /** What the space tool tells the agent: this session's own view, plus the machine's. */
  private async space(): Promise<string> {
    // Asked fresh, without touching the page's own polling.
    const mcp = await this.q
      .mcpServerStatus()
      .then((list) => list.map(toMcpInfo))
      .catch(() => this.mcp);
    return spaceReport({
      sessionId: this.sessionId,
      cwd: this.cwd,
      mode: this.mode,
      model: this.applied.model ?? null,
      mcp,
      commands: this.commands,
      context: this.context,
      mods: this.modStatus,
    });
  }

  // ---- MCP servers, skills and plugins ----

  /**
   * Ask Claude Code for the MCP servers now and tell the pages if anything changed. While a
   * server is still connecting, ask again shortly, for up to half a minute.
   */
  async refreshMcp(tries = 20): Promise<McpServerInfo[]> {
    if (this.mcpPoll) clearTimeout(this.mcpPoll);
    this.mcpPoll = null;
    if (this.exited) return this.mcp;
    try {
      const list = (await this.q.mcpServerStatus()).map(toMcpInfo);
      if (!sameMcp(list, this.mcp)) {
        this.mcp = list;
        this.emit({ type: "mcp_status", sessionId: this.sessionId!, servers: list });
      }
      if (tries > 0 && list.some((s) => s.status === "pending")) {
        this.mcpPoll = setTimeout(() => void this.refreshMcp(tries - 1), 1500);
        this.mcpPoll.unref?.();
      }
    } catch {
      // The process is starting or gone; the next init brings the list.
    }
    return this.mcp;
  }

  /** Reconnect one MCP server: it starts again and lists its tools afresh. */
  async reconnectMcp(name: string): Promise<void> {
    try {
      await this.q.reconnectMcpServer(name);
    } finally {
      await this.refreshMcp();
    }
  }

  /** Turn a server on or off. Claude Code remembers it for this folder. */
  async toggleMcp(name: string, enabled: boolean): Promise<void> {
    try {
      await this.q.toggleMcpServer(name, enabled);
    } finally {
      await this.refreshMcp();
    }
  }

  /**
   * Re-read plugins, skills, agents and MCP config from disk, as /reload-plugins does. While
   * Claude works it waits for the turn to end, so tools don't change under a running step.
   * Returns "later" when it waits.
   */
  async reloadTools(): Promise<"done" | "later"> {
    if (this.status !== "idle") {
      this.reloadAfterTurn = true;
      return "later";
    }
    this.reloadAfterTurn = false;
    const res = await this.q.reloadPlugins();
    await this.q.reloadSkills().catch(() => null);
    this.setCommands(toCommandInfo(res.commands));
    const list = res.mcpServers.map(toMcpInfo);
    if (!sameMcp(list, this.mcp)) {
      this.mcp = list;
      this.emit({ type: "mcp_status", sessionId: this.sessionId!, servers: list });
    }
    // Servers that were just added are still connecting.
    void this.refreshMcp();
    return "done";
  }

  /** A routine's turn ended: go back to the mode the session had before it. */
  private restoreMode(): void {
    const back = this.modeAfterTurn;
    this.modeAfterTurn = null;
    if (!back || back === this.mode) return;
    this.setMode(back).catch((err) => {
      const message = `Couldn't switch back to the mode this session had: ${err instanceof Error ? err.message : String(err)}`;
      this.emit({ type: "error", sessionId: this.sessionId!, message });
    });
  }

  /** A turn ended: run a reload that waited for it. */
  private afterTurn(): void {
    if (!this.reloadAfterTurn) return;
    this.reloadTools()
      .then(() => this.emit({ type: "tools_note", sessionId: this.sessionId!, text: "Reloaded plugins, skills and MCP servers.", ok: true }))
      .catch((err) => this.emit({ type: "tools_note", sessionId: this.sessionId!, text: `Couldn't reload: ${errText(err)}`, ok: false }));
  }

  get openElicitations(): ElicitationAsk[] {
    return [...this.elicitations.values()].map((e) => e.ask);
  }

  private askElicitation(request: ElicitationRequest, signal: AbortSignal): Promise<ElicitationResult> {
    const ask: ElicitationAsk = {
      id: crypto.randomUUID(),
      server: request.serverName,
      message: request.message,
      mode: request.mode === "url" ? "url" : "form",
      ...(request.url ? { url: request.url } : {}),
      ...(request.title ? { title: request.title } : {}),
      ...(request.requestedSchema ? { schema: request.requestedSchema } : {}),
    };
    return new Promise<ElicitationResult>((resolve) => {
      this.elicitations.set(ask.id, { ask, resolve });
      signal.addEventListener("abort", () => {
        if (this.elicitations.delete(ask.id)) {
          resolve({ action: "cancel" });
          this.emit({ type: "elicitation_resolved", sessionId: this.sessionId!, id: ask.id });
        }
      });
      this.emit({ type: "elicitation", sessionId: this.sessionId!, request: ask });
    });
  }

  /** The person answered an MCP server's question. */
  answerElicitation(id: string, action: "accept" | "decline" | "cancel", content?: Record<string, unknown>): boolean {
    const pending = this.elicitations.get(id);
    if (!pending) return false;
    this.elicitations.delete(id);
    pending.resolve(action === "accept" ? { action, content: cleanAnswer(content) } : { action });
    this.emit({ type: "elicitation_resolved", sessionId: this.sessionId!, id });
    return true;
  }

  /**
   * Put files Claude changed back as they were just before one of the person's messages.
   * dryRun: only say which files would change. Only between turns.
   */
  async rewindFiles(uuid: string, dryRun: boolean): Promise<RewindFilesResult> {
    if (this.status !== "idle") throw new Error(`${agentName()} is working. Go back once this turn ends.`);
    return this.q.rewindFiles(uuid, { dryRun });
  }

  get alive(): boolean {
    return !this.exited;
  }

  /**
   * Send a prompt, first switching model, effort or mode if the page picked different ones.
   * While Claude works, a steered prompt goes in at its next step and a queued one waits.
   */
  async send(text: string, settings?: SessionSettings, opts: SendOptions = {}): Promise<void> {
    this.lastActivity = Date.now();
    // Typed by the person: a door whose greeting it opens with is ticked (Keep, off unless set).
    if (opts.person) this.greeted.push(...greetDoors(text));
    const from: TurnFrom = { who: opts.person ? "person" : opts.routine ? "routine" : "other", device: opts.device };
    const content = withReply(toContent(text, opts.attachments ?? []), opts.replyTo);
    if (this.status !== "idle") {
      const id = opts.id && /^[\w-]{8,64}$/.test(opts.id) ? opts.id : crypto.randomUUID();
      const when = opts.when === "queue" ? "queue" : "steer";
      this.waiting.push({ id, text, when, files: opts.attachments?.length ?? 0, content, settings, from });
      this.emitQueue();
      // Claude Code folds a "next" message into the running turn between tool calls.
      if (when === "steer") this.input.push(content, { priority: "next", uuid: id });
      return;
    }
    await this.begin(content, settings, undefined, from);
  }

  /**
   * A routine's run: this turn in the routine's own mode, then back to `after`, so the mode
   * doesn't outlast the run in a session the person also uses. Only when idle.
   */
  async sendForRun(text: string, mode: PermissionMode, after: PermissionMode): Promise<void> {
    this.modeAfterTurn = mode === after ? null : after;
    await this.send(text, { ...this.settings, mode }, { routine: true });
  }

  /**
   * Start a turn with this prompt, after anything the person did in the side panel since.
   * The prompt gets its own uuid, which Claude Code saves it under, so the page can tell
   * which message a reaction or a reply is about while the turn still runs.
   */
  async begin(content: string | ContentBlock[], settings?: SessionSettings, uuid: string = crypto.randomUUID(), from: TurnFrom = { who: "other" }): Promise<void> {
    this.setStatus("running");
    // A command that empties the window would take the HUD with it: it waits for the next message.
    const skip = typeof content === "string" && /^\s*\/(compact|clear)\b/.test(content);
    // Reactions go in the HUD's "From them" line while it's on, and as notes of their own otherwise.
    const reactions = !skip && hudSwitches().from ? [] : undefined;
    const notes = await takeNotes(this.sessionId, reactions).catch(() => "");
    const hud = skip ? "" : await this.hud.next({ ...from, greeted: this.greeted.splice(0), reactions });
    const prompt = withNoteBlock(hud, withNotes(notes, content));
    this.startTurn(prompt.content, uuid);
    if (settings) await this.applySettings(settings);
    if (prompt.before) this.input.push(prompt.before, { shouldQuery: false });
    this.input.push(prompt.content, { uuid });
  }

  /**
   * Pick up a turn a restart cut off: a note that says so starts it, and a routine's run goes
   * back to its session's own mode afterwards, as it would have.
   */
  async carryOn(note: string, modeAfter: PermissionMode | null): Promise<void> {
    this.modeAfterTurn = modeAfter && modeAfter !== this.mode ? modeAfter : null;
    await this.begin(note);
  }

  /** The mode a routine's run goes back to when its turn ends, if it ran in one of its own. */
  get modeAfter(): PermissionMode | null {
    return this.modeAfterTurn;
  }

  /** Take back a queued message that hasn't gone in yet. */
  unqueue(id: string): boolean {
    const i = this.waiting.findIndex((w) => w.id === id && w.when === "queue");
    if (i < 0) return false;
    this.waiting.splice(i, 1);
    this.emitQueue();
    return true;
  }

  // ---- Reactions ----

  /** Claude's react tool: find the message, then add or take back the emoji. */
  private async react(args: ReactArgs): Promise<string> {
    const emoji = cleanEmoji(args.emoji);
    if (!emoji) throw new Error("That isn't an emoji Resonant can show. Send one emoji, like ❤️.");
    if (!this.sessionId) throw new Error("The session hasn't started yet.");
    const prompts = mergePrompts(await savedPrompts(this.sessionId, this.cwd), this.prompts);
    const target = findPrompt(prompts, args.message);
    if (!target) throw new Error(`Couldn't find that message${args.message ? ` ("${excerpt(args.message, 60)}")` : ""}. Leave message out for their latest one.`);
    const r = await setReaction(this.sessionId, target.uuid, "claude", emoji, !args.remove);
    if (r.changed) this.events.onReaction?.(this.sessionId, target.uuid, r.reactions);
    const what = `"${excerpt(target.text, 80)}" (id ${target.uuid})`;
    return args.remove ? `Took back ${emoji} on ${what}.` : `Reacted ${emoji} to ${what}.`;
  }

  /** Claude's gif tool: an open page does the searching. */
  private searchGifs(q: string): Promise<Gif[]> {
    return this.events.onGifSearch?.(this.sessionId, q) ?? Promise.reject(new Error("GIFs aren't available in this session."));
  }

  // ---- Context window ----

  /** Ask Claude Code how full the context window is, and tell the pages. */
  private async refreshContext(): Promise<ContextInfo | null> {
    if (this.exited) return null;
    try {
      // Asked mid-turn too (the context tool), so don't wait on it forever.
      const raw = await Promise.race([this.q.getContextUsage({ detail: "summary" }), new Promise<null>((r) => setTimeout(() => r(null), 15_000).unref())]);
      const info = toContextInfo(raw);
      if (!info || !this.sessionId) return info;
      this.context = info;
      this.emit({ type: "context", sessionId: this.sessionId, context: info });
      rememberContext(this.sessionId, info).catch(() => {});
      return info;
    } catch {
      // An older Claude Code, or the process is going: the gauge keeps its last reading.
      return null;
    }
  }

  /** The context tool: measured now, mid-turn, so it counts the work so far. The gauge moves too. */
  private async contextNow(): Promise<string> {
    const info = await this.refreshContext();
    if (!info) throw new Error("Claude Code didn't say how full the context window is. An older Claude Code may not measure it.");
    return contextReport(info);
  }

  get queue(): QueuedMessage[] {
    return this.waiting.map(({ id, text, when, files }) => ({ id, text, when, files }));
  }

  /** The process started in "Full access", so it can switch to it and back. */
  get canBypass(): boolean {
    return this.startedBypass;
  }

  /** The model, effort and mode the process runs with now. */
  get settings(): SessionSettings {
    return { ...this.applied, mode: this.mode };
  }

  /** Switch the permission mode now. Claude Code says which mode it took. */
  async setMode(mode: PermissionMode): Promise<void> {
    if (mode === "bypassPermissions" && !this.startedBypass) throw new NeedsRestart();
    const res = await this.q.setPermissionMode(mode);
    this.noteMode(isMode(res?.mode) ? res.mode : mode);
  }

  private noteMode(mode: PermissionMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    this.applied.mode = mode;
    this.emit({ type: "mode", sessionId: this.sessionId!, mode });
  }

  /** A new turn: replay starts here, and pages see the prompt at once. */
  private startTurn(content: string | ContentBlock[], uuid: string): void {
    this.turnMessages = [];
    this.echo(content, uuid);
    this.setStatus("running");
  }

  /** Show the prompt to every page watching, marked so pages can tell it from SDK replays. */
  private echo(content: string | ContentBlock[], uuid: string): void {
    const text = personsMessage(content);
    if (text) this.prompts.push({ uuid, text });
    if (this.prompts.length > 50) this.prompts.splice(0, this.prompts.length - 50);
    const echo = { type: "user", local: true, uuid, timestamp: new Date().toISOString(), message: { role: "user", content }, parent_tool_use_id: null };
    this.turnMessages.push(echo);
    this.emit({ type: "sdk", sessionId: this.sessionId!, message: echo });
  }

  private emitQueue(): void {
    this.emit({ type: "queue", sessionId: this.sessionId!, items: this.queue });
  }

  /** The turn ended: start the next queued message, if any. Returns true when one started. */
  private drain(): boolean {
    const next = this.waiting.shift();
    if (!next) return false;
    this.emitQueue();
    // Its id names it in Claude Code's transcript too, when it is a proper uuid.
    void this.begin(next.content, next.settings, UUID.test(next.id) ? next.id : undefined, next.from);
    return true;
  }

  private async applySettings(next: SessionSettings): Promise<void> {
    if (next.mode && next.mode !== this.mode) {
      try {
        await this.setMode(next.mode);
      } catch (err) {
        const message =
          err instanceof NeedsRestart
            ? "This message went without Full access. Full access starts after this turn ends."
            : `Couldn't switch permission mode: ${err instanceof Error ? err.message : String(err)}`;
        this.emit({ type: "error", sessionId: this.sessionId!, message });
      }
    }
    try {
      if (next.model !== this.applied.model) {
        await this.q.setModel(next.model);
        this.applied.model = next.model;
      }
      if (next.effort !== this.applied.effort) {
        await this.q.applyFlagSettings({ effortLevel: next.effort ?? null });
        this.applied.effort = next.effort;
      }
    } catch (err) {
      // The message still goes, with whatever the session had before.
      const message = `Couldn't switch model or effort: ${err instanceof Error ? err.message : String(err)}`;
      this.emit({ type: "error", sessionId: this.sessionId!, message });
    }
  }

  /** Stop the turn. Queued messages are dropped; the page that pressed Stop puts them back in its box. */
  async interrupt(): Promise<void> {
    if (this.waiting.some((w) => w.when === "queue")) {
      this.waiting = this.waiting.filter((w) => w.when === "steer");
      this.emitQueue();
    }
    for (const [id, pending] of this.permissions) {
      pending.resolve({ behavior: "deny", message: "Interrupted by the user", interrupt: true });
      this.permissions.delete(id);
      this.emit({ type: "permission_resolved", sessionId: this.sessionId!, requestId: id });
    }
    await this.q.interrupt();
  }

  /** The end of a background shell's or Monitor's output (Claude Code keeps the last 8 KB). */
  async taskOutput(taskId: string): Promise<{ output: string; truncated: boolean; totalBytes: number }> {
    // On the Query object since SDK 0.3, though its type doesn't list it yet.
    const q = this.q as unknown as { getTaskOutput?: (id: string) => Promise<{ output?: string; truncated?: boolean; total_bytes?: number }> };
    if (!q.getTaskOutput) throw new Error("This Claude Code can't show a background task's output.");
    const r = await q.getTaskOutput(taskId);
    return { output: r?.output ?? "", truncated: Boolean(r?.truncated), totalBytes: r?.total_bytes ?? 0 };
  }

  /** "/btw": a side question answered from this conversation, in this process, without joining it. */
  async aside(question: string): Promise<string> {
    const q = this.q as unknown as { askSideQuestion?: SideAsk };
    if (!q.askSideQuestion) throw new Error("This Claude Code can't answer side questions. Update it in Settings › Claude Code.");
    return askLive(q.askSideQuestion.bind(this.q), question);
  }

  /** Stop one background task; the turn and the other tasks carry on. */
  async stopTask(taskId: string): Promise<void> {
    await this.q.stopTask(taskId);
  }

  /** Move a running command or subagent to the background, so Claude can go on. */
  async toBackground(toolUseId: string): Promise<boolean> {
    return this.q.backgroundTasks(toolUseId);
  }

  /** Stop one subagent. Claude Code says so with a task_notification ("stopped"). */
  async stopAgent(taskId: string): Promise<void> {
    if (!this.agents.has(taskId)) throw new Error("That agent isn't running here.");
    await this.q.stopTask(taskId);
  }

  /**
   * Answer a permission request. mode: switch to it as well (approving a plan into "accept
   * edits"). extras: "Allow always", what to tell Claude on a Deny, or answers to its questions.
   * False when the request isn't waiting, or the answer doesn't fit it (Allow on a question
   * with nothing chosen).
   */
  resolvePermission(requestId: string, allow: boolean, mode?: PermissionMode, extras?: AnswerExtras): boolean {
    const pending = this.permissions.get(requestId);
    if (!pending) return false;
    const result = toResult(pending.request, pending.request.input, pending.suggestions, allow, mode, extras);
    if (!result) return false;
    this.permissions.delete(requestId);
    pending.resolve(result);
    this.emit({ type: "permission_resolved", sessionId: this.sessionId!, requestId });
    if (this.permissions.size === 0 && this.status === "waiting") this.setStatus("running");
    return true;
  }

  close(): void {
    this.input.close();
    try {
      this.q.close();
    } catch {
      // already closed
    }
  }

  private async askPermission(
    toolName: string,
    input: Record<string, unknown>,
    opts: {
      signal: AbortSignal;
      title?: string;
      decisionReason?: string;
      description?: string;
      suggestions?: PermissionUpdate[];
      suppressAlwaysAllowRule?: boolean;
      agentID?: string;
      toolUseID?: string;
    },
  ): Promise<PermissionResult> {
    const question = toolName === QUESTION_TOOL;
    const request: PermissionRequest = {
      requestId: crypto.randomUUID(),
      toolName,
      input,
      title: question ? null : (opts.title ?? null),
      reason: opts.decisionReason ?? null,
      description: question ? null : (opts.description ?? null),
      always: question ? null : alwaysOffer(opts.suggestions, opts.suppressAlwaysAllowRule, this.cwd),
      agent: opts.agentID ? (this.subagents.get(opts.agentID) ?? { type: null, description: null }) : null,
      questions: question ? questionsOf(input) : null,
      toolUseId: opts.toolUseID ?? null,
    };
    return new Promise<PermissionResult>((resolve) => {
      this.permissions.set(request.requestId, { request, suggestions: opts.suggestions, resolve });
      opts.signal.addEventListener("abort", () => {
        if (this.permissions.delete(request.requestId)) {
          resolve({ behavior: "deny", message: "Cancelled" });
          this.emit({ type: "permission_resolved", sessionId: this.sessionId!, requestId: request.requestId });
        }
      });
      this.emit({ type: "permission_request", sessionId: this.sessionId!, request });
      this.setStatus("waiting");
    });
  }

  private async pump(): Promise<void> {
    let error: Error | null = null;
    try {
      for await (const message of this.q as AsyncIterable<SDKMessage>) {
        this.lastActivity = Date.now();
        const sid = "session_id" in message && typeof message.session_id === "string" ? message.session_id : null;
        if (!this.sessionId && sid) {
          this.sessionId = sid;
          this.events.onSessionId(this, this.sessionId);
        } else if (sid && this.sessionId && sid !== this.sessionId && this.cleared) {
          // After /clear, Claude Code carries on under a new session id.
          const from = this.sessionId;
          this.sessionId = sid;
          this.cleared = false;
          this.turnMessages = [];
          // The messages before /clear stay with the old session: react can't reach them from here.
          this.prompts.length = 0;
          this.begunHere = true;
          this.events.onSessionSwitch(this, from, sid);
        }
        if ((message as { type: string }).type === "conversation_reset") this.cleared = true;
        if (this.onLifecycle(message)) continue;
        // A background agent reported back and Claude answers it on its own: a turn nobody typed.
        if (this.status === "idle" && (message.type === "assistant" || message.type === "stream_event") && !message.parent_tool_use_id) {
          this.turnMessages = [];
          this.setStatus("running");
        }
        this.turnMessages.push(message);
        this.emit({ type: "sdk", sessionId: this.sessionId!, message });
        if (this.agents.note(message)) this.emitAgents();
        if (message.type === "system") this.onSystem(message);
        if (message.type === "assistant" || message.type === "user") this.watchClaudeArtifacts(message);
        if (message.type === "assistant") this.noteTools(message);
        if (message.type === "result") {
          // Copy this turn's kept artifacts into the library, so it lists them across sessions.
          if (this.sessionId) syncSession(this.sessionId).catch(() => {});
          void this.refreshContext();
          this.hud.turnEnded();
          this.restoreMode();
          // A steered message that missed the turn runs as a turn of its own; queued ones wait for it.
          const more = (message as { queued_turn_count?: number }).queued_turn_count ?? 0;
          const steering = this.waiting.some((w) => w.when === "steer");
          if ((steering || !this.drain()) && !more) {
            this.setStatus("idle");
            this.afterTurn();
          }
        }
      }
    } catch (err) {
      error = err instanceof Error ? err : new Error(String(err));
    } finally {
      this.exited = true;
      if (this.agents.stopAll()) this.emitAgents();
      for (const pending of this.permissions.values()) {
        pending.resolve({ behavior: "deny", message: "Session closed" });
      }
      this.permissions.clear();
      for (const e of this.elicitations.values()) e.resolve({ action: "cancel" });
      this.elicitations.clear();
      if (this.mcpPoll) clearTimeout(this.mcpPoll);
      // Mod panes go with the process that drew them.
      this.emit({ type: "mod_panes", sessionId: this.sessionId!, panes: { panes: [], shownId: null, unavailable: null } });
      if (this.surface.theme) this.emit({ type: "mod_theme", sessionId: this.sessionId!, theme: null });
      if (this.surface.placed.length) this.emit({ type: "mod_placed", sessionId: this.sessionId!, rows: [] });
      // Background shells end with the process that ran them.
      if (this.background.clear()) this.emit({ type: "background", sessionId: this.sessionId!, tasks: [] });
      if (this.sessionId) this.setStatus("idle");
      this.events.onExit(this, error);
      this.markClosed();
    }
  }

  /** claude.ai Artifact calls waiting for their answer, by tool call id. */
  private claudeArtifactCalls = new Map<string, Record<string, unknown>>();

  /** The tools a reply used, for what the HUD says is in reach. */
  private noteTools(message: SDKMessage): void {
    const content = (message as { message?: { content?: unknown } }).message?.content;
    if (!Array.isArray(content)) return;
    for (const b of content as { type?: string; name?: string }[]) if (b?.type === "tool_use" && typeof b.name === "string") this.hud.used(b.name);
  }

  /**
   * When a claude.ai Artifact call answers, copy its page now (claude-artifacts.ts): Claude may
   * change the file again before the turn ends, and the library copies at turn end.
   */
  private watchClaudeArtifacts(message: SDKMessage): void {
    const content = (message as { message?: { content?: unknown } }).message?.content;
    if (!Array.isArray(content)) return;
    for (const block of content as { type?: string; id?: string; name?: string; input?: unknown; tool_use_id?: string; is_error?: boolean; content?: unknown }[]) {
      if (block?.type === "tool_use" && block.name === CLAUDE_ARTIFACT_TOOL && typeof block.id === "string") {
        this.claudeArtifactCalls.set(block.id, (block.input ?? {}) as Record<string, unknown>);
      } else if (block?.type === "tool_result" && typeof block.tool_use_id === "string") {
        const input = this.claudeArtifactCalls.get(block.tool_use_id);
        if (!input) continue;
        this.claudeArtifactCalls.delete(block.tool_use_id);
        if (!block.is_error) snapshot(block.tool_use_id, input, resultText(block.content), this.cwd).catch(() => {});
      }
    }
  }

  /** A steered message going in (or not): show it in the transcript where Claude took it. */
  private onLifecycle(message: SDKMessage): boolean {
    const m = message as { type: string; command_uuid?: string; state?: string };
    if (m.type !== "command_lifecycle") return false;
    const i = this.waiting.findIndex((w) => w.id === m.command_uuid);
    if (i < 0) return true;
    if (m.state === "started") {
      const [w] = this.waiting.splice(i, 1);
      this.emitQueue();
      if (this.status === "idle") this.startTurn(w.content, w.id);
      else this.echo(w.content, w.id);
    } else if (m.state === "cancelled" || m.state === "completed") {
      this.waiting.splice(i, 1);
      this.emitQueue();
    }
    return true;
  }

  private onSystem(message: SDKMessage): void {
    if (this.background.note(message)) this.emit({ type: "background", sessionId: this.sessionId!, tasks: this.background.list });
    const m = message as { subtype?: string; commands?: unknown; terminal_slash_commands?: unknown; permissionMode?: unknown };
    if ((m.subtype === "init" || m.subtype === "status") && isMode(m.permissionMode)) this.noteMode(m.permissionMode);
    if (m.subtype === "task_started") this.noteSubagent(message);
    // The window just emptied out: the gauge shouldn't wait for the turn to end.
    if (m.subtype === "compact_boundary") {
      void this.refreshContext();
      this.hud.squished();
    }
    if (m.subtype === "init") {
      // Each turn's init lists the servers and their state; ask for the details when it moved.
      const listed = (message as { mcp_servers?: { name: string; status: string }[] }).mcp_servers ?? [];
      const known = new Map(this.mcp.map((s) => [s.name, s.status as string]));
      if (listed.length !== known.size || listed.some((s) => known.get(s.name) !== s.status)) void this.refreshMcp();
    }
    const mod = readModStatus(message);
    if (this.surface.notePanes(message) || this.surface.notePlaced(message)) return;
    if (m.subtype === "init" && !this.themeAsked) {
      // A mod may have set a theme while the session started, before Resonant was listening.
      this.themeAsked = true;
      this.surface.noteStart();
    }
    const changed = this.surface.noteRedraw(message);
    if (changed !== null) {
      // A theme-only change was handled above; anything else, the pages ask again.
      if (!changed || changed.length) this.emit({ type: "mod_redraw", sessionId: this.sessionId!, instances: changed });
      return;
    }
    if (mod) {
      if (mod.text === null) this.modStatus.delete(mod.plugin);
      else this.modStatus.set(mod.plugin, mod.text);
      this.emit({ type: "mod_status", sessionId: this.sessionId!, status: statusList(this.modStatus) });
    } else if (m.subtype === "commands_changed" && Array.isArray(m.commands)) {
      this.setCommands(toCommandInfo(m.commands));
    } else if (m.subtype === "init" && m.terminal_slash_commands) {
      noteTerminalCommands(m.terminal_slash_commands);
      if (this.commands) this.setCommands(this.commands.filter((c) => !(m.terminal_slash_commands as unknown[]).includes(c.name)));
    }
  }

  /** A subagent's task id is the agent id its permission requests carry. */
  private noteSubagent(message: SDKMessage): void {
    const t = message as { task_id?: unknown; subagent_type?: unknown; description?: unknown; task_type?: unknown };
    if (typeof t.task_id !== "string" || (t.task_type !== undefined && t.task_type !== "local_agent")) return;
    if (this.subagents.size > 200) this.subagents.delete(this.subagents.keys().next().value!);
    this.subagents.set(t.task_id, {
      type: typeof t.subagent_type === "string" && t.subagent_type ? t.subagent_type : null,
      description: typeof t.description === "string" && t.description ? t.description : null,
    });
  }

  private setCommands(commands: SlashCommandInfo[]): void {
    this.commands = commands;
    rememberCommands(this.cwd, commands);
    this.emit({ type: "commands", sessionId: this.sessionId!, commands, live: true, ...(this.agentTypes ? { agents: this.agentTypes } : {}) });
  }

  private setStatus(status: SessionStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.emit({ type: "status", sessionId: this.sessionId!, status });
  }

  private emitAgents(): void {
    this.emit({ type: "agents", sessionId: this.sessionId!, agents: this.agents.list() });
  }

  private emit(message: ServerMessage): void {
    if (this.sessionId) this.events.emit(this.sessionId, message);
  }
}

/** How often an open session is noted as Resonant's (see RunnerRegistry.noteOpen). */
const OPEN_NOTE_MS = 15_000;

/** Keeps track of the sessions loaded in this server. */
export class RunnerRegistry {
  private readonly bySession = new Map<string, Runner>();
  /**
   * When each session was last closed here, so our own writes don't look like a terminal.
   * Kept on disk, so a restart doesn't forget them (closed-here.ts).
   */
  readonly closedAt: Map<string, number>;

  constructor(private readonly events: RunnerEvents, closedAt: Map<string, number> = new ClosedHere()) {
    this.closedAt = closedAt;
    setInterval(() => this.closeIdle(), 60_000).unref();
    // While a session is open here, note it now and then: if Resonant is stopped without the
    // chance to close it (a crash, a kill), its last writes still count as Resonant's.
    setInterval(() => this.noteOpen(), OPEN_NOTE_MS).unref();
  }

  private noteOpen(): void {
    const now = Date.now();
    for (const runner of this.all()) if (runner.sessionId) this.closedAt.set(runner.sessionId, now);
  }

  get(sessionId: string): Runner | undefined {
    const runner = this.bySession.get(sessionId);
    return runner?.alive ? runner : undefined;
  }

  all(): Runner[] {
    return [...this.bySession.values()].filter((r) => r.alive);
  }

  create(cwd: string, resumeId: string | null, settings?: SessionSettings, rewind?: RewindTo): Runner {
    const runner = new Runner(cwd, resumeId, {
      emit: (id, msg) => this.events.emit(id, msg),
      onReaction: (id, uuid, reactions) => this.events.onReaction?.(id, uuid, reactions),
      onGifSearch: this.events.onGifSearch && ((id, q) => this.events.onGifSearch!(id, q)),
      onSessionId: (r, id) => {
        this.bySession.set(id, r);
        this.events.onSessionId(r, id);
      },
      onSessionSwitch: (r, from, to) => {
        if (this.bySession.get(from) === r) this.bySession.delete(from);
        this.closedAt.set(from, Date.now());
        this.bySession.set(to, r);
        this.events.onSessionSwitch(r, from, to);
      },
      onExit: (r, err) => {
        if (r.sessionId) {
          this.closedAt.set(r.sessionId, Date.now());
          if (this.bySession.get(r.sessionId) === r) this.bySession.delete(r.sessionId);
        }
        this.events.onExit(r, err);
      },
    }, settings, rewind);
    if (resumeId) this.bySession.set(resumeId, runner);
    return runner;
  }

  closeAll(): void {
    // Resonant is stopping: these were Resonant's to the end. Noted before the process may be gone.
    this.noteOpen();
    if (this.closedAt instanceof ClosedHere) this.closedAt.flush();
    for (const runner of this.all()) runner.close();
  }

  /**
   * Close a session's Claude Code and start it again on the same conversation, with the
   * same model, effort and mode. Everything (settings, MCP servers, plugins, skills) is read
   * afresh. Only when idle: a turn would be cut off.
   */
  async restart(sessionId: string): Promise<Runner> {
    const old = this.get(sessionId);
    if (!old) throw new Error("This session isn't open here.");
    if (old.status !== "idle") throw new Error(`${agentName()} is working. Restart once this turn ends.`);
    const settings = old.settings;
    old.close();
    await old.closed;
    // Our own process just wrote to it: not a sign of a terminal.
    this.closedAt.set(sessionId, Date.now());
    return this.create(old.cwd, sessionId, settings);
  }

  private closeIdle(): void {
    const cutoff = Date.now() - config.idleCloseMinutes * 60_000;
    for (const runner of this.all()) {
      // Closing would stop agents, shells and Monitors still working in the background.
      if (runner.status === "idle" && runner.lastActivity < cutoff && !runner.agents.running.length && !runner.background.list.length) runner.close();
    }
  }
}

// If PM2 was first started from inside a Claude Code session, Resonant inherits that session's
// own variables (CLAUDECODE, CLAUDE_CODE_*, a proxy base URL...) and PM2 saves them in its
// dump. Passed on, they make every session Resonant starts think it is nested in that one.
const INHERITED = /^(CLAUDE|ANTHROPIC_BASE_URL$|AI_AGENT|DISABLE_|MCP_|USE_LOCAL_OAUTH|USE_STAGING_OAUTH)/;
// Settings people set on purpose, kept even though they match the pattern above.
const KEEP = new Set(["CLAUDE_CONFIG_DIR", "CLAUDE_CODE_GIT_BASH_PATH"]);

export function sessionEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(source)) {
    if (INHERITED.test(key) && !KEEP.has(key)) continue;
    env[key] = value;
  }
  return env;
}

/** Claude Code's own system prompt, with Resonant's orientation at the end unless it's turned off. */
function systemPrompt(cwd: string): { type: "preset"; preset: "claude_code"; append?: string } {
  const append = orientationNow(cwd);
  return append ? { type: "preset", preset: "claude_code", append } : { type: "preset", preset: "claude_code" };
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** An MCP form answer holds strings, numbers, booleans and lists of strings only. */
function cleanAnswer(content: Record<string, unknown> | undefined): Record<string, string | number | boolean | string[]> {
  const out: Record<string, string | number | boolean | string[]> = {};
  for (const [k, v] of Object.entries(content ?? {})) {
    if (typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))) out[k] = v;
    else if (Array.isArray(v)) out[k] = v.filter((x): x is string => typeof x === "string");
  }
  return out;
}
