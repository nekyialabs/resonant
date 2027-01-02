import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { HeardWords } from "./HeardWords";
import { AudioLines, Check, ChevronRight, Copy, Ear, FileDiff, FileText, Mic, Pin, ShieldAlert, Sparkles } from "lucide-react";
import { subagentLabel } from "./Approval";
import type { PermissionRequest } from "../../../server/protocol";
import { isSentFile, formatDuration, isArtifact, isClaudePage, modelName, revOf, toBlocks, toolSummary, type HeardFile, type TimelineBlock as Block, type Item, type ToolItem } from "../transcript";
import { ArtifactBlock, ClaudePageBlock } from "./Artifacts";
import { AttachedPictures, AudioPlayer, SentFileBlock, SentPictures } from "./SentFile";
import { GifBlock, SentGifs } from "./Gif";
import { gifLabel, gifOf } from "../gifs";
import { sessionApiBase } from "../api";
import { diffForTool } from "./DiffView";
import { Markdown } from "./Markdown";
import { RunningContext, WorkList } from "./ToolRow";
import type { ToolCalls } from "../transcript";
import type { BackgroundTask } from "../../../server/protocol";
import { AgentBackLine } from "./AgentRow";
import { WakeLine } from "./WakeLine";
import { OPEN_AGENT_EVENT } from "../agents";
import { CompactRow, MoreButton, MsgTime, ReactButton, ReactionChips, ReplyButton, ReplyQuote } from "./MessageActions";
import { SpeakButton } from "./SpeakButton";
import { useWorkbench } from "../workbench";
import { pinKey } from "../workbenchApi";
import { useAgentName } from "../agent";
import { EditFromHereButton } from "./Rewind";
import { useFindReveal } from "./FindBar";

interface Props {
  items: Item[];
  busy: boolean;
  cwd: string | null;
  latestTodoId: string | null;
  permissions: PermissionRequest[];
  onPermission: (requestId: string, allow: boolean) => void;
  onOpenDiff: () => void;
  /** A message to bring into view (from search): its work group opens if it's folded away. */
  focusUuid?: string | null;
  /** Rows mods placed: each after the block holding its anchor item, or first when it has none. */
  placed?: { key: string; anchor: string | null; node: ReactNode }[];
  /** The model the newest reply came from. Replies from another model say which. */
  currentModel?: string | null;
  /** This session hides Claude's thinking (the eye in the header). */
  hideThinking?: boolean;
  /** How much of Claude's work shows, on this device (Settings › Appearance). */
  toolCalls?: ToolCalls;
  /** What runs in the background now, so a row that started one can say so. */
  background?: BackgroundTask[];
  /** Move a running command to the background. */
  onToBackground?: (toolUseId: string) => void;
}

/**
 * The conversation: prompts, Claude's replies, and each turn's work folded into one line.
 *
 * The blocks are worked out again on every update, but each row only redraws when its items
 * are new or were changed in place (revOf), or what it's told changed. So a tool result in a
 * long conversation redraws the turn it belongs to, not every message above it.
 */
export function Timeline({ items, busy, cwd, latestTodoId, permissions, onPermission, onOpenDiff, focusUuid, placed = [], currentModel, hideThinking, toolCalls, background, onToBackground }: Props) {
  const blocks = toBlocks(items, busy, { hideThinking, toolCalls });
  // The page passes new functions on each update; rows keep one that calls the newest.
  const latest = useRef({ onOpenDiff, onToBackground });
  useLayoutEffect(() => {
    latest.current = { onOpenDiff, onToBackground };
  });
  const openDiff = useCallback(() => latest.current.onOpenDiff(), []);
  const toBackground = useCallback((toolUseId: string) => latest.current.onToBackground?.(toolUseId), []);
  const canToBackground = Boolean(onToBackground);
  const running = useMemo(() => ({ background: background ?? [], onToBackground: canToBackground ? toBackground : undefined }), [background, canToBackground, toBackground]);
  const after = placedAfter(blocks, placed);
  // Regenerate is offered on the newest reply only, once its turn is over.
  let lastAnswer = -1;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i];
    if (b.kind === "answer") {
      lastAnswer = i;
      break;
    }
    if (b.kind === "item" && (b.item.kind === "user" || b.item.kind === "wake")) break;
  }
  return (
    <RunningContext.Provider value={running}>
      {placed.filter((p) => p.anchor === null).map((p) => (
        <Fragment key={p.key}>{p.node}</Fragment>
      ))}
      {blocks.map((b, i) => (
        <Fragment key={b.kind === "work" ? b.key : b.item.key}>
          <BlockView block={b} rev={blockRev(b)} cwd={cwd} latestTodoId={latestTodoId} onOpenDiff={openDiff} focusUuid={focusUuid} currentModel={currentModel} last={i === lastAnswer && !busy} />
          {after.get(i)?.map((p) => <Fragment key={p.key}>{p.node}</Fragment>)}
        </Fragment>
      ))}
      {permissions.map((p) =>
        // Claude's question: its tool row says "Asking you", and the card above the message box has the choices.
        p.questions?.length ? null : (
        <div className="approval" key={p.requestId}>
          <span className="wait">
            <ShieldAlert size={14} strokeWidth={1.75} aria-hidden="true" />
            {p.agent ? `${subagentLabel(p.agent)} waits for approval` : "Waiting for approval"}
          </span>
          <code className="approval-what">{p.title ?? (toolSummary(p.toolName, p.input, cwd) || p.toolName)}</code>
          <span className="sep" aria-hidden="true">·</span>
          <button className="inline-btn" onClick={() => onPermission(p.requestId, true)}>
            Allow
          </button>
          <span className="sep" aria-hidden="true">·</span>
          <button className="inline-btn muted" onClick={() => onPermission(p.requestId, false)}>
            Deny
          </button>
        </div>
        ),
      )}
    </RunningContext.Provider>
  );
}

/** Which block each placed row follows: the last block that holds its anchor item. */
function placedAfter<T extends { anchor: string | null }>(blocks: Block[], placed: T[]): Map<number, T[]> {
  const out = new Map<number, T[]>();
  if (!placed.length) return out;
  const at = new Map<string, number>();
  blocks.forEach((b, i) => {
    const keys = b.kind === "work" ? b.items.map((x) => x.key) : [b.item.key];
    if (b.kind !== "item" && b.result) keys.push(b.result.key);
    for (const k of keys) at.set(k, i);
  });
  for (const p of placed) {
    const i = p.anchor === null ? undefined : at.get(p.anchor);
    if (i !== undefined) out.set(i, [...(out.get(i) ?? []), p]);
  }
  return out;
}

/** How many changes in place a block's items have had: it only grows, so a change shows as a new number. */
function blockRev(b: Block): number {
  let n = 0;
  const add = (i: Item) => {
    n += revOf(i);
    if (i.kind === "agent_back") n += revOf(i.tool);
  };
  if (b.kind === "work") b.items.forEach(add);
  else add(b.item);
  if (b.kind === "item") b.pictures?.forEach(add);
  if (b.kind !== "item" && b.result) add(b.result);
  return n;
}

const sameList = (a: readonly Item[] = [], b: readonly Item[] = []) => a.length === b.length && a.every((x, i) => x === b[i]);
/** The same edits, by key: an edit's file and change never move, and a failed one isn't listed. */
const sameKeys = (a: readonly Item[], b: readonly Item[]) => a.length === b.length && a.every((x, i) => x.key === b[i].key);

/** Whether two blocks hold the very same items (toBlocks makes new blocks each time, around the same items). */
function sameBlock(a: Block, b: Block): boolean {
  if (a === b) return true;
  if (a.kind === "work" && b.kind === "work") return a.key === b.key && a.live === b.live && a.hidden === b.hidden && a.result === b.result && sameList(a.items, b.items);
  if (a.kind === "answer" && b.kind === "answer") return a.item === b.item && a.result === b.result && sameKeys(a.edits, b.edits);
  if (a.kind === "item" && b.kind === "item") return a.item === b.item && Boolean(a.pictures) === Boolean(b.pictures) && sameList(a.pictures, b.pictures);
  return false;
}

type BlockProps = {
  block: Block;
  /** blockRev(block), taken when the page drew: the items themselves change in place. */
  rev: number;
  cwd: string | null;
  latestTodoId: string | null;
  onOpenDiff: () => void;
  focusUuid?: string | null;
  currentModel?: string | null;
  /** The newest reply: it can be regenerated. */
  last?: boolean;
};

const BlockView = memo(function BlockView({ block, cwd, latestTodoId, onOpenDiff, focusUuid, currentModel, last }: BlockProps) {
  if (block.kind === "work") return <WorkGroup block={block} cwd={cwd} latestTodoId={latestTodoId} focusUuid={focusUuid} />;
  if (block.kind === "answer") {
    return (
      <div className="a-msg" data-uuid={block.item.uuid} data-find-key={block.item.key}>
        {block.item.model && currentModel && block.item.model !== currentModel && (
          <span className="model-flag" title={`Written by ${block.item.model}. Newer replies use ${currentModel}.`}>
            <Sparkles size={11} strokeWidth={1.75} aria-hidden="true" />
            <span className="sr-only">Written by </span>
            {modelName(block.item.model)}
          </span>
        )}
        <div className="a-prose">
          <Markdown text={block.item.text} />
        </div>
        {block.edits.length > 0 && <ChangedFiles edits={block.edits} onOpen={onOpenDiff} />}
        <ReactionChips uuid={block.item.uuid} text={block.item.text} align="start" />
        <div className="msg-tools">
          <SpeakButton uuid={block.item.uuid} text={block.item.text} />
          <CopyButton text={block.item.text} />
          <ReactButton uuid={block.item.uuid} text={block.item.text} align="start" />
          <ReplyButton uuid={block.item.uuid} text={block.item.text} role="assistant" />
          <PinButton uuid={block.item.uuid} text={block.item.text} role="assistant" onlyWhenOn />
          <MoreButton uuid={block.item.uuid} text={block.item.text} role="assistant" last={last} changedFiles={block.edits.length > 0} />
          <MsgTime at={block.item.at} />
        </div>
      </div>
    );
  }
  const item = block.item;
  if (block.pictures) return <SentPictures tools={block.pictures} />;
  if (item.kind === "tool" && isSentFile(item.name)) return <SentFileBlock tool={item} />;
  if (item.kind === "tool" && gifOf(item)) return <GifBlock tool={item} />;
  if (item.kind === "tool" && isClaudePage(item)) return <ClaudePageBlock tool={item} />;
  if (isArtifact(item)) return <ArtifactBlock tool={item} />;
  switch (item.kind) {
    case "user": {
      // A message that is only a GIF goes by its title, where its words would go.
      const said = item.text || (item.gifs ?? []).map(gifLabel).join(", ");
      return (
        <div className="u-msg" data-uuid={item.uuid} data-find-key={item.key}>
          {item.replyTo && <ReplyQuote reply={item.replyTo} />}
          {item.images.length > 0 && <AttachedPictures images={item.images} />}
          {item.gifs && <SentGifs gifs={item.gifs} />}
          {item.files && (
            <div className="msg-files">
              {item.files.map((name, i) => (
                <span key={i} className="msg-file">
                  <FileText size={13} strokeWidth={1.75} aria-hidden="true" />
                  {name}
                </span>
              ))}
            </div>
          )}
          {item.heard?.map((h, i) => <HeardRow key={i} heard={h} />)}
          {item.text && <div className="u-bub">{item.text}</div>}
          <ReactionChips uuid={item.uuid} text={said} align="end" />
          {said && (
            <div className="msg-tools">
              <MsgTime at={item.at} />
              <ReplyButton uuid={item.uuid} text={said} role="user" />
              <EditFromHereButton uuid={item.uuid} text={item.text} />
              {item.text && <CopyButton text={item.text} />}
              <PinButton uuid={item.uuid} text={said} role="user" onlyWhenOn />
              <MoreButton uuid={item.uuid} text={said} role="user" />
            </div>
          )}
        </div>
      );
    }
    case "result":
      return (
        <p className="turn-failed" data-find-key={item.key}>
          {item.text}
        </p>
      );
    case "compact":
      return <CompactRow item={item} />;
    case "agent_back":
      return <AgentBackLine tool={item.tool} description={item.description} status={item.status} />;
    case "wake":
      return <WakeLine item={item} />;
    case "notice":
      return item.source ? (
        <p className="notice mod-log" data-find-key={item.key}>
          <span className="mod-name">{item.source}</span>
          {item.text}
        </p>
      ) : (
        <p className={`notice${item.warning ? " warning" : ""}`} data-find-key={item.key}>
          {item.text}
        </p>
      );
    case "assistant":
      return (
        <div className="a-prose" data-uuid={item.uuid} data-find-key={item.key}>
          <Markdown text={item.text} />
        </div>
      );
    default:
      return null;
  }
}, (a, b) => sameBlock(a.block, b.block) && a.rev === b.rev && a.cwd === b.cwd && a.latestTodoId === b.latestTodoId && a.onOpenDiff === b.onOpenDiff && a.focusUuid === b.focusUuid && a.currentModel === b.currentModel && a.last === b.last);

/** An audio file sent in chat, with what Resonant heard in it. */
function HeardRow({ heard: h }: { heard: HeardFile }) {
  const agent = useAgentName();
  const wb = useWorkbench();
  return (
    <div className="msg-heard">
      {h.saved ? (
        // Play it back from the copy the machine kept.
        <AudioPlayer
          className="mine"
          seconds={h.seconds}
          file={{ id: h.saved, name: h.voice ? "Voice message" : h.name, mime: "", bytes: 0 }}
          url={`${wb ? sessionApiBase(wb.sessionId) : "/api"}/chat-audio/${h.saved}`}
        />
      ) : (
        <span className="msg-file">
          {h.voice ? <Mic size={13} strokeWidth={1.75} aria-hidden="true" /> : <AudioLines size={13} strokeWidth={1.75} aria-hidden="true" />}
          {h.voice ? "Voice message" : h.name}
        </span>
      )}
      <span className={`msg-heard-what ${h.ok ? "" : "off"}`} title={`What Resonant heard in it. ${agent} got this, not the audio.`}>
        <Ear size={12} strokeWidth={1.75} aria-hidden="true" /> {h.ok ? h.summary : `Couldn't listen: ${h.summary}`}
      </span>
      {h.words && <HeardWords words={h.words} note={h.wordsNote} className="in-chat" />}
    </div>
  );
}

function WorkGroup({
  block,
  cwd,
  latestTodoId,
  focusUuid,
}: {
  block: Extract<Block, { kind: "work" }>;
  cwd: string | null;
  latestTodoId: string | null;
  focusUuid?: string | null;
}) {
  const holdsFocus = Boolean(focusUuid) && block.items.some((i) => i.kind === "assistant" && i.uuid === focusUuid);
  const [open, setOpen] = useState(holdsFocus);
  useEffect(() => {
    if (holdsFocus) setOpen(true);
  }, [holdsFocus, focusUuid]);
  // The agent strip's View: unfold the turn that holds that agent.
  useEffect(() => {
    const on = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      const holds = (list: Item[]): boolean => list.some((i) => i.kind === "tool" && (i.id === id || holds(i.children)));
      if (holds(block.items)) setOpen(true);
    };
    window.addEventListener(OPEN_AGENT_EVENT, on);
    return () => window.removeEventListener(OPEN_AGENT_EVENT, on);
  }, [block.items]);
  // Find in this conversation: the current match is in this turn's folded work.
  useFindReveal(block.key, "group", () => setOpen(true));
  if (block.live) return <WorkList items={block.items} cwd={cwd} latestTodoId={latestTodoId} live />;
  const steps = block.items.filter((i) => i.kind === "tool").length;
  const label = block.result?.durationMs
    ? `Worked for ${formatDuration(block.result.durationMs)}`
    : steps
      ? `Worked · ${steps} ${steps === 1 ? "step" : "steps"}`
      : "Thought it over";
  return (
    <div className="work-group" data-find-group={block.key}>
      <button className="worked" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight size={14} strokeWidth={1.75} aria-hidden="true" />
        {label}
      </button>
      {open && <WorkList items={block.items} cwd={cwd} latestTodoId={latestTodoId} />}
      {open && block.hidden ? (
        <p className="w-hidden">
          {block.hidden} successful {block.hidden === 1 ? "step" : "steps"} hidden. You can show them in Settings › Appearance.
        </p>
      ) : null}
    </div>
  );
}

function ChangedFiles({ edits, onOpen }: { edits: ToolItem[]; onOpen: () => void }) {
  const files = new Set(edits.map((e) => String(e.input.file_path ?? e.input.notebook_path ?? "")));
  let added = 0;
  let removed = 0;
  for (const e of edits) {
    const d = diffForTool(e.name, e.input);
    added += d.added;
    removed += d.removed;
  }
  return (
    <button className="changed" onClick={onOpen}>
      <FileDiff size={14} strokeWidth={1.75} aria-hidden="true" />
      Changed {files.size} {files.size === 1 ? "file" : "files"}
      <span className="add-n">+{added}</span>
      <span className="del-n">−{removed}</span>
      <span className="changed-view">View</span>
    </button>
  );
}

/** Pins a message to this conversation's list in the side panel's Library tab. */
function PinButton({ uuid, text, role, onlyWhenOn }: { uuid?: string; text: string; role: "user" | "assistant"; onlyWhenOn?: boolean }) {
  const wb = useWorkbench();
  if (!wb || !uuid) return null;
  const pin = { kind: "message", sessionId: wb.sessionId, uuid, text: excerpt(text), role } as const;
  const on = wb.isPinned(pinKey(pin));
  // Pin and Unpin live in the ⋯ menu; the row shows the pin only while the message is pinned.
  if (onlyWhenOn && !on) return null;
  return (
    <button
      className={`btn icon xs muted msg-pin ${on ? "on" : ""}`}
      aria-pressed={on}
      aria-label={on ? "Unpin" : "Pin to this conversation's Library"}
      title={on ? "Pinned. Click to unpin" : "Pin. It's listed in the side panel's Library"}
      onClick={() => {
        wb.togglePin(pin);
        if (!on) wb.openPanel("library");
      }}
    >
      <Pin size={14} strokeWidth={1.75} fill={on ? "currentColor" : "none"} />
    </button>
  );
}

function excerpt(text: string) {
  const plain = text.replace(/```[\s\S]*?```/g, " [code] ").replace(/[#*_`>]+/g, "").replace(/\s+/g, " ").trim();
  return plain.length > 280 ? plain.slice(0, 279) + "…" : plain;
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className="btn icon xs muted"
      aria-label={done ? "Copied" : "Copy"}
      title={done ? "Copied" : "Copy"}
      onClick={() => {
        navigator.clipboard
          ?.writeText(text)
          .then(() => {
            setDone(true);
            setTimeout(() => setDone(false), 1500);
          })
          .catch(() => {});
      }}
    >
      {done ? <Check size={14} strokeWidth={1.75} /> : <Copy size={14} strokeWidth={1.75} />}
    </button>
  );
}
