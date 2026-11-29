import { useCallback, useEffect, useRef, useState } from "react";
import { Bell, Puzzle, X } from "lucide-react";
import type { ModStatus } from "../../../server/protocol";

// What Claude Code mods push without being asked: a status line each ($.ui.status) and
// toasts ($.ui.toast). Claude Code's own notifications use the same toasts. Mod text is
// third-party: it is only ever drawn as text, never as HTML.

/** One quiet line under the composer, like the terminal's status line. */
export function ModStatusStrip({ items }: { items: ModStatus[] }) {
  if (!items.length) return null;
  return (
    <div className="mod-strip" aria-label="Mod status">
      {items.map((s) => (
        <span key={s.plugin} className="mod-status" title={`${s.plugin}: ${s.text}`}>
          <Puzzle size={12} strokeWidth={1.75} aria-hidden="true" />
          <span className="sr-only">{s.plugin}: </span>
          {s.text}
        </span>
      ))}
    </div>
  );
}

export interface Toast {
  id: string;
  text: string;
  /** The mod that sent it, or null for Claude Code itself. */
  plugin: string | null;
  timeoutMs: number;
  urgent?: boolean;
}

const MAX_TOASTS = 4;

/** Toasts from SDK messages: system/ui_toast (mods) and system/notification (Claude Code). */
export function toastFrom(message: unknown): Toast | null {
  const m = message as {
    type?: string;
    subtype?: string;
    uuid?: string;
    plugin?: unknown;
    text?: unknown;
    timeout_ms?: unknown;
    priority?: string;
  };
  if (m?.type !== "system" || typeof m.text !== "string" || !m.text.trim()) return null;
  const timeout = typeof m.timeout_ms === "number" && m.timeout_ms > 0 ? m.timeout_ms : 4000;
  const id = m.uuid ?? `${Date.now()}-${Math.random()}`;
  if (m.subtype === "ui_toast") {
    return { id, text: m.text, plugin: typeof m.plugin === "string" ? m.plugin : null, timeoutMs: timeout };
  }
  if (m.subtype === "notification") {
    const urgent = m.priority === "high" || m.priority === "immediate";
    return { id, text: m.text, plugin: null, timeoutMs: urgent ? Math.max(timeout, 8000) : timeout, urgent };
  }
  return null;
}

export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((t: Toast) => {
    setToasts((list) => [...list.filter((x) => x.id !== t.id), t].slice(-MAX_TOASTS));
  }, []);
  const dismiss = useCallback((id: string) => setToasts((list) => list.filter((x) => x.id !== id)), []);
  const clear = useCallback(() => setToasts([]), []);
  return { toasts, push, dismiss, clear };
}

export function Toasts({ toasts, onDismiss }: { toasts: Toast[]; onDismiss: (id: string) => void }) {
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <ToastCard key={t.id} toast={t} onDismiss={onDismiss} />
      ))}
    </div>
  );
}

function ToastCard({ toast, onDismiss }: { toast: Toast; onDismiss: (id: string) => void }) {
  // Pauses while hovered or focused, so it can be read.
  const [paused, setPaused] = useState(false);
  const left = useRef(toast.timeoutMs);
  useEffect(() => {
    if (paused) return;
    const started = Date.now();
    const id = setTimeout(() => onDismiss(toast.id), left.current);
    return () => {
      clearTimeout(id);
      left.current = Math.max(1000, left.current - (Date.now() - started));
    };
  }, [paused, toast.id, onDismiss]);

  return (
    <div
      className={`toast${toast.urgent ? " urgent" : ""}`}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      {toast.plugin ? (
        <Puzzle size={16} strokeWidth={1.75} aria-hidden="true" className="toast-ic" />
      ) : (
        <Bell size={16} strokeWidth={1.75} aria-hidden="true" className="toast-ic" />
      )}
      <div className="toast-body">
        <div className="toast-text">{toast.text}</div>
        <div className="toast-from">{toast.plugin ?? "Claude Code"}</div>
      </div>
      <button className="btn icon xs muted" aria-label="Dismiss" title="Dismiss" onClick={() => onDismiss(toast.id)}>
        <X size={14} strokeWidth={1.75} aria-hidden="true" />
      </button>
    </div>
  );
}
