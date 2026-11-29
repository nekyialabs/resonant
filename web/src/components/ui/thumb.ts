import { useCallback } from "react";

// A highlight that slides to the chosen option (polish #11), for segmented controls and
// the side panel's tabs. Put the returned ref on the group. It finds the active item by
// [aria-checked], [aria-pressed], [aria-selected] or .on, and follows it as that changes.
// The thumb is the group's ::before, styled in ui.css under [data-thumb]. It's a callback
// ref, so it works on groups that mount later, such as inside a menu.

const ACTIVE = '[aria-checked="true"], [aria-pressed="true"], [aria-selected="true"], .on';

export function attachThumb(el: HTMLElement): () => void {
  const place = () => {
    const on = el.querySelector<HTMLElement>(ACTIVE);
    if (!on || !on.offsetWidth) {
      el.style.setProperty("--tw", "0px");
      return;
    }
    const c = el.getBoundingClientRect();
    const r = on.getBoundingClientRect();
    el.style.setProperty("--tx", `${r.left - c.left + el.scrollLeft - el.clientLeft}px`);
    el.style.setProperty("--ty", `${r.top - c.top + el.scrollTop - el.clientTop}px`);
    el.style.setProperty("--tw", `${r.width}px`);
    el.style.setProperty("--th", `${r.height}px`);
  };
  el.dataset.thumb = "on";
  place();
  // Only animate after the first placement, so it doesn't slide in from the left.
  const frame = requestAnimationFrame(() => {
    place();
    el.dataset.thumb = "ready";
  });
  const mo = new MutationObserver(place);
  mo.observe(el, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-checked", "aria-pressed", "aria-selected", "class"] });
  const ro = new ResizeObserver(place);
  ro.observe(el);
  for (const child of Array.from(el.children)) ro.observe(child);
  document.fonts?.ready.then(place);
  return () => {
    cancelAnimationFrame(frame);
    mo.disconnect();
    ro.disconnect();
  };
}

export function useThumb<T extends HTMLElement>() {
  return useCallback((el: T | null) => (el ? attachThumb(el) : undefined), []);
}

/** The same, as a plain ref: `<div className="seg" ref={thumbRef}>`. */
export const thumbRef = (el: HTMLElement | null) => (el ? attachThumb(el) : undefined);
