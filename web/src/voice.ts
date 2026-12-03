import { useEffect, useRef, useState } from "react";
import { copyAsWav, cutShort, PcmCopy, playsFor } from "./voiceCopy";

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

/** A file extension for a recording's type: "audio/mp4" → "m4a". */
export function extOf(type: string): string {
  return type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : type.includes("wav") ? "wav" : "webm";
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
  /** The page's own copy of the sound, in case the browser's recording comes out short (voiceCopy.ts). */
  copy: PcmCopy | null;
  /** The microphone stopped by itself: a call, the phone locked, a headset unplugged. */
  micEnded: boolean;
  raf: number;
  startedAt: number;
  /** What happens when it stops: keep the recording, or throw it away. */
  keep: boolean;
  /** How loud it was, about 15 times a second, for the waveform drawn while it's sent. */
  levels: number[];
}

/** How a recording went, beyond the file: for the person, and for Claude. */
export interface VoiceTake {
  /** How long the recorder ran, by the clock. */
  ranFor: number;
  /** The microphone stopped by itself, so the person may have gone on talking. */
  micEnded?: boolean;
  /** The browser's recording came out short (it played this long), so Resonant sent its own copy instead. */
  rescued?: number;
  /** The file is short of what was said and there was no copy to send instead: how long it plays. */
  short?: number;
}

/** What to tell the person about a recording that didn't go to plan, or null when it did. */
export function takeNote(take: VoiceTake, seconds: number): string | null {
  if (take.micEnded) {
    return `The microphone stopped by itself at ${clockOf(seconds)} (a call, the screen locking, or a headset going away), so the recording ends there. Play it back, then send it or record the rest.`;
  }
  if (take.short !== undefined) {
    return `This recording plays for ${clockOf(take.short)}, shorter than the ${clockOf(take.ranFor)} you recorded: the end may be missing. Play it back before you send it.`;
  }
  return null;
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
export function useVoiceRecorder(opts: {
  onDone: (file: File, seconds: number, peaks: number[], take: VoiceTake) => void;
  onError: (message: string) => void;
}): VoiceRecorder {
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
    // The sound context is made here, straight from the tap: Safari starts one made later (after
    // the microphone prompt) paused, and then neither the meter nor the copy hear anything.
    let ctx: AudioContext | null = null;
    try {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (Ctx) {
        ctx = new Ctx();
        void ctx.resume().catch(() => {});
      }
    } catch {
      ctx = null;
    }
    const drop = () => void ctx?.close().catch(() => {});
    let stream: MediaStream;
    try {
      // The browser's clean-up is off: noise suppression would take the room away (the music, the
      // kettle, the rain Resonant listens for), and automatic gain would flatten how loud the voice
      // is. Resonant hears the recording as it was.
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    } catch (err) {
      drop();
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
      drop();
      setPhase("idle");
      cbs.current.onError("This browser can't record audio.");
      return;
    }
    const l: Live = { stream, media, chunks: [], ctx: null, copy: null, micEnded: false, raf: 0, startedAt: Date.now(), keep: true, levels: [] };
    live.current = l;
    media.ondataavailable = (e) => {
      if (e.data.size) l.chunks.push(e.data);
    };
    media.onstop = () => {
      release(l);
      if (live.current === l) live.current = null;
      setPhase("idle");
      setLevel(0);
      const ranFor = (Date.now() - l.startedAt) / 1000;
      if (!l.keep) return;
      const copy = l.copy && l.copy.seconds >= 0.5 && l.copy.heardAnything ? l.copy : null;
      const recorded = l.chunks.reduce((n, c) => n + c.size, 0);
      // The microphone gave nothing: on an iPhone that happens when something else holds the
      // microphone (a call, another app, the browser's own dictation).
      if (!recorded && !copy) {
        cbs.current.onError("Nothing was recorded: the microphone sent no sound. Close anything else using it, then try again.");
        return;
      }
      if (ranFor < 0.5) {
        cbs.current.onError("That was too short to keep. Hold on a moment longer after you start talking.");
        return;
      }
      // "audio/webm;codecs=opus" → "audio/webm": the server checks the bare type.
      const mime = (media.mimeType || type || "audio/webm").split(";")[0]!.trim();
      const file = new File(l.chunks, "Voice message", { type: mime });
      const peaks = peaksOf(l.levels);
      const take: VoiceTake = { ranFor, ...(l.micEnded ? { micEnded: true } : {}) };
      void (async () => {
        // Does the browser's file hold all of it? The copy says how much sound there really was.
        const heard = copy ? copy.seconds : ranFor;
        const plays = recorded ? await playsFor(file) : 0;
        if (!cutShort(plays, heard)) return cbs.current.onDone(file, plays ?? ranFor, peaks, take);
        if (copy) {
          take.rescued = plays ?? 0;
          return cbs.current.onDone(new File([copyAsWav(copy)], "Voice message", { type: "audio/wav" }), copy.seconds, peaks, take);
        }
        if (plays === null) return cbs.current.onDone(file, ranFor, peaks, take);
        take.short = plays;
        cbs.current.onDone(file, plays, peaks, take);
      })();
    };
    media.onerror = () => {
      l.keep = false;
      cbs.current.onError("The recording stopped: the microphone went away.");
    };
    // A track ending (a headset unplugged, the phone took a call) ends the recording, kept, and
    // the person is told: they may have gone on talking.
    stream.getAudioTracks()[0]?.addEventListener("ended", () => {
      l.micEnded = true;
      stop(true);
    });

    // How loud (a small analyser on the same stream), and the page's own copy of the sound.
    // Without Web Audio the bars just rest, and there's no copy.
    try {
      if (ctx) {
        void ctx.resume().catch(() => {});
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        const source = ctx.createMediaStreamSource(stream);
        source.connect(analyser);
        l.ctx = ctx;
        keepCopy(ctx, source, l);
        const floats = new Float32Array(analyser.fftSize);
        const bytes = new Uint8Array(analyser.fftSize);
        const meter = newMeter();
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
      if (!l.ctx) drop();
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

/**
 * Keep the plain sound while the recorder runs (voiceCopy.ts). A ScriptProcessor, old but in every
 * browser, and needing no separate module file; it plays into the speakers at zero volume, since
 * some browsers only run a node that leads somewhere.
 */
function keepCopy(ctx: AudioContext, source: MediaStreamAudioSourceNode, l: Live): void {
  try {
    if (typeof ctx.createScriptProcessor !== "function") return;
    const copy = new PcmCopy(ctx.sampleRate, undefined, VOICE_MAX_SECONDS);
    const node = ctx.createScriptProcessor(4096, 1, 1);
    const silent = ctx.createGain();
    silent.gain.value = 0;
    node.onaudioprocess = (e) => {
      if (l.media.state !== "inactive") copy.push(e.inputBuffer.getChannelData(0));
    };
    source.connect(node);
    node.connect(silent);
    silent.connect(ctx.destination);
    l.copy = copy;
  } catch {
    // no copy: the browser's recording is all there is
  }
}
