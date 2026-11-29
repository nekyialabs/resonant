import { useEffect, useRef, useState } from "react";
import { Reply } from "lucide-react";
import type { ReplyRef } from "../transcript";
import { quoteOf } from "./MessageActions";

// Reply to a piece of a message: select some words in one message and a "Reply" button comes
// up just above the message box. It sits there, not by the words, because that is where the
// phone's own menu (Copy, Look Up, Share) never is, and where your thumb already is.
//
// On a phone, tapping anything clears the selection before the tap lands, so the words are
// taken when the button shows, and the button stays a moment after the selection goes.

/** How long the button stays once the selection is gone, so a tap on it still lands. */
const LINGER_MS = 450;
/** The quote is kept as short as the server keeps it. */
const QUOTE_MAX = 300;

/** The message a selection lies in, with the words picked, or null when it isn't one message. */
export function selectedPart(sel: Selection | null, within: HTMLElement | null): ReplyRef | null {
  if (!sel || sel.isCollapsed || !sel.rangeCount || !within) return null;
  const range = sel.getRangeAt(0);
  const node = range.commonAncestorContainer;
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  // Only the words of one message: Claude's reply or your own bubble, not its buttons or time.
  const body = el?.closest(".a-prose, .u-bub");
  const msg = body?.closest<HTMLElement>(".a-msg[data-uuid], .u-msg[data-uuid]");
  if (!body || !msg || !within.contains(msg)) return null;
  const text = sel.toString().replace(/\s+/g, " ").trim();
  if (!text) return null;
  return { uuid: msg.dataset.uuid!, role: msg.classList.contains("u-msg") ? "user" : "assistant", text: quoteOf(text, QUOTE_MAX), part: true };
}

/** The words selected in the conversation now, kept a moment after the selection goes. */
export function useSelectionReply(scroller: React.RefObject<HTMLElement | null>) {
  const [picked, setPicked] = useState<ReplyRef | null>(null);
  const pressing = useRef(false);
  useEffect(() => {
    let settle = 0;
    let linger = 0;
    const look = () => {
      window.clearTimeout(settle);
      // Let the selection settle: dragging a handle fires this many times a second.
      settle = window.setTimeout(() => {
        const part = selectedPart(document.getSelection(), scroller.current);
        if (part) {
          window.clearTimeout(linger);
          linger = 0;
          setPicked((p) => (p && p.uuid === part.uuid && p.text === part.text ? p : part));
        } else if (!linger) {
          linger = window.setTimeout(() => {
            linger = 0;
            if (!pressing.current) setPicked(null);
          }, LINGER_MS);
        }
      }, 120);
    };
    document.addEventListener("selectionchange", look);
    return () => {
      document.removeEventListener("selectionchange", look);
      window.clearTimeout(settle);
      window.clearTimeout(linger);
    };
  }, [scroller]);
  return { picked, pressing, clear: () => setPicked(null) };
}

/** The button above the message box while words in a message are selected. */
export function SelectionReplyButton({
  picked,
  pressing,
  agent,
  onReply,
  onGone,
}: {
  picked: ReplyRef;
  pressing: React.RefObject<boolean>;
  agent: string;
  onReply: (ref: ReplyRef) => void;
  /** The selection is gone and the button wasn't used: it goes too. */
  onGone: () => void;
}) {
  const whose = picked.role === "user" ? "your message" : agent;
  return (
    <button
      type="button"
      className="sel-reply"
      aria-label={`Reply to the words you selected in ${whose}`}
      // A mouse press would clear the selection first; this keeps it until the click.
      onMouseDown={(e) => e.preventDefault()}
      onPointerDown={() => (pressing.current = true)}
      onPointerUp={() =>
        window.setTimeout(() => {
          if (!pressing.current) return;
          pressing.current = false;
          if (document.getSelection()?.isCollapsed !== false) onGone();
        }, 600)
      }
      onPointerCancel={() => {
        pressing.current = false;
        if (document.getSelection()?.isCollapsed !== false) onGone();
      }}
      onClick={() => {
        pressing.current = false;
        // Let the selection go first: then the message box can take the caret.
        document.getSelection()?.removeAllRanges();
        onReply(picked);
        onGone();
      }}
    >
      <Reply size={14} strokeWidth={1.75} aria-hidden="true" />
      Reply
      <span className="sel-reply-text" aria-hidden="true">
        “{quoteOf(picked.text, 40)}”
      </span>
    </button>
  );
}
