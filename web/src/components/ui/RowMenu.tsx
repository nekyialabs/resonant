import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { SheetAction } from "./ActionSheet";

/**
 * A small menu at the pointer or under a row: what a sidebar row can do, for a mouse
 * (right-click) or a keyboard (Shift+F10 or the Menu key). Phones get the ActionSheet instead.
 * Arrow keys, Home and End move; Enter runs; Escape or Tab closes and focus goes back.
 * Drawn in the landmark it opens from (the sidebar, the conversation) rather than inside the row,
 * so a scrolling list it opens from can't clip it, and screen readers still find it in its place.
 */
export function RowMenu({ title, actions, at, onClose }: { title: string; actions: SheetAction[]; at: { x: number; y: number }; onClose: () => void }) {
  const menu = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  const [home, setHome] = useState<Element | null>(null);
  const [pos, setPos] = useState(at);
  useLayoutEffect(() => {
    setHome(anchor.current?.closest("main, nav, aside, header, footer, [role=region], [role=dialog], [role=complementary]") ?? document.body);
  }, []);
  // Keep it on screen: flip above or to the left when there's no room.
  useLayoutEffect(() => {
    const el = menu.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const x = at.x + r.width > window.innerWidth - 8 ? Math.max(8, at.x - r.width) : at.x;
    const y = at.y + r.height > window.innerHeight - 8 ? Math.max(8, at.y - r.height) : at.y;
    setPos({ x, y });
  }, [at, home]);
  useEffect(() => {
    if (!home) return;
    const before = document.activeElement as HTMLElement | null;
    menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    const outside = (e: PointerEvent) => {
      if (!menu.current?.contains(e.target as Node)) onClose();
    };
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", onClose);
    window.addEventListener("blur", onClose);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("blur", onClose);
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, [onClose, home]);
  const move = (e: React.KeyboardEvent) => {
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    let next = -1;
    if (e.key === "ArrowDown") next = (at + 1) % items.length;
    else if (e.key === "ArrowUp") next = (at - 1 + items.length) % items.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = items.length - 1;
    else if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (next < 0) return;
    e.preventDefault();
    items[next]?.focus();
  };
  if (!home) return <span ref={anchor} hidden />;
  return createPortal(
    <div ref={menu} className="select-list row-menu" role="menu" aria-label={title} style={{ left: pos.x, top: pos.y }} onKeyDown={move}>
      {actions.map(({ label, Icon, run, danger }) => (
        <button
          key={label}
          type="button"
          role="menuitem"
          tabIndex={-1}
          className={`select-opt ${danger ? "danger" : ""}`}
          onClick={() => {
            onClose();
            run();
          }}
        >
          <Icon size={14} strokeWidth={1.75} aria-hidden="true" />
          <span className="select-opt-label">{label}</span>
        </button>
      ))}
    </div>,
    home,
  );
}
