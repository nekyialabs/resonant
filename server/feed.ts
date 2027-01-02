// The ready-made message feed: a conversation as rows an app can draw without reading Claude
// Code's messages itself. Built from the same items the page shows (transcript-items.ts), so the
// page and an app never disagree, and a change in Claude Code's format is fixed here, once.
//
// History comes from GET /api/sessions/:id/feed (feed-routes.ts), page by page; live changes come
// on the socket as "feed" events to a socket that subscribed with feed: 1 (feed-live.ts).
// The shapes are versioned: a change an older app can't read raises FEED_VERSION. Adding a field
// or a row kind doesn't (an app skips kinds it doesn't know). See docs/feed.md.

import { QUESTION_TOOL, questionsOf } from "./answers.js";
import { agentView, AGENT_TOOLS, type AgentState } from "./agent-view.js";
import { gifLabel } from "./gif-ref.js";
import type { UserQuestion } from "./protocol.js";
import { kindOf, sentOf, sentText, type SentKind } from "./sent-ref.js";
import {
  ARTIFACT_TOOL,
  artifactOf,
  claudePageOf,
  isSentFile,
  modelName,
  REACT_TOOL,
  toolSummary,
  VOICE_NOTE_TOOL,
  type HeardFile,
  type Item,
  type ReplyRef,
  type ToolItem,
} from "./transcript-items.js";

export const FEED_VERSION = 1;

/** How much of a tool's output a row carries; the rest is the side panel's. */
export const OUTPUT_CHARS = 2000;

interface RowBase {
  /** Stable for the same message: history and live rows for it share it, so an app merges by id. */
  id: string;
  /** The id of the row that opened this turn (a prompt, a wake, a "reported back" line), or null. */
  turn: string | null;
  /** When it was written, ms since 1970, when known. */
  at?: number;
}

/** An audio file sent in chat, as Resonant heard it. */
export interface FeedHeard {
  name: string;
  /** The one-line summary, or why Resonant couldn't listen. */
  summary: string;
  ok: boolean;
  /** Recorded with the microphone (a voice note). */
  voice: boolean;
  seconds?: number;
  /** What was said, with when each stretch starts ("0:09") when there were several. */
  words?: { at: string | null; text: string }[];
  /** The kept copy, under the machine's API base (/api or /api/m/<machine>): "/chat-audio/<file>". */
  path?: string;
}

/** A tool call folded to one line. */
export interface FeedTool {
  toolId: string;
  /** Claude Code's name for the tool: "Bash", "Edit", "mcp__server__tool". */
  name: string;
  /** What it was called on, in a few words: "npm test", "src/app.ts". */
  summary: string;
  state: "running" | "waiting" | "done" | "failed" | "blocked";
  startedAt?: number;
  endedAt?: number;
  /** The start of what it returned (OUTPUT_CHARS at most); cut says there was more. */
  output?: string;
  cut?: boolean;
  /** Pictures it returned (a preview screenshot); not carried in the feed. */
  pictures?: number;
  /** A hook or a mod stopped it. plugin: the mod's name, or null for a settings hook. */
  blocked?: { plugin: string | null; reason: string };
  /** While it waits for the person: the permission request's id (permission_request on the socket). */
  ask?: string;
  /** For a subagent (Agent or Task call). */
  agent?: FeedAgent;
}

export interface FeedAgent {
  description: string;
  type: string | null;
  model: string | null;
  background: boolean;
  state: AgentState;
  /** Steps it took that this machine has seen. */
  steps: number;
  durationMs: number | null;
  tokens: number | null;
}

export type FeedRow = RowBase &
  (
    | { kind: "you"; uuid?: string; text: string; pictures: string[]; files: string[]; heard: FeedHeard[]; replyTo?: ReplyRef }
    | { kind: "agent"; uuid?: string; text: string; model?: string; modelName?: string }
    /** Folded: line is the first line, text all of it. */
    | { kind: "thinking"; line: string; text: string }
    | ({ kind: "tool" } & FeedTool)
    /** Claude's multiple-choice questions (AskUserQuestion). answer: what came back, once answered. */
    | ({ kind: "question"; questions: UserQuestion[]; answer?: string } & Pick<FeedTool, "toolId" | "state" | "ask" | "startedAt" | "endedAt">)
    /** Claude's plan (TodoWrite). */
    | { kind: "plan"; toolId: string; todos: { content: string; status: string }[] }
    /** A file Claude sent (send_file), or a voice note it recorded (voice_note). path is under the machine's API base. */
    | { kind: "file"; toolId: string; name: string; mime: string; bytes: number; fileKind: SentKind; path: string; voice: boolean; note?: string }
    /** An artifact Claude showed or kept; its content is at /sessions/<id>/artifacts. */
    | { kind: "artifact"; toolId: string; artifactId: string; title: string; type: string; mode: "show" | "keep" }
    /** A page Claude published to or read from claude.ai. */
    | { kind: "page"; toolId: string; url: string; action: "publish" | "read" }
    /** A turn nobody typed here: a routine, a background task's notice, a slash command, or unknown. */
    | { kind: "wake"; source: "routine" | "task" | "command" | "unseen"; name?: string; why?: string; prompt?: string; uuid?: string }
    /** A dim line: Resonant's note, a mod's log line (source = its plugin) or Claude Code's notice. */
    | { kind: "notice"; text: string; source?: string; warning?: boolean }
    /** The conversation was compacted. active: still compacting. */
    | { kind: "compact"; before?: number; after?: number; auto?: boolean; active?: boolean; failed?: string }
    /** A background agent reported back. */
    | { kind: "agent_back"; toolId: string; description: string; status: "completed" | "failed" | "stopped" }
    /** A turn ended (live only: Claude Code doesn't save these). */
    | { kind: "end"; ok: boolean; text: string; durationMs: number | null }
  );

/** A live change to the feed (the "feed" event on the socket). */
export interface FeedUpdate {
  v: typeof FEED_VERSION;
  /** New rows and changed ones: replace a row with the same id, add the rest at the end, in order. */
  rows?: FeedRow[];
  /** Rows to take away (Regenerate dropped the last turn). */
  removed?: string[];
  /** Claude's reply as it streams in, before its row arrives: append, or start again (reset). */
  draft?: { append?: string; reset?: true };
  /** Too much changed to say row by row: fetch the history again. */
  reload?: true;
}

export interface RowOptions {
  /** The session is working now (an Agent call with no answer yet is running only then). */
  busy?: boolean;
  /** Pending permission requests, by the tool call they're for. */
  asks?: ReadonlyMap<string, string>;
  /**
   * Put in front of ids made up for messages with no id of their own, so they can't clash with
   * another page's or the live feed's.
   */
  scope?: string;
}

/** What opens a turn, as the page's timeline reads it (web/src/transcript.ts toBlocks). */
export const opensTurn = (i: Item): boolean =>
  i.kind === "user" || i.kind === "wake" || (i.kind === "notice" && Boolean(i.opens)) || (i.kind === "agent_back" && i.boundary);

/** A row's id from its item's key. Keys like "i12" are only unique within one read. */
export const rowId = (key: string, scope = ""): string => (scope && /^i\d+$/.test(key) ? `${scope}:${key}` : key);

/** Every row for the main thread's items, in order. Subagent steps fold into their Agent row. */
export function toRows(items: readonly Item[], opts: RowOptions = {}): FeedRow[] {
  const out: FeedRow[] = [];
  let turn: string | null = null;
  for (const item of items) {
    const id = rowId(item.key, opts.scope);
    if (opensTurn(item)) turn = id;
    const row = toRow(item, id, turn, opts);
    if (row) out.push(row);
  }
  return out;
}

/** One item's row, or null for what the conversation doesn't show (Claude's reactions). */
export function toRow(item: Item, id: string, turn: string | null, opts: RowOptions = {}): FeedRow | null {
  const base = { id, turn };
  switch (item.kind) {
    case "user":
      return {
        ...base,
        kind: "you",
        ...stamp(item.at),
        ...(item.uuid ? { uuid: item.uuid } : {}),
        text: item.text,
        pictures: item.images,
        files: [...(item.files ?? []), ...(item.gifs ?? []).map(gifLabel)],
        heard: (item.heard ?? []).map(heardRow),
        ...(item.replyTo ? { replyTo: item.replyTo } : {}),
      };
    case "assistant":
      return {
        ...base,
        kind: "agent",
        ...stamp(item.at),
        ...(item.uuid ? { uuid: item.uuid } : {}),
        text: item.text,
        ...(item.model ? { model: item.model, modelName: modelName(item.model) } : {}),
      };
    case "thinking":
      return { ...base, kind: "thinking", line: firstLine(item.text), text: item.text };
    case "wake":
      return {
        ...base,
        kind: "wake",
        ...stamp(item.at),
        source: item.source,
        ...defined({ name: item.name, why: item.why, prompt: item.prompt, uuid: item.uuid }),
      };
    case "notice":
      return { ...base, kind: "notice", text: item.text, ...defined({ source: item.source, warning: item.warning || undefined }) };
    case "compact":
      return {
        ...base,
        kind: "compact",
        ...stamp(item.at),
        ...defined({ before: item.before, after: item.after, auto: item.auto, active: item.active || undefined, failed: item.failed }),
      };
    case "agent_back":
      return { ...base, kind: "agent_back", ...stamp(item.at), toolId: item.toolId, description: item.description, status: item.status };
    case "result":
      return { ...base, kind: "end", ok: item.ok, text: item.text, durationMs: item.durationMs };
    case "tool":
      return toolRow(item, base, opts);
  }
}

function toolRow(tool: ToolItem, base: { id: string; turn: string | null }, opts: RowOptions): FeedRow | null {
  if (tool.name === REACT_TOOL) return null;
  const done = Boolean(tool.result && !tool.result.isError);
  const times = { ...stamp(tool.startedAt, "startedAt"), ...stamp(tool.endedAt, "endedAt") };
  const at = stamp(tool.startedAt);

  if (done && isSentFile(tool.name)) {
    const f = sentOf(tool);
    if (f) {
      const note = typeof tool.input.note === "string" ? tool.input.note.trim() : "";
      return {
        ...base,
        ...at,
        kind: "file",
        toolId: tool.id,
        name: f.name,
        mime: f.mime,
        bytes: f.bytes,
        fileKind: kindOf(f.mime),
        path: `/sent/${f.id}/${encodeURIComponent(f.name)}`,
        voice: tool.name === VOICE_NOTE_TOOL,
        ...(note ? { note } : {}),
      };
    }
  }
  if (done && tool.name === ARTIFACT_TOOL) {
    const a = artifactOf(tool);
    if (a) return { ...base, ...at, kind: "artifact", toolId: tool.id, artifactId: a.id, title: a.title, type: a.type, mode: a.mode };
  }
  const page = claudePageOf(tool);
  if (page) return { ...base, ...at, kind: "page", toolId: tool.id, url: page.url, action: page.action };
  if (tool.name === "TodoWrite" && Array.isArray(tool.input.todos)) {
    const todos = (tool.input.todos as { content?: unknown; status?: unknown }[])
      .filter((t) => t && typeof t.content === "string")
      .map((t) => ({ content: String(t.content), status: typeof t.status === "string" ? t.status : "pending" }));
    return { ...base, ...at, kind: "plan", toolId: tool.id, todos };
  }

  const state = stateOf(tool, opts);
  const ask = opts.asks?.get(tool.id);
  if (tool.name === QUESTION_TOOL) {
    const questions = questionsOf(tool.input);
    if (questions) {
      return {
        ...base,
        ...at,
        kind: "question",
        toolId: tool.id,
        questions,
        state,
        ...times,
        ...(ask ? { ask } : {}),
        ...(tool.result ? { answer: tool.result.text } : {}),
      };
    }
  }

  const row: FeedRow = { ...base, ...at, kind: "tool", toolId: tool.id, name: tool.name, summary: toolSummary(tool.name, tool.input), state, ...times };
  if (ask) row.ask = ask;
  if (tool.result) {
    const text = isSentFile(tool.name) ? sentText(tool.result.text) : tool.result.text;
    row.output = text.length > OUTPUT_CHARS ? text.slice(0, OUTPUT_CHARS) : text;
    if (text.length > OUTPUT_CHARS) row.cut = true;
    if (tool.result.images?.length) row.pictures = tool.result.images.length;
    if (tool.result.blocked) row.blocked = tool.result.blocked;
  }
  if (AGENT_TOOLS.has(tool.name)) {
    const v = agentView(tool, null, opts.busy ?? false);
    row.agent = {
      description: v.description,
      type: v.type,
      model: v.model,
      background: v.background,
      state: v.state,
      steps: v.tools,
      durationMs: v.durationMs,
      tokens: v.tokens,
    };
    // A finished agent's report is its output.
    if (v.report && row.output === undefined) row.output = v.report.slice(0, OUTPUT_CHARS);
  }
  return row;
}

function stateOf(tool: ToolItem, opts: RowOptions): FeedTool["state"] {
  if (tool.result?.blocked) return "blocked";
  if (tool.result?.isError) return "failed";
  if (tool.result) return "done";
  return opts.asks?.has(tool.id) ? "waiting" : "running";
}

function heardRow(h: HeardFile): FeedHeard {
  return {
    name: h.name,
    summary: h.summary,
    ok: h.ok,
    voice: Boolean(h.voice),
    ...defined({ seconds: h.seconds, words: h.words?.length ? h.words : undefined, path: h.saved ? `/chat-audio/${h.saved}` : undefined }),
  };
}

function firstLine(text: string): string {
  const line = text.split("\n").find((l) => l.trim()) ?? "";
  const t = line.trim();
  return t.length > 140 ? t.slice(0, 140) + "…" : t;
}

function stamp(at: number | undefined, key = "at"): Record<string, number> {
  return typeof at === "number" && Number.isFinite(at) ? { [key]: at } : {};
}

/** The fields that have a value, so a row carries no "undefined" keys. */
function defined<T extends Record<string, unknown>>(o: T): Partial<T> {
  const out: Partial<T> = {};
  for (const k of Object.keys(o) as (keyof T)[]) if (o[k] !== undefined) out[k] = o[k];
  return out;
}
