// Turns Claude Code messages (saved history and live SDK messages) into a list of
// things to show: prompts, assistant text, thinking, and tool calls with their results.
// Messages a subagent produced (parent_tool_use_id set) nest under the Agent call that
// started it.

import { isSentPicture } from "./sentFiles";
import { AGENT_TOOLS, factsFromToolResult, isLaunchNote, type AgentFacts } from "./agents";

export interface ToolItem {
  kind: "tool";
  key: string;
  id: string;
  name: string;
  input: Record<string, unknown>;
  result: ToolResult | null;
  /** Subagent messages, for Agent/Task calls. */
  children: Item[];
  /** When Claude asked for it and when its result came, ms since 1970, when known. */
  startedAt?: number;
  endedAt?: number;
  /** For Agent/Task calls: what Claude Code saved about the agent (type, model, report, cost). */
  facts?: AgentFacts;
}

/** The message a prompt answers (the person picked Reply on it). */
export interface ReplyRef {
  uuid: string;
  role: "user" | "assistant";
  text: string;
  /** The words they selected in that message, not its start. */
  part?: boolean;
}

/** `at`: when it was written, ms since 1970, when known. */
export type Item =
  | { kind: "user"; key: string; text: string; images: string[]; files?: string[]; heard?: HeardFile[]; uuid?: string; at?: number; replyTo?: ReplyRef }
  /** `model`: the model that wrote it, as Claude Code saved it (claude-opus-5-5-…). */
  | { kind: "assistant"; key: string; text: string; uuid?: string; model?: string; at?: number }
  | { kind: "thinking"; key: string; text: string }
  | WakeItem
  | ToolItem
  /** apiMs: the part of the turn spent waiting on the model; outTokens: what it wrote, all steps. */
  | { kind: "result"; key: string; ok: boolean; text: string; durationMs: number | null; apiMs?: number; outTokens?: number }
  /** A dim line: a mod's log line (source = plugin) or a notice from Claude Code itself. */
  /** opens: a turn starts here without a prompt (Resonant picked a turn up after a restart). */
  | { kind: "notice"; key: string; text: string; source?: string; warning?: boolean; opens?: boolean }
  /**
   * Claude Code compacted the conversation: a summary took the place of what came before.
   * Token counts come with the live event only; active while it's still compacting.
   */
  | { kind: "compact"; key: string; before?: number; after?: number; auto?: boolean; active?: boolean; failed?: string; at?: number }
  /**
   * A background agent reported back. boundary: it came between turns, so what Claude says
   * next is a turn of its own (one nobody typed), starting at this line.
   */
  | { kind: "agent_back"; key: string; toolId: string; tool: ToolItem; description: string; status: "completed" | "failed" | "stopped"; boundary: boolean; at?: number };

/**
 * A turn the person didn't type: one of Resonant's routines, timers or watchers, a prompt Claude
 * Code keeps out of the chat (a background task's notice, a slash command, its own scheduled
 * wake-up), or a turn that started with no prompt to show at all. It opens a turn of its own,
 * so what Claude did then isn't folded into the turn before it.
 */
export interface WakeItem {
  kind: "wake";
  key: string;
  /** routine: Resonant's own run. task: a background task's notice. command: a slash command. unseen: no prompt to show, or one Claude Code keeps to itself. */
  source: "routine" | "task" | "command" | "unseen";
  /** The routine's name, the task's summary, or the command. */
  name?: string;
  /** Why a routine ran: "scheduled run", "timer", "watcher: away 2h", "run by hand". */
  why?: string;
  /** The words Claude got, when there were any. */
  prompt?: string;
  uuid?: string;
  at?: number;
}

export interface ToolResult {
  text: string;
  isError: boolean;
  /** Images the tool returned (the preview check's screenshot), as data: URLs. */
  images?: string[];
  /** Set when a hook or a mod stopped the call before it ran. */
  blocked?: Blocked;
}

/** Who stopped a tool call, and the reason they gave. */
export interface Blocked {
  /** A mod's plugin name, or null for a settings or SDK hook. */
  plugin: string | null;
  reason: string;
}

interface Block {
  type: string;
  text?: string;
  title?: string;
  thinking?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
  source?: { type?: string; media_type?: string; data?: string; url?: string };
}

interface RawMessage {
  type?: string;
  uuid?: string;
  local?: boolean;
  timestamp?: string;
  isCompactSummary?: boolean;
  status?: string | null;
  compact_result?: string;
  compact_error?: string;
  compact_metadata?: { trigger?: string; pre_tokens?: number; post_tokens?: number };
  parent_tool_use_id?: string | null;
  message?: { content?: unknown; model?: string; id?: string };
  subtype?: string;
  plugin?: string;
  plugins?: { name?: unknown }[];
  text?: string;
  hook_name?: string;
  hook_event?: string;
  outcome?: string;
  exit_code?: number;
  stdout?: string;
  stderr?: string;
  content?: string;
  level?: string;
  is_error?: boolean;
  result?: string;
  errors?: string[];
  duration_ms?: number;
  duration_api_ms?: number;
  total_cost_usd?: number;
  tool_use_result?: unknown;
}

/**
 * How many times an item was changed in place since it was made (a tool's result came in, a
 * subagent added a step under it, a compaction finished). The timeline redraws a row only when
 * its items are new or their count moved, so every change in place must go through `touch`.
 */
const revs = new WeakMap<object, number>();
export const revOf = (item: object): number => revs.get(item) ?? 0;

/** Kinds of item that are never changed once made. */
const STEADY = new Set<Item["kind"]>(["user", "assistant", "thinking", "notice", "wake", "result"]);

export class Transcript {
  items: Item[] = [];
  /** The newest TodoWrite call; older ones collapse to one line. */
  latestTodoId: string | null = null;
  /** The model of the newest reply: earlier replies from another model get a label. */
  latestModel: string | null = null;
  private tools = new Map<string, ToolItem>();
  /** Plugin names seen in this session, to tell a mod's refusal from any other tool error. */
  private plugins = new Set<string>();
  private seen = new Set<string>();
  private n = 0;
  /** Each main-thread message's last item: where a row a mod placed after that message goes. */
  readonly anchors = new Map<string, string>();
  /** The id of Claude's newest main-thread message: a new one with no tool result since starts a new turn. */
  private lastReplyId: string | null = null;
  /** When Claude's newest main-thread message was written, ms since 1970, when known. */
  private lastReplyAt: number | undefined;
  /**
   * What came in since Claude's newest message: a tool's result, a prompt the chat doesn't
   * show, or the end of the turn (live only: saved history has no result lines).
   */
  private since: { tool: boolean; hidden: Hidden | null; ended: boolean } = { tool: false, hidden: null, ended: false };

  /**
   * After reading the conversation again (earlier messages shown, back from a reconnect): keep
   * the objects the last read made for messages that haven't changed, so their rows aren't drawn
   * again. Only messages that never change in place: tool calls, compactions and agent lines
   * stay new, as the transcript keeps its own track of those.
   */
  keepUnchanged(from: Transcript): void {
    const before = new Map<string, Item>();
    for (const i of from.items) if (STEADY.has(i.kind)) before.set(i.key, i);
    if (!before.size) return;
    this.items = this.items.map((i) => {
      const old = before.get(i.key);
      return old && old.kind === i.kind && JSON.stringify(old) === JSON.stringify(i) ? old : i;
    });
  }

  /** A tool call by its id, wherever it is (main thread or a subagent). */
  tool(id: string): ToolItem | undefined {
    return this.tools.get(id);
  }

  /** The Agent call a subagent's tool call sits under, by tool id. */
  private parentOf = new Map<string, ToolItem>();

  /** An item changed in place: it, and every Agent call it sits under, count as changed. */
  private touch(item: Item): void {
    revs.set(item, revOf(item) + 1);
    if (item.kind !== "tool") return;
    for (let up = this.parentOf.get(item.id), n = 0; up && n < 50; up = this.parentOf.get(up.id), n++) revs.set(up, revOf(up) + 1);
  }

  /** Agents that reported back, waiting for their place in saved history (by time). */
  private backs: { toolId: string; at: number; status: "completed" | "failed" | "stopped" }[] = [];
  private backed = new Set<string>();

  /**
   * What Claude Code saved about the session's agents. Call before adding saved history, so
   * each "reported back" line lands between the messages it came between.
   */
  setAgentFacts(list: AgentFacts[]): boolean {
    let changed = false;
    for (const f of list) {
      const tool = this.tools.get(f.toolUseId);
      if (tool) (tool.facts = { ...tool.facts, ...f }), this.touch(tool), (changed = true);
      else this.pendingFacts.set(f.toolUseId, f);
      if (f.backAt && f.status && !this.backed.has(f.toolUseId)) {
        const at = Date.parse(f.backAt);
        if (Number.isFinite(at)) this.backs.push({ toolId: f.toolUseId, at, status: f.status });
      }
    }
    this.backs.sort((a, b) => a.at - b.at);
    return changed;
  }
  private pendingFacts = new Map<string, AgentFacts>();

  /** Saved history is all in: lines for agents that reported back after the last message. */
  flushAgentBacks(): boolean {
    let changed = false;
    for (const b of this.backs.splice(0)) changed = this.agentBack(b.toolId, b.status, b.at) || changed;
    return changed;
  }

  /** A background agent reported back: a line in the conversation, once. */
  agentBack(toolId: string, status: "completed" | "failed" | "stopped", at?: number): boolean {
    const tool = this.tools.get(toolId);
    if (!tool || this.backed.has(toolId)) return false;
    this.backed.add(toolId);
    tool.facts = { ...tool.facts, toolUseId: toolId, background: true, status: tool.facts?.status ?? status };
    this.touch(tool);
    // Between turns when Claude had finished: its last word was a reply or the turn's end.
    const last = this.items[this.items.length - 1];
    const boundary = !last || last.kind === "assistant" || last.kind === "result" || last.kind === "agent_back";
    this.items.push({ kind: "agent_back", key: `back:${toolId}`, toolId, tool, description: String(tool.input.description ?? "") || "Subagent", status, boundary, at });
    return true;
  }

  /** Add one message. Returns true if anything visible changed. */
  add(raw: unknown, live: boolean): boolean {
    const m = raw as RawMessage;
    let placed = false;
    if (!live && this.backs.length && m && !m.parent_tool_use_id && m.timestamp) {
      const at = Date.parse(m.timestamp);
      while (this.backs.length && this.backs[0].at <= at) {
        const b = this.backs.shift()!;
        placed = this.agentBack(b.toolId, b.status, b.at) || placed;
      }
    }
    const changed = this.take(raw, live) || placed;
    const msg = raw as RawMessage;
    if (msg?.uuid && !msg.parent_tool_use_id && !this.anchors.has(msg.uuid)) this.anchors.set(msg.uuid, this.items[this.items.length - 1]?.key ?? "");
    return changed;
  }

  private take(raw: unknown, live: boolean): boolean {
    const msg = raw as RawMessage;
    if (!msg || typeof msg !== "object") return false;
    if (msg.uuid && this.seen.has(msg.uuid)) return false;
    const parent = msg.parent_tool_use_id ? this.tools.get(msg.parent_tool_use_id) : undefined;
    if (msg.parent_tool_use_id && !parent) return false; // its Agent call isn't loaded
    if (msg.uuid) this.seen.add(msg.uuid);
    const target = parent ? parent.children : this.items;

    if (parent) {
      const changed = msg.type === "user" ? this.addUser(msg, target, live, true) : msg.type === "assistant" ? this.addAssistant(msg, target, live, parent) : false;
      // A subagent's step: the Agent call's row shows it.
      if (changed) this.touch(parent);
      return changed;
    }
    if (msg.type === "user") return this.addUser(msg, target, live, false);
    if (msg.type === "assistant") return this.addAssistant(msg, target, live);
    if (msg.type === "system" && !parent) {
      const relabelled = this.notePlugins(msg);
      return this.addSystem(msg) || relabelled;
    }
    if (msg.type === "result" && !parent) {
      const ok = !msg.is_error && msg.subtype === "success";
      const parts: string[] = [];
      if (!ok) parts.push(msg.errors?.join("; ") || msg.result || msg.subtype || "The turn ended with an error");
      if (msg.duration_ms) parts.push(formatDuration(msg.duration_ms));
      if (msg.total_cost_usd) parts.push(`$${msg.total_cost_usd.toFixed(2)}`);
      const out = (msg as { usage?: { output_tokens?: unknown } }).usage?.output_tokens;
      this.items.push({
        kind: "result",
        key: this.key(msg.uuid, "r"),
        ok,
        text: parts.join(" · "),
        durationMs: msg.duration_ms ?? null,
        ...(msg.duration_api_ms ? { apiMs: msg.duration_api_ms } : {}),
        ...(typeof out === "number" && out > 0 ? { outTokens: out } : {}),
      });
      this.since.ended = true;
      return true;
    }
    return false;
  }

  /** Mod log lines and Claude Code's own notices. Toasts and status lines are shown elsewhere. */
  private addSystem(msg: RawMessage): boolean {
    if (msg.subtype === "status" || msg.subtype === "compact_boundary") return this.noteCompact(msg);
    if (msg.subtype === "ui_log" && typeof msg.text === "string" && msg.text.trim()) {
      this.items.push({ kind: "notice", key: this.key(msg.uuid, "n"), text: msg.text, source: msg.plugin });
      return true;
    }
    // A settings hook that failed or pushed back, other than on a tool call (those show on the
    // tool's row). Only sent while the server asks for hook events.
    if (msg.subtype === "hook_response" && msg.outcome === "error" && !TOOL_HOOK_EVENTS.has(msg.hook_event ?? "")) {
      const said = (msg.stderr || msg.stdout || "").trim();
      const name = msg.hook_name || msg.hook_event || "A";
      const text = said ? `${name} hook: ${said}` : `${name} hook failed${msg.exit_code != null ? ` (exit ${msg.exit_code})` : ""}`;
      this.items.push({ kind: "notice", key: this.key(msg.uuid, "n"), text: clipLine(text, 600), warning: true });
      return true;
    }
    // "info" is transcript-mode detail in the terminal; the other levels are shown there too.
    if (msg.subtype === "informational" && typeof msg.content === "string" && msg.content.trim() && msg.level !== "info") {
      this.items.push({ kind: "notice", key: this.key(msg.uuid, "n"), text: msg.content, warning: msg.level === "warning" });
      return true;
    }
    return false;
  }

  /** Returns true when a newly learned plugin explains an earlier refusal. */
  private notePlugins(msg: RawMessage): boolean {
    const before = this.plugins.size;
    if (typeof msg.plugin === "string" && msg.plugin) this.plugins.add(msg.plugin);
    if (msg.subtype === "init" && Array.isArray(msg.plugins)) {
      for (const p of msg.plugins) if (typeof p?.name === "string" && p.name) this.plugins.add(p.name);
    }
    if (this.plugins.size === before) return false;
    // Saved history arrives before the live session names its plugins: look again at its errors.
    let changed = false;
    for (const tool of this.tools.values()) {
      const r = tool.result;
      if (!r?.isError || r.blocked) continue;
      const blocked = blockedBy(r.text, this.plugins);
      if (blocked) (r.blocked = blocked), this.touch(tool), (changed = true);
    }
    return changed;
  }

  /** Compaction, live: "compacting" opens a row, the boundary fills in the counts, a failure says so. */
  private noteCompact(msg: RawMessage): boolean {
    const open = [...this.items].reverse().find((i): i is CompactItem => i.kind === "compact" && Boolean(i.active));
    if (msg.subtype === "status") {
      if (msg.status === "compacting" && !open) {
        this.items.push({ kind: "compact", key: this.key(msg.uuid, "c"), active: true, at: Date.now() });
        return true;
      }
      if (open && msg.status !== "compacting") {
        open.active = false;
        if (msg.compact_result === "failed") open.failed = msg.compact_error || "Compaction failed";
        this.touch(open);
        return true;
      }
      return false;
    }
    const meta = msg.compact_metadata ?? {};
    const item: CompactItem = open ?? { kind: "compact", key: this.key(msg.uuid, "c") };
    item.active = false;
    item.before = meta.pre_tokens;
    item.after = meta.post_tokens;
    item.auto = meta.trigger === "auto";
    item.at ??= stamp(msg, true);
    if (open) this.touch(open);
    else this.items.push(item);
    return true;
  }

  /**
   * Regenerate: the last turn leaves the conversation, from the person's prompt on. The same
   * prompt comes back under a new id as the new turn starts.
   */
  dropLastTurn(): boolean {
    let i = this.items.length - 1;
    while (i >= 0 && this.items[i].kind !== "user" && this.items[i].kind !== "wake") i--;
    if (i < 0) return false;
    // Notes shown just before the prompt belong to it.
    while (i > 0 && this.items[i - 1].kind === "notice" && !(this.items[i - 1] as { source?: string }).source) i--;
    for (const item of this.items.splice(i)) if ("uuid" in item && item.uuid) this.seen.delete(item.uuid);
    return true;
  }

  /**
   * Claude Code's tool_progress: how long a tool has been running. Corrects the row's start
   * (a page that opened mid-command saw the call late). Nothing visible changes at once: the
   * running row's own clock picks it up on its next tick.
   */
  progress(raw: unknown): void {
    const m = raw as { tool_use_id?: unknown; elapsed_time_seconds?: unknown };
    const tool = typeof m?.tool_use_id === "string" ? this.tools.get(m.tool_use_id) : undefined;
    if (!tool || tool.result || typeof m.elapsed_time_seconds !== "number") return;
    const start = Date.now() - m.elapsed_time_seconds * 1000;
    if (!tool.startedAt || Math.abs(tool.startedAt - start) > 1500) (tool.startedAt = start), this.touch(tool);
  }

  /**
   * "Edit from here": the person's message with this id and everything after it leave the
   * conversation, with the notes shown just before it. False when it isn't here.
   */
  cutFrom(uuid: string): boolean {
    let i = this.items.findIndex((item) => item.kind === "user" && item.uuid === uuid);
    if (i < 0) return false;
    while (i > 0 && this.items[i - 1].kind === "notice" && !(this.items[i - 1] as { source?: string }).source) i--;
    for (const item of this.items.splice(i)) if ("uuid" in item && item.uuid) this.seen.delete(item.uuid);
    return true;
  }

  notice(text: string): void {
    this.items.push({ kind: "notice", key: this.key(), text });
  }

  /** The newest TodoWrite list in the main thread, shown as Claude's plan. */
  latestPlan(): { content: string; status: string }[] | null {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const item = this.items[i];
      if (item.kind === "tool" && item.name === "TodoWrite" && Array.isArray(item.input.todos)) {
        return item.input.todos as { content: string; status: string }[];
      }
    }
    return null;
  }

  /**
   * Every kept artifact's versions, by id, oldest first. Failed calls don't count. The same Map
   * as last time while they're the same calls, so what's drawn from it (the side panel, every
   * message's Pin and More buttons) isn't drawn again on each update.
   */
  artifacts(): Map<string, ArtifactVersion[]> {
    const out = this.findArtifacts();
    const sig = [...out].map(([id, list]) => `${id}:${list.map((v) => v.toolId).join(",")}`).join("|");
    if (this.lastArtifacts?.sig !== sig) this.lastArtifacts = { sig, map: out };
    return this.lastArtifacts.map;
  }
  private lastArtifacts: { sig: string; map: Map<string, ArtifactVersion[]> } | null = null;

  private findArtifacts(): Map<string, ArtifactVersion[]> {
    const out = new Map<string, ArtifactVersion[]>();
    const walk = (items: Item[]) => {
      for (const item of items) {
        if (item.kind !== "tool") continue;
        if (isArtifact(item) && !item.result?.isError) {
          const a = artifactOf(item);
          if (a && a.mode === "keep") {
            const list = out.get(a.id) ?? [];
            list.push({ ...a, version: list.length + 1 });
            out.set(a.id, list);
          }
        }
        walk(item.children);
      }
    };
    walk(this.items);
    return out;
  }

  /** How many artifact calls have finished, kept or shown. */
  artifactCalls(): number {
    let n = 0;
    const walk = (items: Item[]) => {
      for (const item of items) {
        if (item.kind !== "tool") continue;
        if ((item.name === ARTIFACT_TOOL || item.name === CLAUDE_ARTIFACT_TOOL) && item.result) n++;
        walk(item.children);
      }
    };
    walk(this.items);
    return n;
  }

  /** Every agent Claude (or one of its agents) started, oldest first. */
  agents(): ToolItem[] {
    const out: ToolItem[] = [];
    const walk = (items: Item[]) => {
      for (const item of items) {
        if (item.kind !== "tool") continue;
        if (AGENT_TOOLS.has(item.name)) out.push(item);
        walk(item.children);
      }
    };
    walk(this.items);
    return out;
  }

  /** Every file edit in the main thread and its subagents, oldest first. */
  edits(): ToolItem[] {
    const out: ToolItem[] = [];
    const walk = (items: Item[]) => {
      for (const item of items) {
        if (item.kind !== "tool") continue;
        if (EDIT_TOOLS.has(item.name) && !item.result?.isError) out.push(item);
        walk(item.children);
      }
    };
    walk(this.items);
    return out;
  }

  private addUser(msg: RawMessage, target: Item[], live: boolean, nested: boolean): boolean {
    const content = msg.message?.content;
    // The summary Claude Code wrote when it compacted: a line, not a message from the person.
    if (!nested && (msg.isCompactSummary || (typeof content === "string" && COMPACT_SUMMARY.test(content)))) {
      if (live) return false; // the live boundary event drew it already
      target.push({ kind: "compact", key: this.key(msg.uuid, "c"), at: stamp(msg, false) });
      return true;
    }
    // Live prompts arrive as our own echo; skip the SDK's replay of them. A replay with no
    // echo before it is a prompt this page didn't send (Claude Code's own wake-up, say): it
    // can still open a turn (noteHidden), though it doesn't show as the person's message.
    const showPrompt = !live || msg.local;
    const at = stamp(msg, live);
    if (typeof content === "string") {
      if (showPrompt && !nested) return this.pushUser(target, content, [], msg.uuid, [], at);
      if (!nested) this.noteHidden(content, msg.uuid, at);
      return false;
    }
    if (!Array.isArray(content)) return false;
    let changed = false;
    const texts: string[] = [];
    const images: string[] = [];
    const files: string[] = [];
    const heard: HeardFile[] = [];
    for (const block of content as Block[]) {
      if (block.type === "tool_result" && block.tool_use_id) {
        if (!nested) this.since.tool = true;
        const tool = this.tools.get(block.tool_use_id);
        if (tool) {
          const text = flatten(block.content);
          const isError = Boolean(block.is_error);
          tool.result = { text, isError };
          tool.endedAt = stamp(msg, live);
          if (AGENT_TOOLS.has(tool.name)) {
            const facts = factsFromToolResult(tool.id, msg.tool_use_result);
            if (facts || isLaunchNote(text)) tool.facts = { ...tool.facts, toolUseId: tool.id, ...(facts ?? { background: true }) };
          }
          const shots = resultImages(block.content);
          if (shots.length) tool.result.images = shots;
          const blocked = isError ? blockedBy(text, this.plugins) : null;
          if (blocked) tool.result.blocked = blocked;
          this.touch(tool);
          changed = true;
        }
      } else if (block.type === "text" && block.text) {
        texts.push(block.text);
      } else if (block.type === "image" && block.source?.type === "base64" && block.source.data) {
        images.push(`data:${block.source.media_type ?? "image/png"};base64,${block.source.data}`);
      } else if (block.type === "document") {
        const audio = heardFile(block);
        if (audio) heard.push(audio);
        else files.push(block.title || "Attached file");
      }
    }
    if (showPrompt && !nested && (texts.length || images.length || files.length || heard.length)) {
      changed = this.pushUser(target, texts.join("\n\n"), images, msg.uuid, files, at, heard) || changed;
    } else if (!nested && texts.length) this.noteHidden(texts.join("\n\n"), msg.uuid, at);
    return changed;
  }

  private addAssistant(msg: RawMessage, target: Item[], live: boolean, parent?: ToolItem): boolean {
    const content = msg.message?.content;
    // "<synthetic>" marks Claude Code's own stand-in replies (an error, an interrupt).
    const model = typeof msg.message?.model === "string" && !msg.message.model.startsWith("<") ? msg.message.model : undefined;
    if (model && target === this.items) this.latestModel = model;
    let changed = false;
    if (target === this.items) changed = this.noteReply(msg, live);
    (Array.isArray(content) ? (content as Block[]) : []).forEach((block, b) => {
      if (block.type === "text" && block.text?.trim()) {
        // The saved line's uuid, so a search hit can scroll to this reply.
        target.push({ kind: "assistant", key: this.key(msg.uuid, `a${b}`), text: block.text, uuid: msg.uuid, model, at: stamp(msg, live) });
        changed = true;
      } else if (block.type === "thinking" && block.thinking?.trim()) {
        target.push({ kind: "thinking", key: this.key(msg.uuid, `a${b}`), text: block.thinking });
        changed = true;
      } else if (block.type === "tool_use" && block.id) {
        const tool: ToolItem = {
          kind: "tool",
          key: this.tools.has(block.id) ? this.key() : `t:${block.id}`,
          id: block.id,
          // Before v4 Resonant's own tools were mcp__clod__…: read old transcripts as the new names.
          name: (block.name ?? "tool").replace(/^mcp__clod__/, "mcp__resonant__"),
          input: (block.input ?? {}) as Record<string, unknown>,
          result: null,
          children: [],
          startedAt: stamp(msg, live),
        };
        const facts = this.pendingFacts.get(block.id);
        if (facts) (tool.facts = facts), this.pendingFacts.delete(block.id);
        this.tools.set(block.id, tool);
        if (parent) this.parentOf.set(tool.id, parent);
        if (tool.name === "TodoWrite" && target === this.items) this.latestTodoId = tool.id;
        target.push(tool);
        changed = true;
      }
    });
    return changed;
  }

  private pushUser(target: Item[], raw: string, images: string[], uuid?: string, files: string[] = [], at?: number, heard: HeardFile[] = []): boolean {
    // Notes Resonant put in front of the prompt (a revert, an edited artifact) show as dim lines.
    const split = splitNotes(raw);
    const notes = split.notes;
    const { replyTo, text } = splitReply(split.text);
    const trimmed = text.trim();
    // Claude Code stores some internal notes as user messages; hide them.
    const attached = images.length + files.length + heard.length;
    if (!attached && /^<(command-|local-command|system-reminder|bash-|task-notification)/.test(trimmed)) {
      if (target === this.items) this.noteHidden(trimmed, uuid, at);
      return false;
    }
    // One of Resonant's routines, timers or watchers (server/orchestrator.ts promptFor): a wake, not the person's message.
    const routine = !attached && target === this.items ? ROUTINE.exec(trimmed) : null;
    if (routine) {
      const prompt = routine[3].trim();
      if (!uuid && target.slice(-8).some((i) => i.kind === "wake" && i.prompt === prompt)) return false;
      notes.forEach((say, j) => say.trim() && target.push({ kind: "notice", key: this.key(uuid, `n${j}`), text: say }));
      target.push({ kind: "wake", key: this.key(uuid, "w"), source: "routine", name: routine[1], why: routine[2], prompt, uuid, at });
      return true;
    }
    if (!trimmed && !attached) {
      // A prompt that is only Resonant's note (a turn picked up after a restart): its line, no bubble.
      const said = notes.filter((n) => n.trim());
      if (!said.length) return false;
      said.forEach((say, j) => target.push({ kind: "notice", key: this.key(uuid, `n${j}`), text: say, opens: true }));
      return true;
    }
    // Opening a session mid-turn: the saved history may already hold this prompt.
    // (A prompt with its own id is matched by id instead, in take().)
    if (!uuid && target.slice(-8).some((i) => i.kind === "user" && i.text === text && i.images.length === images.length)) return false;
    // Before the prompt, so they close the turn the person did them after.
    // A note with nothing to say (a reaction, which shows on its message) stays out of sight.
    notes.forEach((say, j) => say.trim() && target.push({ kind: "notice", key: this.key(uuid, `n${j}`), text: say }));
    target.push({ kind: "user", key: this.key(uuid, "u"), text, images, files: files.length ? files : undefined, heard: heard.length ? heard : undefined, uuid, at, replyTo });
    return true;
  }

  /** A prompt the chat doesn't show as the person's: kept, in case it opens a turn. */
  private noteHidden(text: string, uuid: string | undefined, at: number | undefined): void {
    if (!this.since.hidden && text.trim()) this.since.hidden = { text: text.trim(), uuid, at };
  }

  /**
   * Claude's next main-thread message. A new message with no tool result since the last one
   * means Claude Code started a turn nobody typed here: a scheduled wake-up, a background
   * task's notice, a prompt another app sent. When nothing shown opens that turn, a wake
   * line does, so its work and reply don't fold into the turn before. Returns true if it added one.
   */
  private noteReply(msg: RawMessage, live: boolean): boolean {
    const id = typeof msg.message?.id === "string" ? msg.message.id : null;
    if (!id || id === this.lastReplyId) return false;
    const at = stamp(msg, live);
    // Without a prompt or the turn's end to go by, only a pause says it's a new turn: Claude Code
    // also goes on without a tool result inside a turn (a long reply continued, a web search).
    const paused = at !== undefined && this.lastReplyAt !== undefined && at - this.lastReplyAt >= NEW_TURN_GAP_MS;
    const fresh = this.lastReplyId !== null && !this.since.tool && !this.turnOpen() && (this.since.ended || this.since.hidden !== null || paused);
    const hidden = this.since.hidden;
    this.lastReplyId = id;
    this.lastReplyAt = at;
    this.since = { tool: false, hidden: null, ended: false };
    if (!fresh) return false;
    this.items.push({ key: this.key(msg.uuid, "w"), ...wakeFrom(hidden), at: hidden?.at ?? stamp(msg, live) });
    return true;
  }

  /** Whether the newest thing shown already starts a turn (or nothing is shown yet). */
  private turnOpen(): boolean {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i];
      if ((it.kind === "notice" && !it.opens) || it.kind === "result") continue;
      return it.kind === "user" || it.kind === "wake" || it.kind === "notice" || it.kind === "compact" || (it.kind === "agent_back" && it.boundary);
    }
    return true;
  }

  /**
   * A row's key. From the message it came from where it has an id, so the same message gets the
   * same key when the conversation is read again (earlier messages shown, a reconnect) and its
   * row is kept rather than drawn from scratch. Otherwise a number, unique in this transcript.
   */
  private key(uuid?: string, part?: string) {
    const k = uuid && part ? `${uuid}:${part}` : "";
    if (k && !this.keys.has(k)) {
      this.keys.add(k);
      return k;
    }
    return `i${this.n++}`;
  }
  private keys = new Set<string>();
}

interface Hidden {
  text: string;
  uuid?: string;
  at?: number;
}

/** A reply this long after the last one, with nothing in between, starts a turn of its own. */
const NEW_TURN_GAP_MS = 2 * 60_000;

/** How Resonant's routines open their prompts: [Resonant · "name" · why], then a blank line ("Clod" before v4). */
const ROUTINE = /^\[(?:Resonant|Clod) · "(.*)" · ([^\]\n]*)\]\s*\n([\s\S]*)$/;

/** What a turn nobody typed here started from, as far as the prompt it got says. */
function wakeFrom(hidden: Hidden | null): Omit<WakeItem, "key" | "at"> {
  if (!hidden) return { kind: "wake", source: "unseen" };
  const { text, uuid } = hidden;
  const command = /<command-name>\s*([^<]*?)\s*<\/command-name>/.exec(text);
  if (command) {
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1]?.trim();
    const name = command[1].startsWith("/") ? command[1] : `/${command[1]}`;
    return { kind: "wake", source: "command", name, prompt: args || undefined, uuid };
  }
  if (/^<task-notification/.test(text)) {
    const summary = /<summary>([\s\S]*?)<\/summary>/.exec(text)?.[1]?.trim();
    return { kind: "wake", source: "task", name: summary || undefined, prompt: stripTags(text), uuid };
  }
  return { kind: "wake", source: "unseen", prompt: stripTags(text) || undefined, uuid };
}

/** The words in a prompt Claude Code wrapped in its own tags. */
function stripTags(text: string): string {
  return text
    .replace(/<\/?[a-z][\w-]*(?:\s[^>]*)?>/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export type CompactItem = Extract<Item, { kind: "compact" }>;

/** An audio file sent in chat, which Claude got as what Resonant heard in it (server/hearing.ts). */
export interface HeardFile {
  name: string;
  /** The one-line summary, or why Resonant couldn't listen. */
  summary: string;
  ok: boolean;
  /** What was said, written down by Whisper, with when each stretch starts ("0:09") if there were several. */
  words?: { at: string | null; text: string }[];
  /** What wrote the words down ("Whisper base, en; may have mistakes"), or why it couldn't. */
  wordsNote?: string;
  /** Recorded with the microphone in the message box. */
  voice?: boolean;
  /** The copy Resonant kept (data/chat-audio/<file>), which plays back at /api/chat-audio/<file>. */
  saved?: string;
  /** How long it is, as Resonant heard it. */
  seconds?: number;
}

/** The words in what Claude got about an audio file (server/hearing.ts wordsText, always last). */
export function heardWords(data: string): Pick<HeardFile, "words" | "wordsNote"> {
  const failed = data.match(/^Words: Resonant couldn't write down what was said: (.+)$/m);
  if (failed) return { words: [], wordsNote: `Couldn't write down the words: ${failed[1]}` };
  const head = data.match(/^Words \(([^\n]*)\):(.*)$/m);
  if (!head) return {};
  const note = head[1]!.replace(/ on this machine/, "");
  const rest = head[2]!.trim();
  if (rest === "none made out.") return { words: [], wordsNote: note };
  if (rest) return { words: [{ at: null, text: rest }], wordsNote: note };
  const after = data.slice(head.index! + head[0].length + 1).split("\n");
  const words = after.flatMap((line): { at: string | null; text: string }[] => {
    const m = line.match(/^(\d+:\d{2}) (.+)$/);
    return m ? [{ at: m[1]!, text: m[2]! }] : line.trim() ? [{ at: null, text: line.trim() }] : [];
  });
  return { words, wordsNote: note };
}

const HEARD_TITLE = / · heard$/;

export function heardFile(block: Block): HeardFile | null {
  const title = typeof block.title === "string" ? block.title : "";
  const data = (block.source as { type?: string; data?: unknown } | undefined)?.data;
  if (!HEARD_TITLE.test(title) || typeof data !== "string") return null;
  const name = title.replace(HEARD_TITLE, "");
  const where = data.match(/Saved on this machine at (.+)\.$/m)?.[1]?.split(/[\\/]/).pop();
  const len = data.split("\n", 1)[0]!.match(/\(((?:\d+:)?\d+:\d{2})\)/)?.[1];
  const seconds = len ? len.split(":").reduce((n, p) => n * 60 + Number(p), 0) : 0;
  const extra = { ...(seconds ? { seconds } : {}), ...(where && /^[0-9a-f-]{12}(\.[a-z0-9]{1,5})?$/.test(where) ? { saved: where } : {}), ...(/^A voice message\b/.test(data) ? { voice: true } : {}) };
  const ok = data.match(/^What Resonant heard[^:]*: (.+)$/m);
  if (ok) return { name, summary: ok[1], ok: true, ...heardWords(data), ...extra };
  const failed = data.match(/^Resonant couldn't listen to it: (.+)$/m);
  return { name, summary: failed ? failed[1] : "", ok: false, ...extra };
}

/** How Claude Code opens the summary it writes when it compacts a conversation. */
const COMPACT_SUMMARY = /^This session is being continued from a previous conversation/;

/** When a message was written: its saved timestamp, or now for one arriving live. */
function stamp(msg: RawMessage, live: boolean): number | undefined {
  const t = msg.timestamp ? Date.parse(msg.timestamp) : NaN;
  if (Number.isFinite(t)) return t;
  return live ? Date.now() : undefined;
}

export const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);

/** Hook events whose refusals land on a tool call's own result. */
const TOOL_HOOK_EVENTS = new Set(["PreToolUse", "PermissionRequest"]);

// How Claude Code words a tool call a hook refused (checked against Claude Code 2.1.332):
//   settings command hook  "PreToolUse:Bash hook error: [command hook 1]: <stderr>"
//   JSON deny / SDK hook   "PreToolUse:Write hook error: <permissionDecisionReason>"
//   mod tool.call deny     "<tool_use_error><reason></tool_use_error>", the reason usually
//                          starting "<plugin>: " by convention
const HOOK_REFUSAL = /^(?:PreToolUse|PermissionRequest):\S+ hook (?:error|blocking error[^:]*): (?:\[(?:[^[\]]|\[[^[\]]*\])*\]: )?/;
const TOOL_USE_ERROR = /^<tool_use_error>([\s\S]*)<\/tool_use_error>$/;

/** Who refused a tool call and why, from its error result; null for an ordinary failure. */
export function blockedBy(text: string, plugins: ReadonlySet<string> = new Set()): Blocked | null {
  const trimmed = text.trim();
  const hook = HOOK_REFUSAL.exec(trimmed);
  if (hook) return { plugin: null, reason: trimmed.slice(hook[0].length).trim() || "No reason given." };
  const inner = TOOL_USE_ERROR.exec(trimmed)?.[1].trim();
  if (inner) {
    for (const plugin of plugins) {
      if (inner.startsWith(`${plugin}: `)) return { plugin, reason: inner.slice(plugin.length + 2).trim() || "No reason given." };
    }
  }
  return null;
}

function clipLine(s: string, n: number) {
  return s.length > n ? s.slice(0, n) + "…" : s;
}

const NOTE = /^\s*<(?:resonant|clod)-note say="([^"]*)">[\s\S]*?<\/(?:resonant|clod)-note>\s*/;

/** Takes Resonant's notes for Claude (server/library.ts) off the front of a prompt. */
export function splitNotes(text: string): { notes: string[]; text: string } {
  const notes: string[] = [];
  // How full the context was (server/context.ts contextLine), the day in Keep (server/keep-note.ts) and Home gone stale (server/home-note.ts):
  // for Claude only, so they go quietly, wherever they sit (a regenerated or resent prompt can carry older ones too).
  text = withoutContextNotes(text);
  for (;;) {
    const m = NOTE.exec(text);
    if (!m) break;
    notes.push(m[1].replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
    text = text.slice(m[0].length);
  }
  return { notes, text };
}

// The server takes them out before a page sees them too (server/hidden-notes.ts); a new one goes in both.
const CONTEXT_NOTE = /<(resonant|clod)-(context|keep|home)\b[^>]*>[\s\S]*?<\/\1-\2>\s*/g;

/** A prompt without Resonant's notes on the context window, the day in Keep and Home gone stale, which are for Claude and never shown. */
export const withoutContextNotes = (text: string): string => text.replace(CONTEXT_NOTE, "");

const REPLY = /^\s*<(?:resonant|clod)-reply to="([^"]*)" of="([^"]*)">([\s\S]*?)<\/(?:resonant|clod)-reply>\s*/;
const unescape = (s: string) => s.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/** Takes the quote Resonant put in front of a reply (server/prompt.ts withReply) off a prompt. */
export function splitReply(text: string): { replyTo?: ReplyRef; text: string } {
  const m = REPLY.exec(text);
  if (!m) return { text };
  const part = m[2].startsWith("part of ");
  const replyTo: ReplyRef = { uuid: unescape(m[1]), role: m[2].endsWith("their message") ? "user" : "assistant", text: unescape(m[3]), ...(part ? { part } : {}) };
  return { replyTo, text: text.slice(m[0].length) };
}

/** Resonant's own artifact tool (server/artifacts.ts). */
export const ARTIFACT_TOOL = "mcp__resonant__artifact";
export const PREVIEW_TOOL = "mcp__resonant__preview";
/** Claude's reactions show on the message, not as a step. */
export const REACT_TOOL = "mcp__resonant__react";
export const isArtifact = (item: Item): item is ToolItem => item.kind === "tool" && item.name === ARTIFACT_TOOL;

/** Claude Code's own Artifact tool: pages on claude.ai (server/claude-artifacts.ts). */
export const CLAUDE_ARTIFACT_TOOL = "Artifact";
const CLAUDE_URL = /https:\/\/claude\.ai\/(?:code\/)?artifact\/([A-Za-z0-9_-]{6,80})/;

export interface ClaudePage {
  action: "publish" | "read";
  /** The live page on claude.ai. */
  url: string;
  /** Its id in Resonant's library (server/claude-artifacts.ts libraryId). */
  libraryId: string;
  /** The local file Claude published, if any. */
  file: string | null;
}

/** A claude.ai Artifact call that published or read a page, once it answered without an error. */
export function claudePageOf(item: Item): ClaudePage | null {
  if (item.kind !== "tool" || item.name !== CLAUDE_ARTIFACT_TOOL || !item.result || item.result.isError) return null;
  const i = item.input as Record<string, unknown>;
  const action = typeof i.action === "string" ? i.action : "publish";
  if (action !== "publish" && action !== "read") return null;
  if (action === "publish" && (i.asset === true || typeof i.file_path !== "string" || !/\.(html?|md|markdown|svg)$/i.test(i.file_path))) return null;
  if (action === "read" && (i.path !== undefined || i.paths !== undefined || i.type_url !== undefined)) return null;
  const m = (typeof i.url === "string" && CLAUDE_URL.exec(i.url)) || CLAUDE_URL.exec(item.result.text);
  if (!m) return null;
  const libraryId = `claude-${m[1].toLowerCase().replace(/[^a-z0-9-]/g, "-")}`.slice(0, 80);
  return { action, url: `https://claude.ai/artifact/${m[1]}`, libraryId, file: typeof i.file_path === "string" ? i.file_path : null };
}
export const isClaudePage = (item: Item): boolean => claudePageOf(item) !== null;
/**
 * Runs of two or more pictures sent one after another become one group (drawn as a grid);
 * everything else stays as it was.
 */
export function groupPictures<T extends Item>(items: T[]): (T | ToolItem[])[] {
  const out: (T | ToolItem[])[] = [];
  let run: ToolItem[] = [];
  const flush = () => {
    if (run.length > 1) out.push(run);
    else if (run.length) out.push(run[0] as T);
    run = [];
  };
  for (const item of items) {
    if (item.kind === "tool" && isSentPicture(item)) run.push(item);
    else {
      flush();
      out.push(item);
    }
  }
  flush();
  return out;
}

/** A file Claude sent the person (server/sent-files.ts); it shows like an artifact. */
export const SEND_FILE_TOOL = "mcp__resonant__send_file";
export const VOICE_NOTE_TOOL = "mcp__resonant__voice_note";
/** Tools whose result is a file card in the conversation. */
export const isSentFile = (name: string) => name === SEND_FILE_TOOL || name === VOICE_NOTE_TOOL;
/** The agent asking Resonant what this machine has (server/agent-space.ts). */
export const SPACE_TOOL = "mcp__resonant__space";
export const BACKGROUND_TOOL = "mcp__resonant__background";
const isShown = (item: Item): item is ToolItem => item.kind === "tool" && (item.name === ARTIFACT_TOOL || isSentFile(item.name) || isClaudePage(item));

export interface ArtifactVersion {
  id: string;
  title: string;
  mode: "show" | "keep";
  type: "html" | "svg" | "markdown" | "code";
  content: string;
  language?: string;
  /** The tool call that made this version; for the person's own versions, a stand-in key. */
  toolId: string;
  /** 1-based. */
  version: number;
  /** Who wrote it. Absent means Claude. */
  by?: "claude" | "you";
  /** Kept by the person from something Claude only showed; "claude.ai": a page published to or read from claude.ai. */
  from?: "show" | "file" | "reply" | "claude.ai";
  /** For pages from claude.ai: the live page there. */
  url?: string;
}

/** Reads one artifact call. Null when its input isn't usable. */
export function artifactOf(tool: ToolItem): Omit<ArtifactVersion, "version"> | null {
  const i = tool.input as Record<string, unknown>;
  if (typeof i.content !== "string" || typeof i.id !== "string") return null;
  const type = ["html", "svg", "markdown", "code"].includes(String(i.type)) ? (i.type as ArtifactVersion["type"]) : "code";
  return {
    id: i.id,
    title: typeof i.title === "string" && i.title.trim() ? i.title : i.id,
    mode: i.mode === "keep" ? "keep" : "show",
    type,
    content: i.content,
    language: typeof i.language === "string" ? i.language : undefined,
    toolId: tool.id,
  };
}

function resultImages(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  const out: string[] = [];
  for (const c of content as Block[]) {
    if (c?.type === "image" && c.source?.type === "base64" && c.source.data) out.push(`data:${c.source.media_type ?? "image/png"};base64,${c.source.data}`);
  }
  return out;
}

function flatten(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((c: { type?: string; text?: string }) => (c?.type === "text" ? c.text ?? "" : c?.type ? `[${c.type}]` : ""))
      .join("\n");
  }
  return content == null ? "" : JSON.stringify(content, null, 2);
}

export function formatDuration(ms: number): string {
  const s = ms / 1000;
  if (s < 10) return `${s.toFixed(1)}s`;
  if (s < 60) return `${Math.round(s)}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${Math.round(s - m * 60)}s`;
}

/** The short path of a file, relative to the session folder when inside it. */
export function shortPath(path: unknown, cwd?: string | null): string {
  if (typeof path !== "string") return "";
  if (cwd) {
    const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
    const base = norm(cwd) + "/";
    const full = norm(path);
    if (full.toLowerCase().startsWith(base.toLowerCase())) return full.slice(base.length);
  }
  return path;
}

/** A one-line description of a tool call, e.g. "npm test". */
export function toolSummary(name: string, input: unknown, cwd?: string | null): string {
  const i = (input ?? {}) as Record<string, unknown>;
  const clip = (s: string) => (s.length > 160 ? s.slice(0, 160) + "…" : s);
  // Claude Code's own worktree tools: which worktree, and whether it stayed on disk.
  if (name === "EnterWorktree") return typeof i.name === "string" ? i.name : typeof i.path === "string" ? shortPath(i.path, cwd) : "";
  if (name === "ExitWorktree") return i.action === "remove" ? "and removed it" : "kept on disk";
  if (name === BACKGROUND_TOOL) return i.remove ? "took it away" : typeof i.picture === "string" ? shortPath(i.picture, cwd) : typeof i.strength === "string" ? i.strength : "";
  if (typeof i.file_path === "string") return shortPath(i.file_path, cwd);
  if (typeof i.notebook_path === "string") return shortPath(i.notebook_path, cwd);
  if (typeof i.command === "string") return clip(i.command.split("\n")[0]);
  if (typeof i.pattern === "string") return clip(`${i.pattern}${typeof i.path === "string" ? ` in ${shortPath(i.path, cwd)}` : ""}`);
  if (typeof i.description === "string") return clip(i.description);
  // AskUserQuestion: the first question.
  if (Array.isArray(i.questions) && typeof (i.questions[0] as { question?: unknown } | undefined)?.question === "string") return clip((i.questions[0] as { question: string }).question);
  for (const k of ["url", "query", "prompt", "skill", "subject"]) if (typeof i[k] === "string") return clip(i[k] as string);
  return "";
}

export type ResultItem = Extract<Item, { kind: "result" }>;

/** The last finished turn's time and writing speed, when this page saw it end. */
export function lastTurnSpeed(items: readonly Item[]): { ms: number; tokens?: number; perSecond?: number } | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind !== "result") continue;
    if (!it.durationMs) return null;
    const writing = it.apiMs || it.durationMs;
    const perSecond = it.outTokens && writing >= 1000 ? Math.round(it.outTokens / (writing / 1000)) : undefined;
    return { ms: it.durationMs, ...(it.outTokens ? { tokens: it.outTokens } : {}), ...(perSecond ? { perSecond } : {}) };
  }
  return null;
}

/** "42s · 61 tokens a second": how long the last turn took and how fast it wrote. */
export function speedText(s: { ms: number; tokens?: number; perSecond?: number }): string {
  const parts = [formatDuration(s.ms)];
  if (s.perSecond) parts.push(`${s.perSecond.toLocaleString("en-GB")} tokens a second`);
  else if (s.tokens) parts.push(`${s.tokens.toLocaleString("en-GB")} tokens`);
  return parts.join(" · ");
}

/**
 * How much of Claude's work the conversation shows, chosen per device (toolCalls.ts):
 * every step, only the steps still running or that failed, or only Claude's replies.
 * Approvals, questions, artifacts, sent files and failed turns always show.
 */
export type ToolCalls = "all" | "failed" | "final";

/** A step "Hide successful" leaves out: a tool call that finished without trouble. */
function quietStep(item: Item): boolean {
  if (item.kind !== "tool" || !item.result || item.result.isError || item.result.blocked) return false;
  // Subagents, Claude's plan and what it shows or sends the person are more than a step.
  if (item.name === "Agent" || item.name === "Task" || item.name === "TodoWrite" || isShown(item)) return false;
  return true;
}

/** What the timeline draws: single items, and each turn's work folded into one group. */
export type TimelineBlock =
  /** `pictures`: two or more pictures Claude sent one after another, drawn as one grid (item is the first). */
  | { kind: "item"; item: Item; pictures?: ToolItem[] }
  /** `hidden`: steps left out by the "Tool calls in chat" setting. */
  | { kind: "work"; key: string; items: Item[]; result: ResultItem | null; live: boolean; hidden?: number }
  | { kind: "answer"; item: Extract<Item, { kind: "assistant" }>; edits: ToolItem[]; result: ResultItem | null };

/**
 * Splits the main thread into turns (a prompt and everything after it). In a finished turn,
 * each reply stays on show, and the tools and thinking before it fold into a "work" group
 * above it. The turn still running stays open, in order.
 */
export function toBlocks(items: Item[], busy: boolean, opts: { hideThinking?: boolean; toolCalls?: ToolCalls } = {}): TimelineBlock[] {
  const toolCalls = opts.toolCalls ?? "all";
  const blocks: TimelineBlock[] = [];
  const segments: Item[][] = [[]];
  const opensTurn = (i: Item | undefined) =>
    i?.kind === "user" || i?.kind === "wake" || (i?.kind === "notice" && Boolean(i.opens)) || (i?.kind === "agent_back" && Boolean(i.boundary));
  for (const item of items) {
    if (opensTurn(item)) {
      segments.push([item]);
    } else segments[segments.length - 1].push(item);
  }
  segments.forEach((segment, index) => {
    const isLast = index === segments.length - 1;
    const live = isLast && busy;
    const rest = opensTurn(segment[0]) ? segment.slice(1) : segment;
    if (opensTurn(segment[0])) blocks.push({ kind: "item", item: segment[0] });
    const notices = rest.filter((i) => i.kind === "notice" || i.kind === "compact" || i.kind === "agent_back");
    const results = rest.filter((i): i is ResultItem => i.kind === "result");
    const result = results[results.length - 1] ?? null;
    const body = rest.filter(
      (i) =>
        i.kind !== "notice" &&
        i.kind !== "compact" &&
        i.kind !== "agent_back" &&
        i.kind !== "result" &&
        !(i.kind === "tool" && i.name === REACT_TOOL) &&
        !(opts.hideThinking && i.kind === "thinking"),
    );
    // A finished turn shows each thing Claude said on its own, with the work before it folded
    // above it: worked, a reply, worked again, the next reply. "Final reply only" keeps just the
    // last reply. The turn still running stays open, in order.
    const chunks: { work: Item[]; answer: Extract<Item, { kind: "assistant" }> | null }[] = [];
    if (live) chunks.push({ work: body, answer: null });
    else if (toolCalls === "final") {
      const last = body[body.length - 1];
      chunks.push(last?.kind === "assistant" ? { work: body.slice(0, -1), answer: last } : { work: body, answer: null });
    } else {
      let work: Item[] = [];
      for (const i of body) {
        if (i.kind === "assistant") {
          chunks.push({ work, answer: i });
          work = [];
        } else work.push(i);
      }
      if (work.length || !chunks.length) chunks.push({ work, answer: null });
    }
    // With one stretch of work, it says how long the whole turn took; split up, each says its steps.
    const timed = chunks.filter((c) => c.work.length).length <= 1;
    chunks.forEach((chunk, c) => {
      let work = chunk.work;
      // A finished turn's artifacts and sent files stay on show above the reply, not folded into the work.
      const shown = live ? [] : work.filter(isShown);
      if (shown.length) work = work.filter((i) => !isShown(i));
      const key = work.length ? `w-${work[0].key}` : "";
      let hidden = 0;
      if (toolCalls === "failed") {
        const kept = work.filter((i) => !quietStep(i));
        hidden = work.filter((i) => i.kind === "tool").length - kept.filter((i) => i.kind === "tool").length;
        work = kept;
      } else if (toolCalls === "final") {
        // Only what Claude is doing right now, while it works; nothing once it has answered.
        const now = live ? [...work].reverse().find((i) => i.kind === "tool") : undefined;
        work = now ? [now] : [];
      }
      const lastChunk = c === chunks.length - 1;
      if (work.length || (hidden && !live)) {
        blocks.push({ kind: "work", key: key || `w-${chunk.answer?.key ?? segment[0]?.key ?? index}`, items: work, result: timed ? result : null, live, hidden: hidden || undefined });
      }
      for (const run of groupPictures(shown)) blocks.push(Array.isArray(run) ? { kind: "item", item: run[0], pictures: run } : { kind: "item", item: run });
      if (chunk.answer) {
        const edits: ToolItem[] = [];
        const walk = (list: Item[]) => {
          for (const i of list) if (i.kind === "tool") (EDIT_TOOLS.has(i.name) && !i.result?.isError && edits.push(i), walk(i.children));
        };
        walk(work);
        blocks.push({ kind: "answer", item: chunk.answer, edits, result: lastChunk ? result : null });
      }
    });
    if (result && !result.ok) blocks.push({ kind: "item", item: result });
    for (const n of notices) blocks.push({ kind: "item", item: n });
  });
  return blocks;
}

/** "Opus 5.5" from "claude-opus-5-5-20261001", "Haiku 3.5" from "claude-3-5-haiku-…". */
export function modelName(id: string): string {
  const family = /(opus|sonnet|haiku|fable)/i.exec(id)?.[1];
  if (!family) return id;
  const nums = id
    .replace(/\[.*\]$/, "")
    .split(/[-_]/)
    .filter((p) => /^\d{1,2}$/.test(p));
  const name = family[0].toUpperCase() + family.slice(1).toLowerCase();
  return nums.length ? `${name} ${nums.slice(0, 2).join(".")}` : name;
}
