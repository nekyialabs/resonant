import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronsUpDown } from "lucide-react";

// A Hearth dropdown instead of the browser's (polish #8). On touch screens it stays the
// native control, because the phone's own picker is the better one there. The list is
// drawn on top of everything (fixed, in a portal), so scrolling panels and dialogs can't
// clip it.

export interface SelectOption {
  value: string;
  label: string;
  /** A quieter second part, shown on the right in the list. */
  sub?: string;
  disabled?: boolean;
  /** A small status dot before the label: "on" (sage) or "off" (grey). */
  dot?: "on" | "off";
}

const coarse = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

export function Select({
  value,
  options,
  onChange,
  label,
  className = "",
  variant = "field",
  disabled,
  icon,
  placeholder,
}: {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  /** The accessible name. */
  label: string;
  className?: string;
  /** "field" looks like a text field, "bare" is just text with a chevron. */
  variant?: "field" | "bare";
  disabled?: boolean;
  icon?: ReactNode;
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const wrap = useRef<HTMLSpanElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const typed = useRef({ text: "", at: 0 });
  const current = options.find((o) => o.value === value);

  useEffect(() => {
    if (!open) return;
    const inside = (t: EventTarget | null) => wrap.current?.contains(t as Node) || list.current?.contains(t as Node);
    const close = (e: Event) => !inside(e.target) && setOpen(false);
    const shut = () => setOpen(false);
    document.addEventListener("pointerdown", close, true);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", shut);
    window.addEventListener("blur", shut);
    return () => {
      document.removeEventListener("pointerdown", close, true);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", shut);
      window.removeEventListener("blur", shut);
    };
  }, [open]);

  // Under the control, or above it when there isn't room, kept inside the window.
  useLayoutEffect(() => {
    const b = btn.current?.getBoundingClientRect();
    const l = list.current;
    if (!open || !b || !l) return;
    l.style.minWidth = `${Math.max(b.width, 176)}px`;
    const h = l.offsetHeight;
    const w = l.offsetWidth;
    const up = b.bottom + h + 12 > window.innerHeight && b.top > h + 12;
    l.classList.toggle("up", up);
    const end = wrap.current?.classList.contains("align-end");
    l.style.left = `${Math.min(Math.max(8, end ? b.right - w : b.left), window.innerWidth - w - 8)}px`;
    // Kept inside the window either way, so nothing has to scroll to show it.
    l.style.top = `${Math.max(8, Math.min(up ? b.top - h - 6 : b.bottom + 6, window.innerHeight - h - 8))}px`;
  }, [open]);
  // The highlighted option in view, by scrolling the list alone: scrollIntoView would also scroll
  // the page under it, and any scroll outside the list closes it.
  useLayoutEffect(() => {
    const l = list.current;
    const o = open ? l?.querySelector<HTMLElement>(`[data-i="${hi}"]`) : null;
    if (!l || !o) return;
    if (o.offsetTop < l.scrollTop) l.scrollTop = o.offsetTop - 4;
    else if (o.offsetTop + o.offsetHeight > l.scrollTop + l.clientHeight) l.scrollTop = o.offsetTop + o.offsetHeight - l.clientHeight + 4;
  }, [open, hi]);

  if (coarse) {
    return (
      <span className={`select native sel-${variant} ${className}`}>
        {icon}
        <select value={value} disabled={disabled} aria-label={label} onChange={(e) => onChange(e.target.value)}>
          {placeholder && !current && <option value="">{placeholder}</option>}
          {options.map((o) => (
            <option key={o.value} value={o.value} disabled={o.disabled}>
              {o.label}
              {o.sub ? ` · ${o.sub}` : ""}
            </option>
          ))}
        </select>
        <ChevronsUpDown size={13} strokeWidth={1.75} aria-hidden="true" className="select-chev" />
      </span>
    );
  }

  const enabled = options.map((o, i) => (o.disabled ? -1 : i)).filter((i) => i >= 0);
  const openAt = () => {
    const i = options.findIndex((o) => o.value === value);
    setHi(i >= 0 ? i : (enabled[0] ?? 0));
    setOpen(true);
  };
  const choose = (i: number) => {
    const o = options[i];
    if (!o || o.disabled) return;
    onChange(o.value);
    setOpen(false);
    btn.current?.focus();
  };
  const move = (d: number) => {
    const at = enabled.indexOf(hi);
    setHi(enabled[(at + d + enabled.length) % enabled.length] ?? hi);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
        e.preventDefault();
        openAt();
      }
      return;
    }
    if (e.key === "ArrowDown") (e.preventDefault(), move(1));
    else if (e.key === "ArrowUp") (e.preventDefault(), move(-1));
    else if (e.key === "Home") (e.preventDefault(), setHi(enabled[0] ?? 0));
    else if (e.key === "End") (e.preventDefault(), setHi(enabled[enabled.length - 1] ?? 0));
    else if (e.key === "Enter" || e.key === " ") (e.preventDefault(), choose(hi));
    else if (e.key === "Escape") (e.preventDefault(), e.stopPropagation(), setOpen(false));
    else if (e.key === "Tab") setOpen(false);
    else if (e.key.length === 1) {
      // Type to jump, like a native list.
      const now = Date.now();
      typed.current = { text: (now - typed.current.at < 700 ? typed.current.text : "") + e.key.toLowerCase(), at: now };
      const i = options.findIndex((o) => !o.disabled && o.label.toLowerCase().startsWith(typed.current.text));
      if (i >= 0) setHi(i);
    }
  };

  return (
    <span ref={wrap} className={`select sel-${variant} ${open ? "open" : ""} ${className}`}>
      <button
        ref={btn}
        type="button"
        className="select-btn"
        aria-label={current ? `${label}: ${current.label}` : label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? `${id}-list` : undefined}
        aria-activedescendant={open ? `${id}-${hi}` : undefined}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openAt())}
        onKeyDown={onKey}
      >
        {icon}
        {current?.dot && <span className={`select-dot ${current.dot}`} aria-hidden="true" />}
        <span className="select-val">{current?.label ?? placeholder ?? ""}</span>
        <ChevronsUpDown size={13} strokeWidth={1.75} aria-hidden="true" className="select-chev" />
      </button>
      {open &&
        createPortal(
        <div ref={list} id={`${id}-list`} className="select-list" role="listbox" aria-label={label} onPointerDown={(e) => e.preventDefault()}>
          {options.map((o, i) => (
            <div
              key={o.value}
              id={`${id}-${i}`}
              data-i={i}
              role="option"
              aria-selected={o.value === value}
              aria-disabled={o.disabled || undefined}
              className={`select-opt ${i === hi ? "hi" : ""}`}
              onPointerMove={() => !o.disabled && setHi(i)}
              onClick={() => choose(i)}
            >
              {o.dot && <span className={`select-dot ${o.dot}`} aria-hidden="true" />}
              <span className="select-opt-label">{o.label}</span>
              {o.sub && <span className="select-opt-sub">{o.sub}</span>}
              {o.value === value && <Check size={14} strokeWidth={2} aria-hidden="true" className="select-check" />}
            </div>
          ))}
        </div>,
          document.body,
        )}
    </span>
  );
}
