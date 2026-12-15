import { useEffect, useRef, useState } from "react";
import { LoaderCircle, Pause, Play } from "lucide-react";
import { useAgentName } from "../agent";
import { sessionApiBase } from "../api";
import { useWorkbench } from "../workbench";

// Listen to a reply in the agent's own voice. The first press asks Resonant to speak it (the
// voice server makes the audio, which takes a few seconds); after that it plays from the copy
// Resonant keeps. One reply plays at a time: starting another stops the last.

type State = "idle" | "making" | "playing" | "paused" | "failed";

let current: { audio: HTMLAudioElement; stop: () => void } | null = null;

// Whether this machine can speak at all (Settings › Hearing › Speaking: a voice server with a
// voice, or ElevenLabs), asked once a minute at most and shared by every message, so the button
// only shows when pressing it can work.
// Asked of the machine the session runs on, which speaks it (and whose Settings › Hearing › Speaking
// applies), so a session on another machine is spoken there.
const ready = new Map<string, { at: number; job: Promise<boolean> }>();
/** Ask again next time: the speaking choice just changed. */
export function forgetSpeechReady(): void {
  ready.clear();
}
function speechReady(base: string): Promise<boolean> {
  const kept = ready.get(base);
  if (kept && Date.now() - kept.at < 60_000) return kept.job;
  const job = fetch(`${base}/speak`)
    .then((r) => (r.ok ? (r.json() as Promise<{ ready: boolean }>) : { ready: false }))
    .then((r) => Boolean(r.ready))
    .catch(() => false);
  ready.set(base, { at: Date.now(), job });
  return job;
}

function useSpeechReady(base: string): boolean {
  const [ok, setOk] = useState(false);
  useEffect(() => {
    let live = true;
    void speechReady(base).then((v) => live && setOk(v));
    return () => {
      live = false;
    };
  }, [base]);
  return ok;
}

/** The words worth saying: no code, links or markdown marks. */
export function spokenText(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[#>\-*+\s]+/gm, "")
    .replace(/[*_~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export function SpeakButton({ uuid, text }: { uuid?: string; text: string }) {
  const agent = useAgentName();
  const sessionId = useWorkbench()?.sessionId;
  const [state, setState] = useState<State>("idle");
  const [at, setAt] = useState(0);
  const [length, setLength] = useState(0);
  const audio = useRef<HTMLAudioElement | null>(null);
  const url = useRef<string | null>(null);
  const words = spokenText(text);
  const base = sessionId ? sessionApiBase(sessionId) : "/api";
  const canSpeak = useSpeechReady(base);

  useEffect(
    () => () => {
      audio.current?.pause();
      if (url.current) URL.revokeObjectURL(url.current);
    },
    [],
  );

  if (!uuid || !words || (!canSpeak && state === "idle")) return null;

  const play = (a: HTMLAudioElement) => {
    if (current && current.audio !== a) current.stop();
    current = { audio: a, stop: () => (a.pause(), setState("paused")) };
    void a.play().then(
      () => setState("playing"),
      () => setState("failed"),
    );
  };

  const press = async () => {
    if (state === "making") return;
    if (state === "playing") {
      audio.current?.pause();
      setState("paused");
      return;
    }
    if (audio.current) return play(audio.current);
    setState("making");
    try {
      const r = await fetch(`${base}/speak`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, uuid, text: words }),
        credentials: "same-origin",
      });
      if (!r.ok) throw new Error(String(r.status));
      url.current = URL.createObjectURL(await r.blob());
      const a = new Audio(url.current);
      a.onloadedmetadata = () => setLength(a.duration || 0);
      a.ontimeupdate = () => setAt(a.currentTime);
      a.onended = () => (setState("idle"), setAt(0));
      audio.current = a;
      play(a);
    } catch {
      setState("failed");
    }
  };

  const label =
    state === "making" ? `Making ${agent}'s voice…` : state === "playing" ? "Pause" : state === "failed" ? "Couldn't speak this. Try again" : `Listen to ${agent}`;
  const showing = state === "playing" || state === "paused";
  return (
    <button
      type="button"
      className={`btn icon xs muted speak-btn ${state} ${showing ? "wide" : ""}`}
      aria-label={label}
      data-tip={label}
      aria-pressed={state === "playing"}
      onClick={press}
    >
      {state === "making" ? (
        <LoaderCircle size={14} strokeWidth={1.75} className="spin" aria-hidden="true" />
      ) : state === "playing" ? (
        <Pause size={14} strokeWidth={1.75} aria-hidden="true" />
      ) : (
        <Play size={14} strokeWidth={1.75} aria-hidden="true" />
      )}
      {showing && (
        <>
          <span className="speak-bar" aria-hidden="true">
            <span style={{ width: `${length ? Math.min(100, (at / length) * 100) : 0}%` }} />
          </span>
          <span className="speak-time">{clock(length ? length - at : 0)}</span>
        </>
      )}
    </button>
  );
}
