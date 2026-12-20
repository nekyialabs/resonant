// The conversation as the page draws it. Reading Claude Code's messages into items is shared
// with the server (server/transcript-items.ts); this file adds how the timeline groups them.

import { isSentPicture } from "./sentFiles";
import { EDIT_TOOLS, REACT_TOOL, formatDuration, isShown, type Item, type ResultItem, type ToolItem } from "../../server/transcript-items";

export * from "../../server/transcript-items";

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
