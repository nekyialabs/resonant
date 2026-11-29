import { useEffect, useRef, useState } from "react";

// Recording a voice message in the message box: the microphone, how loud it is right now (for
// the little waveform), the time so far, and the finished recording as an audio file. Resonant sends
// it like any audio attachment, so the machine hears it and writes down the words
// (server/hearing.ts).

/** The longest voice message: at 64 kbps that is about 7 MB, well under the 15 MB audio limit. */
export const VOICE_MAX_SECONDS = 15 * 60;

export type VoicePhase = "idle" | "starting" | "recording";

/** Whether this browser can record here: it needs a microphone API, MediaRecorder, and HTTPS. */
export function canRecordVoice(): boolean {
  return typeof window !== "undefined" && typeof MediaRecorder !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);
}

/** Opus in WebM (Chrome, Firefox, Android) or AAC in MP4 (Safari, iPhone). */
function pickType(): string | undefined {
  const types = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus", "audio/webm"];
  return types.find((t) => {
    try {
      return MediaRecorder.isTypeSupported(t);
    } catch {
      return false;
    }
  });
}

/** "0:07", "12:30". */
export function clockOf(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** How many bars a voice message's waveform has, as the chat's audio player draws it. */
export const VOICE_BARS = 40;

/**
 * The recording's loudness in VOICE_BARS bars, 0 to 1: the loudest moment in each slice, scaled
 * so the loudest bar is full height. Empty when there was no meter.
 */
/**
 * How full the meter is (0 to 1) for a stretch's loudness (its RMS, 0 to 1). The microphone isn't
 * evened out by the browser's automatic gain any more (so Resonant hears how loud the voice really
 * is), and a phone held away gives a far quieter signal than a headset. So the meter evens itself
 * out: it shows the last METER_RANGE_DB decibels under the loudest moment so far (which slowly
 * eases back), and any microphone fills the bars. Measured in floats: bytes were too coarse.
 */
export const METER_RANGE_DB = 40;
const METER_START_DB = -30;
const METER_EASE_DB = 0.3;
export interface Meter {
  top: number;
}
export const newMeter = (): Meter => ({ top: METER_START_DB });
export function meterLevel(rms: number, m: Meter): number {
  const db = 20 * Math.log10(Math.max(rms, 1e-6));
  m.top = Math.max(db, m.top - METER_EASE_DB, METER_START_DB - 15);
  const x = Math.min(1, Math.max(0, (db - (m.top - METER_RANGE_DB)) / METER_RANGE_DB));
  return x ** 1.3;
}

export function peaksOf(levels: number[], bars = VOICE_BARS): number[] {
  if (!levels.length) return [];
  const out: number[] = [];
  for (let i = 0; i < bars; i++) {
    const from = Math.floor((i * levels.length) / bars);
    const to = Math.max(from + 1, Math.floor(((i + 1) * levels.length) / bars));
    let max = 0;
    for (let j = from; j < to && j < levels.length; j++) max = Math.max(max, levels[j]!);
    out.push(max);
  }
  const top = Math.max(...out);
  return top > 0 ? out.map((v) => Math.round((v / top) * 100) / 100) : out;
}

/** What to tell the person when the microphone won't open. */
function micError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Resonant can't use the microphone. Allow it for this site in your browser's settings, then press the microphone again.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No microphone found on this device.";
  if (name === "NotReadableError" || name === "AbortError") return "The microphone is busy in another app. Close that, then try again.";
  return "Couldn't start recording.";
}

interface Live {
  stream: MediaStream;
  media: MediaRecorder;
  chunks: Blob[];
  ctx: AudioContext | null;
  raf: number;
  startedAt: number;
  /** What happens when it stops: keep the recording, or throw it away. */
  keep: boolean;
  /** How loud it was, about 15 times a second, for the waveform drawn while it's sent. */
  levels: number[];
}

export interface VoiceRecorder {
  phase: VoicePhase;
  /** 0 to 1, how loud the microphone is right now. */
  level: number;
  /** Seconds so far. */
  elapsed: number;
  start: () => void;
  /** Stop and keep the recording (onDone gets it). */
  finish: () => void;
  /** Stop and throw it away. */
  cancel: () => void;
}

/**
 * The recorder behind the microphone button. onDone gets the finished file and its length;
 * onError a sentence for the person.
 */
export function useVoiceRecorder(opts: { onDone: (file: File, seconds: number, peaks: number[]) => void; onError: (message: string) => void }): VoiceRecorder {
  const [phase, setPhase] = useState<VoicePhase>("idle");
  const [level, setLevel] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const live = useRef<Live | null>(null);
  const cbs = useRef(opts);
  cbs.current = opts;

  const release = (l: Live) => {
    cancelAnimationFrame(l.raf);
    l.stream.getTracks().forEach((t) => t.stop());
    void l.ctx?.close().catch(() => {});
  };

  const stop = (keep: boolean) => {
    const l = live.current;
    if (!l) return;
    l.keep = keep;
    if (l.media.state !== "inactive") l.media.stop();
    else release(l);
  };

  const start = async () => {
    if (live.current || phase !== "idle") return;
    setPhase("starting");
    setLevel(0);
    setElapsed(0);
    let stream: MediaStream;
    try {
      // The browser's clean-up is off: noise suppression would take the room away (the music, the
      // kettle, the rain Resonant listens for), and automatic gain would flatten how loud the voice
      // is. Resonant hears the recording as it was.
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    } catch (err) {
      setPhase("idle");
      cbs.current.onError(micError(err));
      return;
    }
    const type = pickType();
    let media: MediaRecorder;
    try {
      media = new MediaRecorder(stream, { ...(type ? { mimeType: type } : {}), audioBitsPerSecond: 64_000 });
    } catch {
      stream.getTracks().forEach((t) => t.stop());
      setPhase("idle");
      cbs.current.onError("This browser can't record audio.");
      return;
    }
    const l: Live = { stream, media, chunks: [], ctx: null, raf: 0, startedAt: Date.now(), keep: true, levels: [] };
    live.current = l;
    media.ondataavailable = (e) => {
      if (e.data.size) l.chunks.push(e.data);
    };
    media.onstop = () => {
      release(l);
      if (live.current === l) live.current = null;
      setPhase("idle");
      setLevel(0);
      const seconds = (Date.now() - l.startedAt) / 1000;
      if (!l.keep) return;
      // The microphone gave nothing: on an iPhone that happens when something else holds the
      // microphone (a call, another app, the browser's own dictation).
      if (!l.chunks.reduce((n, c) => n + c.size, 0)) {
        cbs.current.onError("Nothing was recorded: the microphone sent no sound. Close anything else using it, then try again.");
        return;
      }
      if (seconds < 0.5) {
        cbs.current.onError("That was too short to keep. Hold on a moment longer after you start talking.");
        return;
      }
      // "audio/webm;codecs=opus" → "audio/webm": the server checks the bare type.
      const mime = (media.mimeType || type || "audio/webm").split(";")[0]!.trim();
      cbs.current.onDone(new File(l.chunks, "Voice message", { type: mime }), seconds, peaksOf(l.levels));
    };
    media.onerror = () => {
      l.keep = false;
      cbs.current.onError("The recording stopped: the microphone went away.");
    };
    // A track ending (a headset unplugged, the phone took a call) ends the recording, kept.
    stream.getAudioTracks()[0]?.addEventListener("ended", () => stop(true));

    // How loud: a small analyser on the same stream. Without Web Audio the bars just rest.
    try {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (Ctx) {
        const ctx = new Ctx();
        // Safari starts an AudioContext paused when it isn't made straight from a tap.
        void ctx.resume().catch(() => {});
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        ctx.createMediaStreamSource(stream).connect(analyser);
        const floats = new Float32Array(analyser.fftSize);
        const bytes = new Uint8Array(analyser.fftSize);
        const meter = newMeter();
        l.ctx = ctx;
        let last = 0;
        const tick = (t: number) => {
          l.raf = requestAnimationFrame(tick);
          if (t - last < 66) return;
          last = t;
          let sum = 0;
          if (analyser.getFloatTimeDomainData) {
            analyser.getFloatTimeDomainData(floats);
            for (const v of floats) sum += v * v;
          } else {
            analyser.getByteTimeDomainData(bytes);
            for (const v of bytes) sum += ((v - 128) / 128) ** 2;
          }
          const level = meterLevel(Math.sqrt(sum / analyser.fftSize), meter);
          setLevel(level);
          if (l.media.state === "recording" && l.levels.length < VOICE_MAX_SECONDS * 16) l.levels.push(level);
        };
        l.raf = requestAnimationFrame(tick);
      }
    } catch {
      // no meter
    }
    // One piece at the end, no timeslice: Safari's MP4 pieces don't always join into one file.
    media.start();
    l.startedAt = Date.now();
    setPhase("recording");
  };

  // The clock, and the limit.
  useEffect(() => {
    if (phase !== "recording") return;
    const t = window.setInterval(() => {
      const l = live.current;
      if (!l) return;
      const s = (Date.now() - l.startedAt) / 1000;
      setElapsed(s);
      if (s >= VOICE_MAX_SECONDS) stop(true);
    }, 250);
    return () => window.clearInterval(t);
  }, [phase]);

  // Leaving the page (or the session) never leaves the microphone on.
  useEffect(
    () => () => {
      const l = live.current;
      if (!l) return;
      l.keep = false;
      if (l.media.state !== "inactive") l.media.stop();
      release(l);
      live.current = null;
    },
    [],
  );

  return { phase, level, elapsed, start: () => void start(), finish: () => stop(true), cancel: () => stop(false) };
}
