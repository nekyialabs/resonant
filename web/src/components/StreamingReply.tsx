import { useEffect, useReducer, useState } from "react";
import { formatDuration } from "../transcript";
import { StreamingMarkdown } from "./Markdown";

/**
 * The reply Claude is writing right now, kept outside the conversation's state. Text chunks
 * arrive many times a frame; they are gathered here and drawn at most once per frame, by
 * `StreamingReply` alone, so the rest of the conversation doesn't redraw while Claude writes.
 */
export class DraftStore {
  private text = "";
  private shown = "";
  private frame = 0;
  private listener: ((text: string) => void) | null = null;

  append(piece: string) {
    if (!piece) return;
    this.text += piece;
    if (!this.frame) this.frame = requestAnimationFrame(this.flush);
  }

  /**
   * Drop the draft (a new message started, or the whole reply arrived). Shown at once, not on the
   * next frame, so it goes in the same redraw that brings the finished reply.
   */
  reset() {
    this.text = "";
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.show();
  }

  /** The one view that draws it; returns the way to stop. */
  listen(fn: (text: string) => void) {
    this.listener = fn;
    fn(this.text);
    this.shown = this.text;
    return () => {
      if (this.listener === fn) this.listener = null;
    };
  }

  private flush = () => {
    this.frame = 0;
    this.show();
  };

  private show() {
    if (this.shown === this.text) return;
    this.shown = this.text;
    this.listener?.(this.text);
  }
}

interface Props {
  draft: DraftStore;
  busy: boolean;
  /** An approval is waiting, so "Working" would be wrong. */
  waiting: boolean;
}

/** The streaming reply, or "Working for 12s" while a turn runs and nothing is being written. */
export function StreamingReply({ draft, busy, waiting }: Props) {
  const [text, setText] = useState("");
  useEffect(() => draft.listen(setText), [draft]);
  // When the turn started: "Working for" counts from there, across the replies within it.
  const [since, setSince] = useState<number | null>(null);
  useEffect(() => setSince(busy ? Date.now() : null), [busy]);
  if (text) {
    return (
      <div className="a-prose streaming">
        <StreamingMarkdown text={text} />
      </div>
    );
  }
  if (!busy || waiting) return null;
  return <Working since={since} />;
}

function Working({ since }: { since: number | null }) {
  const elapsed = useElapsed(since);
  return (
    <div className="working">
      <span className="orb small live" aria-hidden="true" />
      <span className="shine">Working{elapsed >= 1000 ? ` for ${formatDuration(elapsed)}` : ""}</span>
    </div>
  );
}

/** Milliseconds since `since`, ticking once a second. */
function useElapsed(since: number | null) {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);
  return since ? Date.now() - since : 0;
}
