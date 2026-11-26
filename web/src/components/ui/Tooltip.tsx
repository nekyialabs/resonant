import { useEffect, useRef, useState } from "react";
import { SHORTCUTS, comboKeys, type ShortcutId } from "../../shortcuts";

// Hearth tooltips (polish #6). One layer for the whole app: it takes over every `title`
// attribute, so the browser's own slow, unstyled tooltip never shows. Add
// data-shortcut="palette" (a ShortcutId) to show that shortcut's keys inside it.
// Mouse and keyboard focus only: touch screens have no hover, so nothing shows there.

interface Tip {
  text: string;
  keys: string[];
  rect: DOMRect;
}

const SHOW_DELAY = 350;
/** Moving from one tooltip to the next within this long shows the next one at once. */
const WARM_FOR = 400;

function takeOver(el: HTMLElement): string {
  const title = el.getAttribute("title");
  if (title) {
    el.dataset.tip = title;
    el.removeAttribute("title");
    // An icon-only control kept its name in the title: keep it for screen readers.
    if (!el.getAttribute("aria-label") && !el.textContent?.trim()) el.setAttribute("aria-label", title);
  }
  return el.dataset.tip ?? "";
}

export function TooltipLayer() {
  const [tip, setTip] = useState<Tip | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number; below: boolean } | null>(null);

  useEffect(() => {
    if (matchMedia("(hover: none)").matches) {
      // Touch: still strip titles, so a long-press doesn't show the browser's version.
      const strip = (e: Event) => {
        const el = (e.target as Element | null)?.closest?.("[title]") as HTMLElement | null;
        if (el) takeOver(el);
      };
      document.addEventListener("pointerdown", strip, true);
      return () => document.removeEventListener("pointerdown", strip, true);
    }
    let timer = 0;
    let current: HTMLElement | null = null;
    let lastHidden = 0;
    let shown = false;
    const hide = () => {
      clearTimeout(timer);
      if (shown) lastHidden = Date.now();
      shown = false;
      current = null;
      setTip(null);
    };
    const show = (el: HTMLElement) => {
      const text = takeOver(el);
      if (!text) return;
      const id = el.dataset.shortcut as ShortcutId | undefined;
      const keys = id && SHORTCUTS[id] ? comboKeys(SHORTCUTS[id].combo) : [];
      clearTimeout(timer);
      current = el;
      const go = () => {
        if (current !== el || !el.isConnected) return;
        shown = true;
        setTip({ text, keys, rect: el.getBoundingClientRect() });
      };
      if (shown || Date.now() - lastHidden < WARM_FOR) go();
      else timer = window.setTimeout(go, SHOW_DELAY);
    };
    const target = (e: Event) => (e.target as Element | null)?.closest?.("[title], [data-tip]") as HTMLElement | null;
    const over = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      const el = target(e);
      if (el === current) return;
      if (!el) return hide();
      if (shown) {
        shown = false;
        lastHidden = Date.now();
        setTip(null);
      }
      show(el);
    };
    const focus = (e: FocusEvent) => {
      const el = target(e);
      if (el && el === e.target && el.matches(":focus-visible")) show(el);
    };
    const leave = (e: PointerEvent) => {
      if (!current) return;
      const to = e.relatedTarget as Node | null;
      if (to && current.contains(to)) return;
      if (!to || !(to as Element).closest?.("[title], [data-tip]")) hide();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && hide();
    document.addEventListener("pointerover", over, true);
    document.addEventListener("pointerout", leave, true);
    document.addEventListener("pointerdown", hide, true);
    document.addEventListener("focusin", focus, true);
    document.addEventListener("focusout", hide, true);
    document.addEventListener("keydown", key, true);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("blur", hide);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerover", over, true);
      document.removeEventListener("pointerout", leave, true);
      document.removeEventListener("pointerdown", hide, true);
      document.removeEventListener("focusin", focus, true);
      document.removeEventListener("focusout", hide, true);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("blur", hide);
    };
  }, []);

  // Place it above the control, or below when there's no room, kept inside the window.
  useEffect(() => {
    if (!tip || !ref.current) return setPos(null);
    const box = ref.current.getBoundingClientRect();
    const gap = 8;
    const below = tip.rect.top - box.height - gap < 8;
    const y = below ? tip.rect.bottom + gap : tip.rect.top - box.height - gap;
    const x = Math.min(Math.max(8, tip.rect.left + tip.rect.width / 2 - box.width / 2), window.innerWidth - box.width - 8);
    setPos({ x, y, below });
  }, [tip]);

  if (!tip) return null;
  return (
    <div
      ref={ref}
      className={`tooltip ${pos ? "in" : ""} ${pos?.below ? "below" : ""}`}
      role="tooltip"
      style={pos ? { left: pos.x, top: pos.y } : { left: -9999, top: -9999 }}
    >
      <span>{tip.text}</span>
      {tip.keys.length > 0 && (
        <span className="tooltip-keys">
          {tip.keys.map((k) => (
            <kbd key={k}>{k}</kbd>
          ))}
        </span>
      )}
    </div>
  );
}
