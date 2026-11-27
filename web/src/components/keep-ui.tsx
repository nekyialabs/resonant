import { useEffect, useRef, type ReactNode } from "react";
import { RotateCw, X } from "lucide-react";
import type { ServerMessage } from "../api";
import type { By } from "../keep-api";

// Small pieces shared by Keep's shelves (Keep.tsx, KeepShelf.tsx): times as this device writes
// them, plain number words, who-did-it, a section with its label, a part that couldn't be read,
// and the sheet that rises from the bottom on a phone.

export type Socket = { on: (fn: (msg: ServerMessage) => void) => () => void };
export type Act = (fn: () => Promise<unknown>) => Promise<void>;

export const I = { size: 14, strokeWidth: 1.75, "aria-hidden": true } as const;


/** "08:10", as this device writes times. */
export function hm(time: string): string {
  const [h, m] = time.split(":").map(Number);
  const d = new Date();
  d.setHours(h!, m!, 0, 0);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
export const at = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
/** "Thu 26 Nov", or "Thu 26 Nov 21:40" with a time. */
export function when(iso: string, time = true): string {
  const d = new Date(iso);
  const day = d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
  return time ? `${day} ${at(iso)}` : day;
}
export const dayName = (day: string, long = false) =>
  new Date(`${day}T12:00:00`).toLocaleDateString([], long ? { weekday: "long", day: "numeric", month: "long" } : { weekday: "short", day: "numeric", month: "short" });
export const weekdayName = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString([], { weekday: "long" });
export function shift(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
export const nowHM = () => {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
/** "21:40" in 24-hour form from an ISO time, for sorting beside routine times. */
export const localHM = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve"];
export const word = (n: number, lower = false) => {
  const w = WORDS[n] ?? String(n);
  return lower ? w.toLowerCase() : w;
};
export const plural = (n: number, one: string, many = `${one}s`) => (n === 1 ? one : many);


export function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="kp-sec" aria-label={label}>
      <h2 className="kp-lbl">{label}</h2>
      {children}
    </section>
  );
}

export function PartError({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div className="kp-err" role="alert">
      <p>{text}</p>
      <button className="btn sm" onClick={onRetry}>
        <RotateCw {...I} /> Try again
      </button>
    </div>
  );
}

export const whoName = (by: By, name: string) => (by.kind === "you" ? "You" : name);
export function Who({ by, name }: { by: By; name: string }) {
  return <span className={`kp-who ${by.kind === "you" ? "you" : "agent"}`}>{whoName(by, name)}</span>;
}

export function SheetView({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ref.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      before?.focus?.({ preventScroll: true });
    };
  }, [onClose]);
  return (
    <div className="kp-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} tabIndex={-1} className="kp-sheet" role="dialog" aria-modal="true" aria-label={title}>
        <div className="kp-sheet-h">
          <h2>{title}</h2>
          <button className="kp-step kp-close" aria-label="Close" onClick={onClose}>
            <X {...I} size={16} />
          </button>
        </div>
        <div className="kp-sheet-b">{children}</div>
      </div>
    </div>
  );
}

