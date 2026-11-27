// The block Claude is writing right now when it isn't reply text: a thought, or a tool call
// whose input is still arriving (an Edit's new text, a Write's file, a command). Claude Code
// streams these as content_block_start / _delta events; the finished block then arrives as an
// assistant message and takes this one's place. Kept outside the conversation's state, like
// the reply text (DraftStore), and drawn at most once a frame by LiveWork alone.

export type LiveBlock = { kind: "thinking"; text: string; tokens: number } | { kind: "tool"; id: string; name: string; json: string };

export class LiveStore {
  private block: LiveBlock | null = null;
  private frame = 0;
  private listener: ((block: LiveBlock | null) => void) | null = null;

  /** Reads one stream_event. Text deltas are the DraftStore's; everything else lands here. */
  event(
    ev:
      | { type?: string; content_block?: { type?: string; id?: string; name?: string }; delta?: { type?: string; thinking?: string; partial_json?: string } }
      | undefined,
  ) {
    if (!ev) return;
    if (ev.type === "message_start") return this.reset();
    if (ev.type === "content_block_start") {
      const b = ev.content_block;
      if (b?.type === "thinking" || b?.type === "redacted_thinking") this.set({ kind: "thinking", text: "", tokens: 0 });
      else if (b?.type === "tool_use" && b.id) this.set({ kind: "tool", id: b.id, name: b.name ?? "tool", json: "" });
      else if (b?.type === "text") this.reset();
      return;
    }
    if (ev.type !== "content_block_delta" || !this.block) return;
    const d = ev.delta;
    if (d?.type === "thinking_delta" && this.block.kind === "thinking" && d.thinking) {
      this.block = { ...this.block, text: this.block.text + d.thinking };
      this.later();
    } else if (d?.type === "input_json_delta" && this.block.kind === "tool" && d.partial_json) {
      this.block = { ...this.block, json: this.block.json + d.partial_json };
      this.later();
    }
  }

  /** Claude Code's estimate while thinking is hidden from the stream (system thinking_tokens). */
  thinkingTokens(total: number) {
    const b = this.block;
    if (b && b.kind !== "thinking") return;
    this.block = b ? { ...b, tokens: total } : { kind: "thinking", text: "", tokens: total };
    this.later();
  }

  /** The block finished (its whole message arrived), a new message started, or the turn ended. */
  reset() {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    if (this.block === null) return;
    this.block = null;
    this.listener?.(null);
  }

  /** A finished message arrived: drop the live block it carries (all of them do but a tool still being written elsewhere). */
  finished(message: { message?: { content?: unknown } }) {
    const b = this.block;
    if (!b) return;
    const content = Array.isArray(message.message?.content) ? (message.message!.content as { type?: string; id?: string }[]) : [];
    if (
      b.kind === "tool"
        ? content.some((c) => c.type === "tool_use" && c.id === b.id)
        : content.some((c) => c.type === "thinking" || c.type === "redacted_thinking")
    )
      this.reset();
  }

  listen(fn: (block: LiveBlock | null) => void) {
    this.listener = fn;
    fn(this.block);
    return () => {
      if (this.listener === fn) this.listener = null;
    };
  }

  private set(block: LiveBlock) {
    this.block = block;
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.listener?.(block);
  }

  private later() {
    if (!this.frame) this.frame = requestAnimationFrame(this.flush);
  }

  private flush = () => {
    this.frame = 0;
    this.listener?.(this.block);
  };
}

/**
 * Reads JSON that is still arriving: closes what is open (a string, arrays, objects) and drops
 * a half-written key or value, so `{"file_path":"a.ts","new_string":"con` reads as
 * {file_path: "a.ts", new_string: "con"}. Returns {} when nothing usable has arrived yet.
 */
export function partialJson(text: string): Record<string, unknown> {
  const src = text.trim();
  if (!src) return {};
  try {
    const whole = JSON.parse(src);
    return whole && typeof whole === "object" && !Array.isArray(whole) ? whole : {};
  } catch {
    // still arriving
  }
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  let escStart = -1;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === "\\") ((escaped = true), (escStart = i));
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "{") stack.push("}");
    else if (c === "[") stack.push("]");
    else if (c === "}" || c === "]") stack.pop();
  }
  let body = src;
  if (inString) {
    // A half-written escape ("\" or "\u00") would break the string: cut it.
    if (escaped || (escStart >= 0 && /^\\u[0-9a-fA-F]{0,3}$/.test(src.slice(escStart)))) body = body.slice(0, escStart);
    body += '"';
  }
  const closers = stack.reverse().join("");
  // Try as is, then without a dangling key, colon or comma at the end.
  const tries = [body, body.replace(/,\s*$/, ""), body.replace(/,?\s*"[^"]*"\s*:?\s*$/, ""), body.replace(/,?\s*"[^"]*"\s*:\s*[^,{}[\]"]*$/, "")];
  for (const t of tries) {
    try {
      const v = JSON.parse(t + closers);
      if (v && typeof v === "object" && !Array.isArray(v)) return v;
    } catch {
      // try the next
    }
  }
  return {};
}
