// Turns Claude Code messages (saved history and live SDK messages) into a list of
// things to show: prompts, assistant text, thinking, and tool calls with their results.
// Messages a subagent produced (parent_tool_use_id set) nest under the Agent call that
// started it.

export interface ToolItem {
  kind: "tool";
  key: string;
  id: string;
  name: string;
  input: Record<string, unknown>;
  result: ToolResult | null;
  /** Subagent messages, for Agent/Task calls. */
  children: Item[];
}

export type Item =
  | { kind: "user"; key: string; text: string; images: string[]; uuid?: string }
  | { kind: "assistant"; key: string; text: string; uuid?: string }
  | { kind: "thinking"; key: string; text: string }
  | ToolItem
  | { kind: "result"; key: string; ok: boolean; text: string; durationMs: number | null }
  /** A dim line: a mod's log line (source = plugin) or a notice from Claude Code itself. */
  | { kind: "notice"; key: string; text: string; source?: string; warning?: boolean };

export interface ToolResult {
  text: string;
  isError: boolean;
}

interface Block {
  type: string;
  text?: string;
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
  parent_tool_use_id?: string | null;
  message?: { content?: unknown };
  subtype?: string;
  plugin?: string;
  text?: string;
  content?: string;
  level?: string;
  is_error?: boolean;
  result?: string;
  errors?: string[];
  duration_ms?: number;
  total_cost_usd?: number;
}

export class Transcript {
  items: Item[] = [];
  /** The newest TodoWrite call; older ones collapse to one line. */
  latestTodoId: string | null = null;
  private tools = new Map<string, ToolItem>();
  private seen = new Set<string>();
  private n = 0;

  /** Add one message. Returns true if anything visible changed. */
  add(raw: unknown, live: boolean): boolean {
    const msg = raw as RawMessage;
    if (!msg || typeof msg !== "object") return false;
    if (msg.uuid && this.seen.has(msg.uuid)) return false;
    const parent = msg.parent_tool_use_id ? this.tools.get(msg.parent_tool_use_id) : undefined;
    if (msg.parent_tool_use_id && !parent) return false; // its Agent call isn't loaded
    if (msg.uuid) this.seen.add(msg.uuid);
    const target = parent ? parent.children : this.items;

    if (msg.type === "user") return this.addUser(msg, target, live, Boolean(parent));
    if (msg.type === "assistant") return this.addAssistant(msg, target);
    if (msg.type === "system" && !parent) return this.addSystem(msg);
    if (msg.type === "result" && !parent) {
      const ok = !msg.is_error && msg.subtype === "success";
      const parts: string[] = [];
      if (!ok) parts.push(msg.errors?.join("; ") || msg.result || msg.subtype || "The turn ended with an error");
      if (msg.duration_ms) parts.push(formatDuration(msg.duration_ms));
      if (msg.total_cost_usd) parts.push(`$${msg.total_cost_usd.toFixed(2)}`);
      this.items.push({ kind: "result", key: this.key(), ok, text: parts.join(" · "), durationMs: msg.duration_ms ?? null });
      return true;
    }
    return false;
  }

  /** Mod log lines and Claude Code's own notices. Toasts and status lines are shown elsewhere. */
  private addSystem(msg: RawMessage): boolean {
    if (msg.subtype === "ui_log" && typeof msg.text === "string" && msg.text.trim()) {
      this.items.push({ kind: "notice", key: this.key(), text: msg.text, source: msg.plugin });
      return true;
    }
    // "info" is transcript-mode detail in the terminal; the other levels are shown there too.
    if (msg.subtype === "informational" && typeof msg.content === "string" && msg.content.trim() && msg.level !== "info") {
      this.items.push({ kind: "notice", key: this.key(), text: msg.content, warning: msg.level === "warning" });
      return true;
    }
    return false;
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

  /** Every kept artifact's versions, by id, oldest first. Failed calls don't count. */
  artifacts(): Map<string, ArtifactVersion[]> {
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
    // Live prompts arrive as our own echo; skip the SDK's replay of them.
    const showPrompt = !live || msg.local;
    if (typeof content === "string") {
      if (showPrompt && !nested) return this.pushUser(target, content, [], msg.uuid);
      return false;
    }
    if (!Array.isArray(content)) return false;
    let changed = false;
    const texts: string[] = [];
    const images: string[] = [];
    for (const block of content as Block[]) {
      if (block.type === "tool_result" && block.tool_use_id) {
        const tool = this.tools.get(block.tool_use_id);
        if (tool) {
          tool.result = { text: flatten(block.content), isError: Boolean(block.is_error) };
          changed = true;
        }
      } else if (block.type === "text" && block.text) {
        texts.push(block.text);
      } else if (block.type === "image" && block.source?.type === "base64" && block.source.data) {
        images.push(`data:${block.source.media_type ?? "image/png"};base64,${block.source.data}`);
      }
    }
    if (showPrompt && !nested && (texts.length || images.length)) {
      changed = this.pushUser(target, texts.join("\n\n"), images, msg.uuid) || changed;
    }
    return changed;
  }

  private addAssistant(msg: RawMessage, target: Item[]): boolean {
    const content = msg.message?.content;
    let changed = false;
    for (const block of Array.isArray(content) ? (content as Block[]) : []) {
      if (block.type === "text" && block.text?.trim()) {
        // The saved line's uuid, so a search hit can scroll to this reply.
        target.push({ kind: "assistant", key: this.key(), text: block.text, uuid: msg.uuid });
        changed = true;
      } else if (block.type === "thinking" && block.thinking?.trim()) {
        target.push({ kind: "thinking", key: this.key(), text: block.thinking });
        changed = true;
      } else if (block.type === "tool_use" && block.id) {
        const tool: ToolItem = {
          kind: "tool",
          key: this.key(),
          id: block.id,
          name: block.name ?? "tool",
          input: (block.input ?? {}) as Record<string, unknown>,
          result: null,
          children: [],
        };
        this.tools.set(block.id, tool);
        if (tool.name === "TodoWrite" && target === this.items) this.latestTodoId = tool.id;
        target.push(tool);
        changed = true;
      }
    }
    return changed;
  }

  private pushUser(target: Item[], text: string, images: string[], uuid?: string): boolean {
    const trimmed = text.trim();
    // Claude Code stores some internal notes as user messages; hide them.
    if (!images.length && /^<(command-|local-command|system-reminder|bash-|task-notification)/.test(trimmed)) return false;
    if (!trimmed && !images.length) return false;
    // Opening a session mid-turn: the saved history may already hold this prompt.
    if (target.slice(-8).some((i) => i.kind === "user" && i.text === text)) return false;
    target.push({ kind: "user", key: this.key(), text, images, uuid });
    return true;
  }

  private key() {
    return `i${this.n++}`;
  }
}

export const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);

/** Clod's own artifact tool (server/artifacts.ts). */
export const ARTIFACT_TOOL = "mcp__clod__artifact";
export const isArtifact = (item: Item): item is ToolItem => item.kind === "tool" && item.name === ARTIFACT_TOOL;

export interface ArtifactVersion {
  id: string;
  title: string;
  mode: "show" | "keep";
  type: "html" | "svg" | "markdown" | "code";
  content: string;
  language?: string;
  /** The tool call that made this version. */
  toolId: string;
  /** 1-based. */
  version: number;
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
  if (typeof i.file_path === "string") return shortPath(i.file_path, cwd);
  if (typeof i.notebook_path === "string") return shortPath(i.notebook_path, cwd);
  if (typeof i.command === "string") return clip(i.command.split("\n")[0]);
  if (typeof i.pattern === "string") return clip(`${i.pattern}${typeof i.path === "string" ? ` in ${shortPath(i.path, cwd)}` : ""}`);
  if (typeof i.description === "string") return clip(i.description);
  for (const k of ["url", "query", "prompt", "skill", "subject"]) if (typeof i[k] === "string") return clip(i[k] as string);
  return "";
}

export type ResultItem = Extract<Item, { kind: "result" }>;

/** What the timeline draws: single items, and each turn's work folded into one group. */
export type TimelineBlock =
  | { kind: "item"; item: Item }
  | { kind: "work"; key: string; items: Item[]; result: ResultItem | null; live: boolean }
  | { kind: "answer"; item: Extract<Item, { kind: "assistant" }>; edits: ToolItem[]; result: ResultItem | null };

/**
 * Splits the main thread into turns (a prompt and everything after it). In a finished turn,
 * the tools, thinking and in-between text before Claude's last reply fold into one "work"
 * group; the last reply stays on show. The turn still running stays open, in order.
 */
export function toBlocks(items: Item[], busy: boolean): TimelineBlock[] {
  const blocks: TimelineBlock[] = [];
  const segments: Item[][] = [[]];
  for (const item of items) {
    if (item.kind === "user") {
      segments.push([item]);
    } else segments[segments.length - 1].push(item);
  }
  segments.forEach((segment, index) => {
    const isLast = index === segments.length - 1;
    const live = isLast && busy;
    const rest = segment[0]?.kind === "user" ? segment.slice(1) : segment;
    if (segment[0]?.kind === "user") blocks.push({ kind: "item", item: segment[0] });
    const notices = rest.filter((i) => i.kind === "notice");
    const results = rest.filter((i): i is ResultItem => i.kind === "result");
    const result = results[results.length - 1] ?? null;
    const body = rest.filter((i) => i.kind !== "notice" && i.kind !== "result");
    const last = body[body.length - 1];
    const answer = !live && last?.kind === "assistant" ? last : null;
    let work = answer ? body.slice(0, -1) : body;
    // A finished turn's artifacts stay on show above the reply, not folded into the work.
    const shown = live ? [] : work.filter(isArtifact);
    if (shown.length) work = work.filter((i) => !isArtifact(i));
    if (work.length) blocks.push({ kind: "work", key: `w-${work[0].key}`, items: work, result, live });
    for (const a of shown) blocks.push({ kind: "item", item: a });
    if (answer) {
      const edits: ToolItem[] = [];
      const walk = (list: Item[]) => {
        for (const i of list) if (i.kind === "tool") (EDIT_TOOLS.has(i.name) && !i.result?.isError && edits.push(i), walk(i.children));
      };
      walk(work);
      blocks.push({ kind: "answer", item: answer, edits, result });
    }
    if (result && !result.ok) blocks.push({ kind: "item", item: result });
    for (const n of notices) blocks.push({ kind: "item", item: n });
  });
  return blocks;
}
