import { useEffect, useRef } from "react";
import type { DeviceKind } from "../../server/protocol";

// Phones (mobile pass). The page itself never scrolls: only the sidebar list, the
// conversation and the panels do, each stopping at its own ends. That is what keeps the
// sidebar and the chat from fighting over a drag.

export const PHONE = "(max-width: 760px)";
export const isPhone = () => window.matchMedia(PHONE).matches;
export const isTouch = () => window.matchMedia("(pointer: coarse)").matches;
/** What this page is held in, for the agent's HUD. A narrow window on a computer is still a computer. */
export const deviceKind = (): DeviceKind => (!isTouch() ? "computer" : Math.min(window.screen.width, window.screen.height) < 600 ? "phone" : "tablet");

/**
 * The app's height on a phone, kept right by hand where iOS gets it wrong.
 *
 * - The on-screen keyboard. iOS doesn't shrink the page when it opens: it slides the whole
 *   page up instead, hiding the session's heading and leaving the composer floating. While
 *   the keyboard is up, the app is sized to the part of the screen you can still see and the
 *   page is pinned back to the top, so the composer sits right on the keyboard.
 * - The installed app on an iPhone. After the keyboard has been up once (signing in is
 *   enough), iOS can keep reporting the screen as a status bar's height shorter than it is,
 *   leaving an empty band under the composer. When the keyboard goes, Resonant makes iOS lay the
 *   page out again (hide and show it in one frame), which brings the full height back.
 *   It never sizes the page taller than iOS says it is: that made iOS and Resonant take turns
 *   resizing it, and the page jittered up and down.
 *
 * Android Chrome already resizes (index.html asks it to), so this stays out of the way there.
 */
export function watchKeyboard(): () => void {
  const vv = window.visualViewport;
  if (!vv) return () => {};
  const root = document.documentElement;
  const nav = navigator as Navigator & { standalone?: boolean };
  const iosApp =
    (nav.standalone === true || window.matchMedia("(display-mode: standalone)").matches) &&
    (/iP(hone|od|ad)/.test(nav.userAgent) || (nav.platform === "MacIntel" && nav.maxTouchPoints > 1));
  // The tallest the window has been at each width (a width per orientation).
  const tallest = new Map<number, number>();
  const seen = () => {
    const w = window.innerWidth;
    const h = Math.max(tallest.get(w) ?? 0, window.innerHeight);
    tallest.set(w, h);
    return h;
  };
  let frame = 0;
  let shown: string | null = null;
  const apply = () => {
    frame = 0;
    const keyboard = seen() - vv.height > 120;
    const want = keyboard ? `${Math.round(vv.height)}px` : null;
    // Only write when something changed, so a resize this causes can't start a loop.
    if (want !== shown) {
      shown = want;
      root.classList.toggle("kb-open", keyboard);
      root.classList.toggle("app-h", keyboard);
      if (want) root.style.setProperty("--app-h", want);
      else root.style.removeProperty("--app-h");
    }
    if (window.scrollY || document.documentElement.scrollTop) window.scrollTo(0, 0);
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(apply);
  };
  // After the keyboard goes: if iOS still says the screen is shorter than it was, have it
  // lay the page out again.
  let healTimer = 0;
  const heal = () => {
    window.clearTimeout(healTimer);
    healTimer = window.setTimeout(() => {
      schedule();
      const el = document.activeElement as HTMLElement | null;
      if (!iosApp || (el && el.matches("input, textarea, select, [contenteditable]"))) return;
      const before = tallest.get(window.innerWidth) ?? 0;
      if (!before || before - window.innerHeight < 20 || before - window.innerHeight > 120) return;
      const app = document.getElementById("root");
      if (!app) return;
      app.style.display = "none";
      void app.offsetHeight;
      app.style.display = "";
      schedule();
    }, 160);
  };
  vv.addEventListener("resize", schedule);
  vv.addEventListener("scroll", schedule);
  window.addEventListener("scroll", schedule, { passive: true });
  window.addEventListener("resize", schedule);
  document.addEventListener("focusout", heal);
  apply();
  return () => {
    vv.removeEventListener("resize", schedule);
    vv.removeEventListener("scroll", schedule);
    window.removeEventListener("scroll", schedule);
    window.removeEventListener("resize", schedule);
    document.removeEventListener("focusout", heal);
    window.clearTimeout(healTimer);
    if (frame) cancelAnimationFrame(frame);
  };
}

/**
 * The phone drawer follows your finger: drag it shut from anywhere on it, or pull it open
 * from the left edge of the screen. Only a mostly sideways drag counts, so scrolling the
 * session list or the chat never moves the drawer. A short flick is enough.
 */
export function useDrawerSwipe({
  sidebar,
  scrim,
  open,
  onChange,
  blocked,
}: {
  sidebar: React.RefObject<HTMLElement | null>;
  scrim: React.RefObject<HTMLElement | null>;
  open: boolean;
  onChange: (open: boolean) => void;
  /** No edge swipe while a dialog or the side panel is over the page. */
  blocked: boolean;
}) {
  const state = useRef({ open, blocked, onChange });
  state.current = { open, blocked, onChange };

  useEffect(() => {
    const EDGE = 24;
    let drag: {
      x: number;
      y: number;
      t: number;
      from: "open" | "closed";
      width: number;
      engaged: boolean;
      dx: number;
      lastX: number;
      lastT: number;
      v: number;
    } | null = null;

    const set = (offset: number | null, width: number) => {
      const sb = sidebar.current;
      const sc = scrim.current;
      if (!sb) return;
      if (offset === null) {
        sb.style.transform = "";
        sb.style.transition = "";
        if (sc) {
          sc.style.opacity = "";
          sc.style.transition = "";
          sc.style.pointerEvents = "";
        }
        return;
      }
      // offset: 0 = fully open, -width = fully shut.
      sb.style.transition = "none";
      sb.style.transform = `translateX(${offset}px)`;
      if (sc) {
        sc.style.transition = "none";
        sc.style.opacity = String(Math.max(0, Math.min(1, 1 + offset / width)));
        sc.style.pointerEvents = "none";
      }
    };

    const start = (e: TouchEvent) => {
      if (!isPhone() || e.touches.length !== 1) return;
      const { open, blocked } = state.current;
      const t = e.touches[0];
      const sb = sidebar.current;
      if (!sb) return;
      if (open) {
        // Drag it shut: on the drawer itself, or on the dim beside it.
        if (!sb.contains(e.target as Node) && e.target !== scrim.current) return;
      } else {
        const left = parseFloat(getComputedStyle(document.body).paddingLeft) || 0;
        if (blocked || t.clientX > EDGE + left) return;
      }
      drag = {
        x: t.clientX,
        y: t.clientY,
        t: e.timeStamp,
        from: open ? "open" : "closed",
        width: sb.getBoundingClientRect().width,
        engaged: false,
        dx: 0,
        lastX: t.clientX,
        lastT: e.timeStamp,
        v: 0,
      };
      // Only listen to the move while a drag might be happening, so ordinary scrolling
      // never waits on this code.
      document.addEventListener("touchmove", move, { passive: false });
    };

    const move = (e: TouchEvent) => {
      if (!drag) return;
      const t = e.touches[0];
      const dx = t.clientX - drag.x;
      const dy = t.clientY - drag.y;
      if (!drag.engaged) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
        // Up and down belong to whatever scrolls; only a sideways drag moves the drawer.
        if (Math.abs(dy) > Math.abs(dx) * 0.8) {
          drag = null;
          return;
        }
        drag.engaged = true;
      }
      if (e.cancelable) e.preventDefault();
      const dt = Math.max(1, e.timeStamp - drag.lastT);
      drag.v = 0.7 * ((t.clientX - drag.lastX) / dt) + 0.3 * drag.v;
      drag.lastX = t.clientX;
      drag.lastT = e.timeStamp;
      drag.dx = dx;
      const base = drag.from === "open" ? 0 : -drag.width;
      set(Math.max(-drag.width, Math.min(0, base + dx)), drag.width);
    };

    const end = () => {
      document.removeEventListener("touchmove", move);
      const d = drag;
      drag = null;
      if (!d || !d.engaged) return;
      const base = d.from === "open" ? 0 : -d.width;
      const at = Math.max(-d.width, Math.min(0, base + d.dx));
      // A flick decides on its own; otherwise whichever side of halfway it was let go.
      const flick = Math.abs(d.v) > 0.35 ? d.v > 0 : null;
      const shouldOpen = flick ?? at > -d.width / 2;
      set(null, d.width);
      if (shouldOpen !== state.current.open) state.current.onChange(shouldOpen);
    };

    document.addEventListener("touchstart", start, { passive: true });
    document.addEventListener("touchend", end, { passive: true });
    document.addEventListener("touchcancel", end, { passive: true });
    return () => {
      document.removeEventListener("touchstart", start);
      document.removeEventListener("touchmove", move);
      document.removeEventListener("touchend", end);
      document.removeEventListener("touchcancel", end);
    };
  }, [sidebar, scrim]);
}

/** Keep focus and taps out of the page behind the phone drawer while it's open. */
export function useInertBehind(on: boolean, deps: unknown[]) {
  useEffect(() => {
    if (!on || !isPhone()) return;
    const els = [...document.querySelectorAll<HTMLElement>(".shell > .convo, .shell > section, .shell > .panel-col")];
    els.forEach((el) => (el.inert = true));
    return () => els.forEach((el) => (el.inert = false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, ...deps]);
}

/**
 * Press and hold a row for its actions, like a long press on iOS and Android. Moving
 * more than a few pixels (a scroll) cancels it, and the tap that ends a hold doesn't
 * also open the row.
 */
export function useLongPress(onHold: () => void, ms = 450) {
  const r = useRef({ timer: 0, at: null as { x: number; y: number } | null, held: false, onHold });
  r.current.onHold = onHold;
  const cancel = () => {
    window.clearTimeout(r.current.timer);
    r.current.at = null;
  };
  useEffect(() => cancel, []);
  return {
    onTouchStart: (e: React.TouchEvent) => {
      const c = r.current;
      c.held = false;
      if (e.touches.length !== 1) return;
      c.at = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      window.clearTimeout(c.timer);
      c.timer = window.setTimeout(() => {
        c.held = true;
        c.at = null;
        navigator.vibrate?.(8);
        c.onHold();
      }, ms);
    },
    onTouchMove: (e: React.TouchEvent) => {
      const c = r.current;
      if (!c.at) return;
      const t = e.touches[0];
      if (Math.abs(t.clientX - c.at.x) > 8 || Math.abs(t.clientY - c.at.y) > 8) cancel();
    },
    onTouchEnd: cancel,
    onTouchCancel: cancel,
    // A long press also opens the browser's own menu for links and text; the hold has it.
    onContextMenu: (e: React.MouseEvent) => {
      if (isTouch()) e.preventDefault();
    },
    onClickCapture: (e: React.MouseEvent) => {
      if (r.current.held) {
        r.current.held = false;
        e.preventDefault();
        e.stopPropagation();
      }
    },
  };
}
