import crypto from "node:crypto";
import {
  query,
  type PermissionResult,
  type Query,
  type SDKMessage,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { ARTIFACT_SERVER, ARTIFACT_TOOL, artifactServer } from "./artifacts.js";
import { ROUTINE_SERVER, ROUTINE_TOOLS, routineServer } from "./routine-tools.js";
import { config } from "./config.js";
import { syncSession, takeNotes } from "./library.js";
import { rememberModels, toModelOptions } from "./models.js";
import { extraPlugins, noteTerminalCommands, readModStatus, rememberCommands, statusList, toCommandInfo } from "./mods.js";
import { ModSurface } from "./surface.js";
import type { PermissionRequest, ServerMessage, SessionSettings, SessionStatus, SlashCommandInfo } from "./protocol.js";

/** A push-based prompt stream: the session stays open between turns. */
class InputQueue implements AsyncIterable<SDKUserMessage> {
  private items: SDKUserMessage[] = [];
  private waiting: ((r: IteratorResult<SDKUserMessage>) => void) | null = null;
  private closed = false;

  push(text: string): void {
    if (this.closed) throw new Error("Session input is closed");
    const msg: SDKUserMessage = {
      type: "user",
      message: { role: "user", content: text },
      parent_tool_use_id: null,
      origin: { kind: "human" },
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
  resolve: (result: PermissionResult) => void;
}

export interface RunnerEvents {
  /** Called once the session id is known (immediately for resumed sessions). */
  onSessionId(runner: Runner, sessionId: string): void;
  emit(sessionId: string, message: ServerMessage): void;
  onExit(runner: Runner, error: Error | null): void;
}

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
  /** Mod panes: Clod drawing as one of Claude Code's display surfaces. */
  readonly surface: ModSurface;
  private themeAsked = false;

  private readonly input = new InputQueue();
  private readonly q: Query;
  private exited = false;
  /** The model and effort the process runs with now. */
  private applied: SessionSettings;

  constructor(
    readonly cwd: string,
    resumeId: string | null,
    private readonly events: RunnerEvents,
    settings: SessionSettings = {},
  ) {
    this.sessionId = resumeId;
    this.applied = { ...settings };
    this.q = query({
      prompt: this.input,
      options: {
        cwd,
        resume: resumeId ?? undefined,
        includePartialMessages: true,
        // hook_started / hook_response messages, so a hook that fails or pushes back shows up.
        includeHookEvents: true,
        // Behave like the Claude Code CLI: its system prompt, settings, and CLAUDE.md files.
        systemPrompt: { type: "preset", preset: "claude_code" },
        settingSources: ["user", "project", "local"],
        plugins: extraPlugins(),
        permissionMode: "default",
        model: settings.model,
        effort: settings.effort,
        // The artifact tool only draws in this page, so it never needs asking about. The
        // routine tools are allowed too: Robin wants Claude in full control of its routines.
        mcpServers: {
          [ARTIFACT_SERVER]: artifactServer(),
          [ROUTINE_SERVER]: routineServer({ sessionId: () => this.sessionId, cwd }),
        },
        allowedTools: [ARTIFACT_TOOL, ...ROUTINE_TOOLS],
        canUseTool: (toolName, input, opts) => this.askPermission(toolName, input, opts),
        stderr: (data) => process.stderr.write(`[claude ${this.sessionId ?? "new"}] ${data}`),
        env: sessionEnv(),
      },
    });
    this.surface = new ModSurface(
      this.q,
      config.modPanes,
      (panes) => this.emit({ type: "mod_panes", sessionId: this.sessionId!, panes }),
      (theme) => this.emit({ type: "mod_theme", sessionId: this.sessionId!, theme }),
    );
    void this.pump();
    this.q
      .supportedCommands()
      .then((list) => this.setCommands(toCommandInfo(list)))
      .catch(() => {});
    this.q
      .supportedModels()
      .then((list) => rememberModels(toModelOptions(list)))
      .catch(() => {});
  }

  get alive(): boolean {
    return !this.exited;
  }

  /** Send a prompt, first switching model or effort if the page picked different ones. */
  async send(text: string, settings?: SessionSettings): Promise<void> {
    this.lastActivity = Date.now();
    this.turnMessages = [];
    // What the person did in the side panel since (a revert, an edited artifact) goes first.
    text = (await takeNotes(this.sessionId).catch(() => "")) + text;
    // Echo the prompt to every page watching, marked so pages can tell it from SDK replays.
    const echo = { type: "user", local: true, message: { role: "user", content: text }, parent_tool_use_id: null };
    this.turnMessages.push(echo);
    this.emit({ type: "sdk", sessionId: this.sessionId!, message: echo });
    this.setStatus("running");
    if (settings) await this.applySettings(settings);
    this.input.push(text);
  }

  private async applySettings(next: SessionSettings): Promise<void> {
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

  async interrupt(): Promise<void> {
    for (const [id, pending] of this.permissions) {
      pending.resolve({ behavior: "deny", message: "Interrupted by the user", interrupt: true });
      this.permissions.delete(id);
      this.emit({ type: "permission_resolved", sessionId: this.sessionId!, requestId: id });
    }
    await this.q.interrupt();
  }

  resolvePermission(requestId: string, allow: boolean): boolean {
    const pending = this.permissions.get(requestId);
    if (!pending) return false;
    this.permissions.delete(requestId);
    pending.resolve(
      allow
        ? { behavior: "allow", updatedInput: pending.request.input }
        : { behavior: "deny", message: "The user declined this action." },
    );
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
    opts: { signal: AbortSignal; title?: string; decisionReason?: string },
  ): Promise<PermissionResult> {
    const request: PermissionRequest = {
      requestId: crypto.randomUUID(),
      toolName,
      input,
      title: opts.title ?? null,
      reason: opts.decisionReason ?? null,
    };
    return new Promise<PermissionResult>((resolve) => {
      this.permissions.set(request.requestId, { request, resolve });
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
        if (!this.sessionId && "session_id" in message && typeof message.session_id === "string") {
          this.sessionId = message.session_id;
          this.events.onSessionId(this, this.sessionId);
        }
        this.turnMessages.push(message);
        this.emit({ type: "sdk", sessionId: this.sessionId!, message });
        if (message.type === "system") this.onSystem(message);
        if (message.type === "result") {
          this.setStatus("idle");
          // Copy this turn's kept artifacts into the library, so it lists them across sessions.
          if (this.sessionId) syncSession(this.sessionId).catch(() => {});
        }
      }
    } catch (err) {
      error = err instanceof Error ? err : new Error(String(err));
    } finally {
      this.exited = true;
      for (const pending of this.permissions.values()) {
        pending.resolve({ behavior: "deny", message: "Session closed" });
      }
      this.permissions.clear();
      // Mod panes go with the process that drew them.
      this.emit({ type: "mod_panes", sessionId: this.sessionId!, panes: { panes: [], shownId: null, unavailable: null } });
      if (this.surface.theme) this.emit({ type: "mod_theme", sessionId: this.sessionId!, theme: null });
      if (this.sessionId) this.setStatus("idle");
      this.events.onExit(this, error);
    }
  }

  private onSystem(message: SDKMessage): void {
    const m = message as { subtype?: string; commands?: unknown; terminal_slash_commands?: unknown };
    const mod = readModStatus(message);
    if (this.surface.notePanes(message)) return;
    if (m.subtype === "init" && !this.themeAsked) {
      // A mod may have set a theme while the session started, before Clod was listening.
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

  private setCommands(commands: SlashCommandInfo[]): void {
    this.commands = commands;
    rememberCommands(this.cwd, commands);
    this.emit({ type: "commands", sessionId: this.sessionId!, commands, live: true });
  }

  private setStatus(status: SessionStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.emit({ type: "status", sessionId: this.sessionId!, status });
  }

  private emit(message: ServerMessage): void {
    if (this.sessionId) this.events.emit(this.sessionId, message);
  }
}

/** Keeps track of the sessions loaded in this server. */
export class RunnerRegistry {
  private readonly bySession = new Map<string, Runner>();
  /** When each session was last closed here, so our own writes don't look like a terminal. */
  readonly closedAt = new Map<string, number>();

  constructor(private readonly events: Omit<RunnerEvents, "onSessionId" | "onExit"> & {
    onSessionId(runner: Runner, sessionId: string): void;
    onExit(runner: Runner, error: Error | null): void;
  }) {
    setInterval(() => this.closeIdle(), 60_000).unref();
  }

  get(sessionId: string): Runner | undefined {
    const runner = this.bySession.get(sessionId);
    return runner?.alive ? runner : undefined;
  }

  all(): Runner[] {
    return [...this.bySession.values()].filter((r) => r.alive);
  }

  create(cwd: string, resumeId: string | null, settings?: SessionSettings): Runner {
    const runner = new Runner(cwd, resumeId, {
      emit: (id, msg) => this.events.emit(id, msg),
      onSessionId: (r, id) => {
        this.bySession.set(id, r);
        this.events.onSessionId(r, id);
      },
      onExit: (r, err) => {
        if (r.sessionId) {
          this.closedAt.set(r.sessionId, Date.now());
          if (this.bySession.get(r.sessionId) === r) this.bySession.delete(r.sessionId);
        }
        this.events.onExit(r, err);
      },
    }, settings);
    if (resumeId) this.bySession.set(resumeId, runner);
    return runner;
  }

  closeAll(): void {
    for (const runner of this.all()) runner.close();
  }

  private closeIdle(): void {
    const cutoff = Date.now() - config.idleCloseMinutes * 60_000;
    for (const runner of this.all()) {
      if (runner.status === "idle" && runner.lastActivity < cutoff) runner.close();
    }
  }
}

// If PM2 was first started from inside a Claude Code session, Clod inherits that session's
// own variables (CLAUDECODE, CLAUDE_CODE_*, a proxy base URL...) and PM2 saves them in its
// dump. Passed on, they make every session Clod starts think it is nested in that one.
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
