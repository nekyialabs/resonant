import { useEffect, useRef } from "react";

// Phones (mobile pass). The page itself never scrolls: only the sidebar list, the
// conversation and the panels do, each stopping at its own ends. That is what keeps the
// sidebar and the chat from fighting over a drag.

export const PHONE = "(max-width: 760px)";
export const isPhone = () => window.matchMedia(PHONE).matches;
export const isTouch = () => window.matchMedia("(pointer: coarse)").matches;

/**
 * The app's height on a phone, kept right by hand where iOS gets it wrong.
 *
 * - The on-screen keyboard. iOS doesn't shrink the page when it opens: it slides the whole
 *   page up instead, hiding the session's heading and leaving the composer floating. While
 *   the keyboard is up, the app is sized to the part of the screen you can still see and the
 *   page is pinned back to the top, so the composer sits right on the keyboard.
 * - The installed app on an iPhone. After the keyboard has been up once (signing in is
 *   enough), iOS keeps reporting the screen as a status bar's height shorter than it is,
 *   so the composer floated well above the bottom with an empty band under it. Clod
 *   remembers the tallest the screen has been and holds the app to that.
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
  let frame = 0;
  const fullHeight = () => {
    // Anywhere but the installed iPhone app, the window's own height is right.
    if (!iosApp) return window.innerHeight;
    const w = window.innerWidth;
    const seen = Math.max(tallest.get(w) ?? 0, window.innerHeight);
    tallest.set(w, seen);
    // An installed iPhone app fills the screen. iOS's screen size doesn't turn with the
    // phone, so pick the side that matches. Ignore it when it's far off (an iPad window).
    const s =
      w < window.innerHeight || w <= Math.min(screen.width, screen.height) ? Math.max(screen.width, screen.height) : Math.min(screen.width, screen.height);
    return s > seen && s - seen < 140 ? s : seen;
  };
  const apply = () => {
    frame = 0;
    const full = fullHeight();
    const keyboard = full - vv.height > 120;
    const short = !keyboard && full - window.innerHeight > 2;
    root.classList.toggle("kb-open", keyboard);
    root.classList.toggle("app-h", keyboard || short);
    if (keyboard) root.style.setProperty("--app-h", `${Math.round(vv.height)}px`);
    else if (short) root.style.setProperty("--app-h", `${full}px`);
    else root.style.removeProperty("--app-h");
    if (window.scrollY || document.documentElement.scrollTop) window.scrollTo(0, 0);
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(apply);
  };
  vv.addEventListener("resize", schedule);
  vv.addEventListener("scroll", schedule);
  window.addEventListener("scroll", schedule, { passive: true });
  window.addEventListener("resize", schedule);
  // iOS settles the size a moment after the keyboard goes; look again then.
  const late = () => window.setTimeout(schedule, 350);
  document.addEventListener("focusout", late);
  apply();
  return () => {
    vv.removeEventListener("resize", schedule);
    vv.removeEventListener("scroll", schedule);
    window.removeEventListener("scroll", schedule);
    window.removeEventListener("resize", schedule);
    document.removeEventListener("focusout", late);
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
