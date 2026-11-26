import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Check, Info, X } from "lucide-react";

// App toasts (polish #10): short notes about something you just did, with an optional
// action such as Undo. They stack at the bottom right. Mods' and Claude Code's own
// notifications keep their place at the top right (components/Mods.tsx).

export interface AppToast {
  id: number;
  text: string;
  action?: { label: string; run: () => void };
  /** "done" shows a tick, "info" an i. */
  kind?: "done" | "info" | "error";
  timeoutMs: number;
}

let toasts: AppToast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function toast(t: Omit<AppToast, "id" | "timeoutMs"> & { timeoutMs?: number }): number {
  const id = nextId++;
  toasts = [...toasts, { timeoutMs: t.action ? 5000 : 3000, ...t, id }].slice(-3);
  emit();
  return id;
}

export function dismissToast(id: number) {
  toasts = toasts.filter((t) => t.id !== id);
  emit();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function Toaster() {
  const list = useSyncExternalStore(subscribe, () => toasts);
  return (
    <div className="app-toasts" role="status" aria-live="polite">
      {list.map((t) => (
        <ToastItem key={t.id} t={t} />
      ))}
    </div>
  );
}

function ToastItem({ t }: { t: AppToast }) {
  const [paused, setPaused] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const left = useRef(t.timeoutMs);
  const close = () => {
    setLeaving(true);
    setTimeout(() => dismissToast(t.id), 160);
  };
  useEffect(() => {
    if (paused) return;
    const started = Date.now();
    const id = setTimeout(close, left.current);
    return () => {
      clearTimeout(id);
      left.current = Math.max(1200, left.current - (Date.now() - started));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paused]);
  const Icon = t.kind === "info" || t.kind === "error" ? Info : Check;
  return (
    <div
      className={`app-toast ${t.kind ?? "done"} ${leaving ? "leaving" : ""} ${paused ? "paused" : ""}`}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <Icon size={15} strokeWidth={2} aria-hidden="true" className="app-toast-ic" />
      <span className="app-toast-text">{t.text}</span>
      {t.action && (
        <button
          className="btn xs"
          onClick={() => {
            t.action!.run();
            close();
          }}
        >
          {t.action.label}
        </button>
      )}
      <button className="btn icon xs muted" aria-label="Dismiss" onClick={close}>
        <X size={13} strokeWidth={1.75} aria-hidden="true" />
      </button>
      {t.action && <span className="app-toast-bar" style={{ animationDuration: `${t.timeoutMs}ms` }} aria-hidden="true" />}
    </div>
  );
}
