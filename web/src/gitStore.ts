import { useEffect, useSyncExternalStore } from "react";
import { gitApi, type GitStatus } from "./gitApi";

// One git status per session, shared by the header's branch chip, the Git card, the details
// card and the Diff tab, so they agree and ask the server once. It refreshes when a turn ends
// or a file changes (the caller's `refreshKey`), every minute while the page is visible, and
// every 15 seconds while a pull request's checks are running.

interface Entry {
  status: GitStatus | null;
  error: string;
  loading: boolean;
  at: number;
}

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const inflight = new Map<string, Promise<void>>();

export function refreshGit(sessionId: string, fresh = false): Promise<void> {
  const running = inflight.get(sessionId);
  if (running && !fresh) return running;
  const prev = entries.get(sessionId);
  entries.set(sessionId, { status: prev?.status ?? null, error: "", loading: true, at: prev?.at ?? 0 });
  emit();
  const p = gitApi
    .status(sessionId, fresh)
    .then((status) => void entries.set(sessionId, { status, error: "", loading: false, at: Date.now() }))
    .catch((err: Error) => void entries.set(sessionId, { status: prev?.status ?? null, error: err.message, loading: false, at: Date.now() }))
    .finally(() => {
      inflight.delete(sessionId);
      emit();
    });
  inflight.set(sessionId, p);
  return p;
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const none: Entry = { status: null, error: "", loading: false, at: 0 };

/** The session's git status, kept fresh. Pass a key that changes when files may have. */
export function useGitStatus(sessionId: string | null, refreshKey = ""): Entry {
  const entry = useSyncExternalStore(subscribe, () => (sessionId ? (entries.get(sessionId) ?? none) : none));
  useEffect(() => {
    if (!sessionId) return;
    // A beat after a turn ends or an edit lands, so the files on disk have caught up.
    const t = setTimeout(() => void refreshGit(sessionId), 300);
    return () => clearTimeout(t);
  }, [sessionId, refreshKey]);
  const pending = Boolean(entry.status?.pr?.checks.pending);
  useEffect(() => {
    if (!sessionId || !entry.status?.repo) return;
    const every = pending ? 15_000 : 60_000;
    const timer = setInterval(() => document.visibilityState === "visible" && void refreshGit(sessionId), every);
    const onVisible = () => document.visibilityState === "visible" && Date.now() - (entries.get(sessionId)?.at ?? 0) > 20_000 && void refreshGit(sessionId);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [sessionId, entry.status?.repo, pending]);
  return entry;
}

/** Ask the session's Git controls to open: the card, or straight into commit or a pull request. */
export function openGit(sessionId: string, what: "card" | "commit" | "pr" = "card") {
  window.dispatchEvent(new CustomEvent("clod:git", { detail: { sessionId, what } }));
}
