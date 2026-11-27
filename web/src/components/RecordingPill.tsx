import { useEffect, useRef, useState } from "react";
import { Check, LoaderCircle, X } from "lucide-react";
import { VOICE_MAX_SECONDS, clockOf, type VoiceRecorder } from "../voice";
import "../voice.css";

// The bar while recording a voice message, in the message box and on Home's notes.

const BARS = 28;

/** While recording: throw it away, the red dot and time, how loud you are, and done. */
export function RecordingPill({ voice, agent }: { voice: VoiceRecorder; agent: string }) {
  // The newest loudness comes in on the right and the older ones move left.
  const levels = useRef<number[]>(Array(BARS).fill(0));
  const [, redraw] = useState(0);
  useEffect(() => {
    levels.current = [...levels.current.slice(1), voice.level];
    redraw((n) => n + 1);
  }, [voice.level]);
  const starting = voice.phase === "starting";
  const near = VOICE_MAX_SECONDS - voice.elapsed < 60;
  return (
    <div className="rec-pill" role="group" aria-label="Recording a voice message">
      <button type="button" className="btn icon sm muted rec-cancel" aria-label="Throw the recording away" title="Throw it away (Esc)" onClick={voice.cancel}>
        <X size={16} strokeWidth={1.75} aria-hidden="true" />
      </button>
      <span className={`rec-dot ${starting ? "off" : ""}`} aria-hidden="true" />
      <span className="rec-time" role="timer" aria-live="off">
        {clockOf(voice.elapsed)}
        {near && <span className="rec-limit"> / {clockOf(VOICE_MAX_SECONDS)}</span>}
      </span>
      <span className="sr-only" role="status">
        {starting ? "Starting the microphone…" : `Recording. ${agent} will hear it and get the words.`}
      </span>
      <span className="rec-wave" aria-hidden="true">
        {levels.current.map((l, i) => (
          <i key={i} style={{ transform: `scaleY(${Math.max(0.14, Math.min(1, l))})` }} />
        ))}
      </span>
      <button
        type="button"
        className="btn icon sm rec-done"
        aria-label="Done: keep the recording"
        title="Done: keep it to send"
        disabled={starting}
        onClick={voice.finish}
      >
        {starting ? <LoaderCircle className="spin" size={15} strokeWidth={2} aria-hidden="true" /> : <Check size={16} strokeWidth={2.25} aria-hidden="true" />}
      </button>
    </div>
  );
}

