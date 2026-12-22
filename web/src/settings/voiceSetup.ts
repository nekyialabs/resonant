import { useCallback, useEffect, useRef, useState } from "react";
import { apiFor, type CloudVoiceInfo, type SpeakingInfo, type VoiceServerInfo } from "../api";
import type { RequestError } from "../httpError";

// Settings › Hearing keeps three things per machine: the cloud (OpenRouter, server/cloud-voice.ts),
// Speaking (server/speak.ts) and the voice server (server/listen/remote.ts). One page shows them
// by job, so they're loaded here once and shared: a change in one group shows in the others.

/** Each part, or null while it loads; `old` when the machine's Resonant is older than that part. */
export interface VoiceSetup {
  cloud: CloudVoiceInfo | null;
  speaking: SpeakingInfo | null;
  server: VoiceServerInfo | null;
  old: { cloud: boolean; speaking: boolean; server: boolean };
  loadError: string;
  setCloud: (c: CloudVoiceInfo) => void;
  setSpeaking: (s: SpeakingInfo) => void;
  setServer: (v: VoiceServerInfo) => void;
  /** Load the cloud and Speaking again: API only and the Speaking choice change both. */
  reload: () => Promise<void>;
}

export function useVoiceSetup(machine: string): VoiceSetup {
  const [cloud, setCloud] = useState<CloudVoiceInfo | null>(null);
  const [speaking, setSpeaking] = useState<SpeakingInfo | null>(null);
  const [server, setServer] = useState<VoiceServerInfo | null>(null);
  const [old, setOld] = useState({ cloud: false, speaking: false, server: false });
  const [loadError, setLoadError] = useState("");

  useEffect(() => {
    let cancelled = false;
    setCloud(null);
    setSpeaking(null);
    setServer(null);
    setOld({ cloud: false, speaking: false, server: false });
    setLoadError("");
    const api = apiFor(machine);
    const load = <T>(part: keyof VoiceSetup["old"], get: () => Promise<T>, set: (v: T) => void) =>
      get()
        .then((v) => !cancelled && set(v))
        .catch((err: RequestError) => {
          if (cancelled) return;
          if (err.status === 404) setOld((o) => ({ ...o, [part]: true }));
          else setLoadError(err.message);
        });
    void load("cloud", api.cloudVoice, setCloud);
    void load("speaking", api.speaking, setSpeaking);
    void load("server", () => api.voiceServer(), setServer);
    return () => {
      cancelled = true;
    };
  }, [machine]);

  const reload = useCallback(async () => {
    const api = apiFor(machine);
    const [c, s] = await Promise.allSettled([api.cloudVoice(), api.speaking()]);
    if (c.status === "fulfilled") setCloud(c.value);
    if (s.status === "fulfilled") setSpeaking(s.value);
  }, [machine]);

  return { cloud, speaking, server, old, loadError, setCloud, setSpeaking, setServer, reload };
}

/** Who hears voice notes: the cloud first when it's on, then a voice server, then the machine itself. */
export type HeardBy = "here" | "voice-server" | "cloud";

export function heardBy(cloud: CloudVoiceInfo | null, server: VoiceServerInfo | null): HeardBy {
  if (cloud?.hasKey && cloud.words.on) return "cloud";
  if (server?.connected && server.on !== false) return "voice-server";
  return "here";
}

/** A group's saving: what's busy, "Saved." for a moment, or what went wrong. */
export function useSaver() {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const run = useCallback(async (what: string, fn: () => Promise<unknown>, flash = true): Promise<boolean> => {
    setBusy(what);
    setError("");
    setSaved(false);
    try {
      await fn();
      if (flash) {
        setSaved(true);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setSaved(false), 1500);
      }
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setBusy("");
    }
  }, []);

  return { busy, error, saved, run, setError };
}
