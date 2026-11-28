import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Clock } from "lucide-react";
import type { Item } from "../transcript";

// Jump to a date or time (Resonant's clock): pick a moment, and the conversation scrolls to
// the first message written then or later. The days the conversation spans are offered as
// one-tap chips, each going to that day's first message.

interface Mark {
  uuid: string;
  at: number;
}

/** Messages that can be scrolled to, with the time they were written, oldest first. */
function marks(items: Item[]): Mark[] {
  const out: Mark[] = [];
  for (const i of items) if ((i.kind === "user" || i.kind === "assistant" || i.kind === "wake") && i.uuid && i.at) out.push({ uuid: i.uuid, at: i.at });
  return out.sort((a, b) => a.at - b.at);
}

/** "2026-11-26T14:05", for a datetime-local field, in local time. */
function localValue(at: number): string {
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function dayLabel(at: number): string {
  const d = new Date(at);
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", ...(d.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }) });
}

export function JumpToTime({ items, onJump, openRequest }: { items: Item[]; onJump: (uuid: string) => void; openRequest?: number }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [note, setNote] = useState("");
  const wrap = useRef<HTMLSpanElement>(null);
  const id = useId();
  const list = useMemo(() => (open ? marks(items) : []), [open, items]);
  const days = useMemo(() => {
    const out: { label: string; mark: Mark }[] = [];
    let last = "";
    for (const m of list) {
      const day = new Date(m.at).toDateString();
      if (day !== last) out.push({ label: dayLabel(m.at), mark: m });
      last = day;
    }
    return out.slice(-6);
  }, [list]);

  useEffect(() => {
    if (openRequest) setOpen(true);
  }, [openRequest]);
  useEffect(() => {
    if (!open) return;
    setNote("");
    const first = list[0];
    if (first && !value) setValue(localValue(first.at));
    wrap.current?.querySelector<HTMLInputElement>("input")?.focus();
    const onDown = (e: PointerEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
    // Only on opening: the list is read once there.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const go = (m: Mark) => {
    setOpen(false);
    onJump(m.uuid);
  };
  const jump = () => {
    const at = Date.parse(value);
    if (!Number.isFinite(at)) return setNote("Pick a date and time.");
    if (!list.length) return setNote("No messages here have a time on them.");
    // Earlier than anything here: the first message is the nearest (older ones aren't loaded).
    if (at < list[0].at) return go(list[0]);
    const hit = list.find((m) => m.at >= at);
    if (!hit) return setNote("Nothing was written after that. The last message was " + new Date(list[list.length - 1].at).toLocaleString() + ".");
    go(hit);
  };

  return (
    <span className="usage-wrap jump-wrap" ref={wrap}>
      <button className="btn icon sm muted" aria-label="Jump to a date or time" aria-expanded={open} aria-controls={id} data-tip="Jump to a date or time" onClick={() => setOpen(!open)}>
        <Clock size={16} strokeWidth={1.75} aria-hidden="true" />
      </button>
      {open && (
        <div className="usage-card jump-card" id={id} role="dialog" aria-label="Jump to a date or time">
          <form
            className="jump-form"
            onSubmit={(e) => {
              e.preventDefault();
              jump();
            }}
          >
            <label className="jump-label" htmlFor={`${id}-at`}>
              Go to the first message from
            </label>
            <div className="jump-row">
              <input id={`${id}-at`} type="datetime-local" className="field" value={value} onChange={(e) => setValue(e.target.value)} />
              <button type="submit" className="btn sm primary">
                Go
              </button>
            </div>
          </form>
          {days.length > 1 && (
            <div className="jump-days" aria-label="Days in this conversation">
              {days.map((d) => (
                <button key={d.mark.uuid} type="button" className="chip" onClick={() => go(d.mark)}>
                  {d.label}
                </button>
              ))}
            </div>
          )}
          {note && (
            <p className="ctx-note" role="status">
              {note}
            </p>
          )}
        </div>
      )}
    </span>
  );
}
