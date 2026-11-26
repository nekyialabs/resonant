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
  | { kind: "user"; key: string; text: string; images: string[] }
  | { kind: "assistant"; key: string; text: string }
  | { kind: "thinking"; key: string; text: string }
  | ToolItem
  | { kind: "result"; key: string; ok: boolean; text: string }
  | { kind: "notice"; key: string; text: string };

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
    if (msg.uuid) {
      if (this.seen.has(msg.uuid)) return false;
      this.seen.add(msg.uuid);
    }
    const parent = msg.parent_tool_use_id ? this.tools.get(msg.parent_tool_use_id) : undefined;
    if (msg.parent_tool_use_id && !parent) return false; // its Agent call isn't loaded
    const target = parent ? parent.children : this.items;

    if (msg.type === "user") return this.addUser(msg, target, live, Boolean(parent));
    if (msg.type === "assistant") return this.addAssistant(msg, target);
    if (msg.type === "result" && !parent) {
      const ok = !msg.is_error && msg.subtype === "success";
      const parts: string[] = [];
      if (!ok) parts.push(msg.errors?.join("; ") || msg.result || msg.subtype || "The turn ended with an error");
      if (msg.duration_ms) parts.push(formatDuration(msg.duration_ms));
      if (msg.total_cost_usd) parts.push(`$${msg.total_cost_usd.toFixed(2)}`);
      this.items.push({ kind: "result", key: this.key(), ok, text: parts.join(" · ") });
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
      if (showPrompt && !nested) return this.pushUser(target, content, []);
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
      changed = this.pushUser(target, texts.join("\n\n"), images) || changed;
    }
    return changed;
  }

  private addAssistant(msg: RawMessage, target: Item[]): boolean {
    const content = msg.message?.content;
    let changed = false;
    for (const block of Array.isArray(content) ? (content as Block[]) : []) {
      if (block.type === "text" && block.text?.trim()) {
        target.push({ kind: "assistant", key: this.key(), text: block.text });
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

  private pushUser(target: Item[], text: string, images: string[]): boolean {
    const trimmed = text.trim();
    // Claude Code stores some internal notes as user messages; hide them.
    if (!images.length && /^<(command-|local-command|system-reminder|bash-|task-notification)/.test(trimmed)) return false;
    if (!trimmed && !images.length) return false;
    // Opening a session mid-turn: the saved history may already hold this prompt.
    if (target.slice(-8).some((i) => i.kind === "user" && i.text === text)) return false;
    target.push({ kind: "user", key: this.key(), text, images });
    return true;
  }

  private key() {
    return `i${this.n++}`;
  }
}

export const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);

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
  if (s < 60) return `${s.toFixed(1)}s`;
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
