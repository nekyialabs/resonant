import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowRight, BookmarkPlus, Check, CircleAlert, CornerUpLeft, Ellipsis, GitBranch, Link2, Minimize2, Pin, RefreshCw, Reply, SmilePlus } from "lucide-react";
import { promptLink } from "../promptLink";
import type { MessageReactions } from "../api";
import type { CompactItem, ReplyRef } from "../transcript";
import { ActionSheet, type SheetAction } from "./ui/ActionSheet";
import { RowMenu } from "./ui/RowMenu";
import { useWorkbench } from "../workbench";
import { pinKey } from "../workbenchApi";
import { useAgentName } from "../agent";

// What a message offers besides Copy and Pin: emoji reactions (both ways), Reply, keeping a
// reply as a document, Regenerate on the last reply, and the time it was written. Also the
// line Claude Code's compaction leaves in the conversation.

/** The quick set: a reaction is a nod, not a search through every emoji there is. */
export const QUICK_EMOJI = ["❤️", "👍", "😂", "😮", "🙏", "🎉", "🔥", "👀"];

export interface ChatActions {
  reactions: Record<string, MessageReactions>;
  /** The person reacts to one of Claude's messages (on false: takes it back). */
  react: (uuid: string, emoji: string, on: boolean, text: string) => void;
  reply: (ref: ReplyRef) => void;
  /** Scroll to a message, from a reply's quote. */
  jump: (uuid: string) => void;
  /** Keep a reply as a document in the side panel. */
  keep: (uuid: string, text: string) => void;
  /** Present when the last reply can be regenerated now. */
  regenerate?: () => void;
  /** "Edit from here" on one of your messages, when going back is possible now. */
  editFrom?: (uuid: string, text: string) => void;
  /** "Fork from here" on a reply: a new session with the conversation up to it. */
  forkAt?: (uuid: string) => void;
}

const Ctx = createContext<ChatActions | null>(null);
export const ChatActionsProvider = ({ value, children }: { value: ChatActions; children: ReactNode }) => <Ctx.Provider value={value}>{children}</Ctx.Provider>;
export const useChatActions = () => useContext(Ctx);

/**
 * The same actions object from one update to the next, until the reactions or what's on offer
 * change, so every message's buttons don't redraw each time anything in the session moves.
 * Each action calls the newest version of itself.
 */
export function useSteadyChatActions(chat: ChatActions): ChatActions {
  const latest = useRef(chat);
  useLayoutEffect(() => {
    latest.current = chat;
  });
  const { reactions } = chat;
  const canRegenerate = Boolean(chat.regenerate);
  const canEdit = Boolean(chat.editFrom);
  const canFork = Boolean(chat.forkAt);
  return useMemo(
    () => ({
      reactions,
      react: (uuid, emoji, on, text) => latest.current.react(uuid, emoji, on, text),
      reply: (ref) => latest.current.reply(ref),
      jump: (uuid) => latest.current.jump(uuid),
      keep: (uuid, text) => latest.current.keep(uuid, text),
      regenerate: canRegenerate ? () => latest.current.regenerate?.() : undefined,
      editFrom: canEdit ? (uuid, text) => latest.current.editFrom?.(uuid, text) : undefined,
      forkAt: canFork ? (uuid) => latest.current.forkAt?.(uuid) : undefined,
    }),
    [reactions, canRegenerate, canEdit, canFork],
  );
}

/** "14:02", or "Mon 24 Nov, 14:02" when it isn't today. */
// Made once: toLocaleTimeString builds a new formatter on every call, and every message shows a time.
const TIME = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const DAY = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });
const DAY_YEAR = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
// What toLocaleString() shows.
const FULL = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });

export function messageTime(at: number, now = Date.now()): string {
  const d = new Date(at);
  const time = TIME.format(d);
  if (new Date(now).toDateString() === d.toDateString()) return time;
  const sameYear = new Date(now).getFullYear() === d.getFullYear();
  return `${(sameYear ? DAY : DAY_YEAR).format(d)}, ${time}`;
}

export function MsgTime({ at }: { at?: number }) {
  if (!at) return null;
  const d = new Date(at);
  return (
    <time className="msg-time" dateTime={d.toISOString()} title={FULL.format(d)}>
      {messageTime(at)}
    </time>
  );
}

/** The emoji on a message: the person's (tap to take back) and Claude's. */
export function ReactionChips({ uuid, text, align }: { uuid?: string; text: string; align: "start" | "end" }) {
  const agent = useAgentName();
  const chat = useChatActions();
  const r = uuid ? chat?.reactions[uuid] : undefined;
  if (!chat || !uuid || !r || (!r.you?.length && !r.claude?.length)) return null;
  return (
    <div className={`reacts ${align}`} aria-label="Reactions">
      {r.claude?.map((e) => (
        <span key={`c${e}`} className="react-chip claude" data-tip={`${agent} reacted ${e}`}>
          <span aria-hidden="true">{e}</span>
          <span className="sr-only">{agent} reacted {e}</span>
        </span>
      ))}
      {r.you?.map((e) => (
        <button key={`y${e}`} type="button" className="react-chip you" aria-label={`You reacted ${e}. Take it back`} data-tip="Your reaction. Click to take it back" onClick={() => chat.react(uuid, e, false, text)}>
          {e}
        </button>
      ))}
    </div>
  );
}

/** Opens the quick set of emoji above the button. */
export function ReactButton({ uuid, text, align }: { uuid?: string; text: string; align: "start" | "end" }) {
  const chat = useChatActions();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    wrap.current?.querySelector<HTMLElement>(".emoji-pop button")?.focus();
    const onDown = (e: PointerEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      wrap.current?.querySelector<HTMLElement>(".react-btn")?.focus();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  if (!chat || !uuid) return null;
  const mine = chat.reactions[uuid]?.you ?? [];
  return (
    <span className="react-wrap" ref={wrap}>
      <button
        type="button"
        className="btn icon xs muted react-btn"
        aria-label="React"
        aria-expanded={open}
        aria-haspopup="true"
        data-tip="React"
        onClick={() => setOpen(!open)}
      >
        <SmilePlus size={14} strokeWidth={1.75} aria-hidden="true" />
      </button>
      {open && (
        <div className={`emoji-pop ${align}`} role="group" aria-label="Pick a reaction">
          {QUICK_EMOJI.map((e) => {
            const on = mine.includes(e);
            return (
              <button
                key={e}
                type="button"
                className={on ? "on" : ""}
                aria-pressed={on}
                aria-label={on ? `Take back ${e}` : `React ${e}`}
                onClick={() => {
                  chat.react(uuid, e, !on, text);
                  setOpen(false);
                }}
              >
                {e}
              </button>
            );
          })}
        </div>
      )}
    </span>
  );
}

export function ReplyButton({ uuid, text, role }: { uuid?: string; text: string; role: "user" | "assistant" }) {
  const chat = useChatActions();
  if (!chat || !uuid) return null;
  return (
    <button type="button" className="btn icon xs muted" aria-label="Reply" data-tip="Reply to this message" onClick={() => chat.reply({ uuid, role, text: quoteOf(text) })}>
      <Reply size={14} strokeWidth={1.75} aria-hidden="true" />
    </button>
  );
}

/** Copy a link that opens New session with this message written in (one of your own messages). */
export function PromptLinkButton({ text }: { text: string }) {
  const wb = useWorkbench();
  const [done, setDone] = useState(false);
  if (!text.trim()) return null;
  const copy = () =>
    navigator.clipboard
      ?.writeText(promptLink(text, wb?.cwd))
      .then(() => {
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      })
      .catch(() => {});
  return (
    <button
      type="button"
      className="btn icon xs muted desk-only"
      aria-label={done ? "Prompt link copied" : "Copy as a prompt link"}
      data-tip={done ? "Copied. The link opens New session with this written in" : "Copy as a prompt link: it fills in New session and never sends"}
      onClick={copy}
    >
      {done ? <Check size={14} strokeWidth={1.75} aria-hidden="true" /> : <Link2 size={14} strokeWidth={1.75} aria-hidden="true" />}
    </button>
  );
}

export function KeepReplyButton({ uuid, text }: { uuid?: string; text: string }) {
  const chat = useChatActions();
  if (!chat || !uuid) return null;
  return (
    <button type="button" className="btn icon xs muted desk-only" aria-label="Keep as a document" data-tip="Keep as a document beside the chat" onClick={() => chat.keep(uuid, text)}>
      <BookmarkPlus size={14} strokeWidth={1.75} aria-hidden="true" />
    </button>
  );
}

/** Regenerate asks once: the reply it replaces is gone from the conversation afterwards. */
export function RegenerateButton({ changedFiles }: { changedFiles: boolean }) {
  const chat = useChatActions();
  const [asking, setAsking] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!asking) return;
    wrap.current?.querySelector<HTMLElement>(".regen-pop .primary")?.focus();
    const onDown = (e: PointerEvent) => !wrap.current?.contains(e.target as Node) && setAsking(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setAsking(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [asking]);
  if (!chat?.regenerate) return null;
  const run = chat.regenerate;
  return (
    <span className="react-wrap desk-only" ref={wrap}>
      <button type="button" className="btn icon xs muted" aria-label="Regenerate" aria-expanded={asking} data-tip="Regenerate this reply" onClick={() => setAsking(!asking)}>
        <RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" />
      </button>
      {asking && <RegenerateAsk changedFiles={changedFiles} onCancel={() => setAsking(false)} onRun={() => (setAsking(false), run())} />}
    </span>
  );
}

function RegenerateAsk({ changedFiles, onCancel, onRun }: { changedFiles: boolean; onCancel: () => void; onRun: () => void }) {
  const agent = useAgentName();
  return (
    <div className="regen-pop" role="dialog" aria-label="Regenerate this reply">
      <p>
        {agent} answers your last message again, and this reply leaves the conversation.
        {changedFiles && " Files it changed stay as they are."}
      </p>
      <div className="regen-acts">
        <button type="button" className="btn sm" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="btn sm primary" onClick={onRun}>
          <RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" />
          Regenerate
        </button>
      </div>
    </div>
  );
}

/** ⋯ under a message: what doesn't need to be in the row. A small menu with a mouse, a sheet on a phone. */
export function MoreButton({ uuid, text, role, last, changedFiles }: { uuid?: string; text: string; role: "user" | "assistant"; last?: boolean; changedFiles?: boolean }) {
  const agent = useAgentName();
  const chat = useChatActions();
  const wb = useWorkbench();
  const [open, setOpen] = useState<null | "sheet" | { x: number; y: number }>(null);
  const [asking, setAsking] = useState(false);
  const touch = useRef(false);
  if (!chat || !uuid) return null;
  const pin = wb ? ({ kind: "message", sessionId: wb.sessionId, uuid, text: text.slice(0, 280), role } as const) : null;
  const pinned = pin ? wb!.isPinned(pinKey(pin)) : false;
  const actions: SheetAction[] = [];
  if (pin) actions.push({ label: pinned ? "Unpin" : "Pin to this conversation", Icon: Pin, run: () => wb!.togglePin(pin) });
  if (role === "assistant") actions.push({ label: "Keep as a document", Icon: BookmarkPlus, run: () => chat.keep(uuid, text) });
  if (role === "user" && text.trim())
    actions.push({ label: "Copy as a prompt link", Icon: Link2, run: () => void navigator.clipboard?.writeText(promptLink(text, wb?.cwd)).catch(() => {}) });
  if (role === "assistant" && chat.forkAt) {
    const fork = chat.forkAt;
    actions.push({ label: "Fork from here", Icon: GitBranch, run: () => fork(uuid) });
  }
  if (role === "assistant" && last && chat.regenerate) actions.push({ label: "Regenerate", Icon: RefreshCw, run: () => setAsking(true) });
  if (!actions.length) return null;
  const run = chat.regenerate;
  const title = role === "assistant" ? `${agent}'s message` : "Your message";
  return (
    <span className="react-wrap more-wrap">
      <button
        type="button"
        className="btn icon xs muted"
        aria-label="More"
        aria-haspopup="menu"
        aria-expanded={Boolean(open)}
        data-tip="More"
        onPointerDown={(e) => (touch.current = e.pointerType === "touch")}
        onClick={(e) => {
          // A finger or a narrow screen gets the sheet; a mouse or a keyboard gets a small menu by the button,
          // even on a laptop with a touch screen.
          if (touch.current || window.innerWidth < 640) return setOpen("sheet");
          const r = e.currentTarget.getBoundingClientRect();
          setOpen({ x: r.left, y: r.bottom + 4 });
        }}
      >
        <Ellipsis size={14} strokeWidth={1.75} aria-hidden="true" />
      </button>
      {open === "sheet" && <ActionSheet title={title} subtitle={quoteOf(text, 80)} actions={actions} onClose={() => setOpen(null)} />}
      {open && open !== "sheet" && <RowMenu title={title} at={open} actions={actions} onClose={() => setOpen(null)} />}
      {asking && run && <RegenerateAsk changedFiles={Boolean(changedFiles)} onCancel={() => setAsking(false)} onRun={() => (setAsking(false), run())} />}
    </span>
  );
}

/** The message a prompt answered, above it; a click goes there. */
export function ReplyQuote({ reply }: { reply: ReplyRef }) {
  const agent = useAgentName();
  const chat = useChatActions();
  return (
    <button type="button" className={`reply-quote ${reply.role === "user" ? "own" : ""} ${reply.part ? "part" : ""}`} onClick={() => chat?.jump(reply.uuid)} data-tip="Go to that message">
      <CornerUpLeft size={12} strokeWidth={1.75} aria-hidden="true" />
      <span className="sr-only">{reply.role === "user" ? "Replying to your message: " : `Replying to ${agent}: `}</span>
      <span className="reply-text">{reply.part ? `“${reply.text}”` : reply.text}</span>
    </button>
  );
}

/** Where Claude Code compacted the conversation (T3 Code's compaction row, in Hearth). */
export function CompactRow({ item }: { item: CompactItem }) {
  const k = (n: number) => (n >= 999_500 ? `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M` : n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k` : String(n));
  const label = item.failed
    ? "Couldn't compact the conversation"
    : item.active
      ? "Compacting the conversation…"
      : item.auto
        ? "Context filled up, so the conversation was compacted"
        : "Conversation compacted";
  return (
    <div className={`compact-row ${item.failed ? "failed" : ""}`} role="separator" aria-label={item.failed ? `${label}: ${item.failed}` : label}>
      <span className="compact-line" aria-hidden="true" />
      <span className={`compact-label ${item.active ? "shine" : ""}`}>
        {item.failed ? <CircleAlert size={12} strokeWidth={1.75} aria-hidden="true" /> : <Minimize2 size={12} strokeWidth={1.75} aria-hidden="true" />}
        {label}
        {item.before != null && item.after != null && !item.active && (
          <span className="compact-tokens">
            {k(item.before)}
            <ArrowRight size={11} strokeWidth={1.75} aria-hidden="true" />
            {k(item.after)} tokens
          </span>
        )}
        {item.failed && <span className="compact-tokens">· {item.failed}</span>}
      </span>
      <span className="compact-line" aria-hidden="true" />
    </div>
  );
}

/** A short single-line quote of a message. */
export function quoteOf(text: string, n = 140): string {
  const plain = text.replace(/```[\s\S]*?```/g, " [code] ").replace(/[#*_`>]+/g, "").replace(/\s+/g, " ").trim();
  return plain.length > n ? plain.slice(0, n - 1) + "…" : plain;
}
