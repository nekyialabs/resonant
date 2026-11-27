import { useState } from "react";
import { MessageSquareQuote } from "lucide-react";

/**
 * What was said in an audio file, as Whisper wrote it down on the machine. It starts hidden
 * behind an underlined "Expand text" button; opened, it's a quote, with when each stretch starts
 * if there were several. Used in chat and on Home.
 */
export function HeardWords({ words, note, className = "" }: { words: { at: string | null; text: string }[]; note?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const title = note ? `What was said, written down on this machine (${note})` : "What was said, written down on this machine";
  if (!words.length) {
    return note ? (
      <span className={`heard-words empty ${className}`} title={title}>
        <MessageSquareQuote size={12} strokeWidth={1.75} aria-hidden="true" /> {/^Couldn't/.test(note) ? note : "No words made out"}
      </span>
    ) : null;
  }
  return (
    <span className={`heard-words ${className}`}>
      <button type="button" className="heard-words-more" aria-expanded={open} title={title} onClick={() => setOpen((o) => !o)}>
        {open ? "Hide text" : "Expand text"}
      </button>
      {open && (
        <span className="heard-words-body">
          {words.map((w, i) => (
            <span key={i} className="heard-words-line">
              {w.at && <time className="heard-words-at">{w.at}</time>}
              <q>{w.text}</q>
            </span>
          ))}
        </span>
      )}
    </span>
  );
}

/** A Home note's words (server/listen/speech.ts Words) in the shape HeardWords shows. */
export function wordLines(w: { segments: { at: number; text: string }[] }): { at: string | null; text: string }[] {
  const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
  return w.segments.length === 1 ? [{ at: null, text: w.segments[0]!.text }] : w.segments.map((s) => ({ at: clock(s.at), text: s.text }));
}
