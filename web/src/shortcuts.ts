import { useLayoutEffect, useRef } from "react";

// Keyboard shortcuts. Ctrl on Windows and Linux, ⌘ on a Mac. Keys are matched by their
// position (event.code), so Alt and Option combinations still work.
//
// Browsers keep a few keys for themselves (Ctrl+N, Ctrl+T, Ctrl+W), so "new session" is
// Ctrl+Shift+O, as in other chat apps, rather than the Ctrl+N in the design reference.

export const isMac = /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);

export interface Combo {
  mod?: boolean;
  shift?: boolean;
  alt?: boolean;
  /** KeyboardEvent.code, like "KeyK" or "BracketLeft". */
  code: string;
}

export type ShortcutId = "palette" | "newSession" | "toggleSidebar" | "togglePanel" | "back" | "forward" | "cycleTheme" | "help" | "nextRegion" | "prevRegion" | "settings" | "rename" | "terminal";

export const SHORTCUTS: Record<ShortcutId, { combo: Combo; label: string }> = {
  palette: { combo: { mod: true, code: "KeyK" }, label: "Command palette" },
  newSession: { combo: { mod: true, shift: true, code: "KeyO" }, label: "New session" },
  toggleSidebar: { combo: { mod: true, code: "KeyB" }, label: "Show or hide the sidebar" },
  togglePanel: { combo: { mod: true, alt: true, code: "KeyB" }, label: "Show or hide the side panel" },
  back: { combo: { mod: true, code: "BracketLeft" }, label: "Back to the previous session" },
  forward: { combo: { mod: true, code: "BracketRight" }, label: "Forward again" },
  cycleTheme: { combo: { mod: true, shift: true, code: "KeyL" }, label: "Next theme: System, Light, Dark" },
  help: { combo: { mod: true, code: "Slash" }, label: "Keyboard shortcuts" },
  nextRegion: { combo: { code: "F6" }, label: "Move between sidebar, conversation and panel" },
  prevRegion: { combo: { shift: true, code: "F6" }, label: "The same, the other way" },
  settings: { combo: { mod: true, code: "Comma" }, label: "Settings" },
  rename: { combo: { code: "F2" }, label: "Rename this session" },
  // As in VS Code. T3 Code uses Ctrl+J, which is a newline in a shell.
  terminal: { combo: { mod: true, code: "Backquote" }, label: "Show or hide the terminal" },
};

/** Keys a shell needs (Ctrl+B, Ctrl+K, F2…) reach it while it has focus; only these leave it. */
const FROM_TERMINAL = new Set<ShortcutId>(["terminal", "nextRegion", "prevRegion"]);

/** Other keys worth knowing, shown in the shortcuts list but handled where they live. */
export const OTHER_KEYS: { keys: string[]; label: string }[] = [
  { keys: ["Enter"], label: "Send" },
  { keys: ["Shift", "Enter"], label: "New line" },
  { keys: ["/"], label: "Commands, at the start of a message" },
  { keys: [isMac ? "⌘" : "Ctrl", "F"], label: "Find in this conversation (again for the browser's own find)" },
  { keys: ["Enter"], label: "Next match, in the find bar (Shift+Enter: the one before)" },
  { keys: ["Esc"], label: "Close a menu or dialog" },
  { keys: ["↑", "↓"], label: "Move through the sessions in the sidebar" },
  { keys: ["Shift", "F10"], label: "Actions for a session in the sidebar (or right-click it)" },
];

const CODE_LABEL: Record<string, string> = { Backquote: "`", BracketLeft: "[", BracketRight: "]", Slash: "/", Comma: ",", F6: "F6", F2: "F2" };

/** The keys of a combo as they're printed on the keyboard: ["Ctrl", "Shift", "O"] or ["⌘", "⇧", "O"]. */
export function comboKeys(c: Combo): string[] {
  const keys: string[] = [];
  if (c.mod) keys.push(isMac ? "⌘" : "Ctrl");
  if (c.alt) keys.push(isMac ? "⌥" : "Alt");
  if (c.shift) keys.push(isMac ? "⇧" : "Shift");
  keys.push(CODE_LABEL[c.code] ?? c.code.replace(/^Key|^Digit/, ""));
  return keys;
}

export function matches(e: KeyboardEvent, c: Combo): boolean {
  const mod = isMac ? e.metaKey : e.ctrlKey;
  const otherMod = isMac ? e.ctrlKey : e.metaKey;
  return e.code === c.code && Boolean(c.mod) === mod && !otherMod && Boolean(c.shift) === e.shiftKey && Boolean(c.alt) === e.altKey;
}

/**
 * Listens for the shortcuts above anywhere on the page, including inside the message box,
 * since none of them type a character. Handlers are read fresh on every key press.
 */
export function useShortcuts(handlers: Partial<Record<ShortcutId, () => void>>, enabled = true) {
  const ref = useRef(handlers);
  ref.current = handlers;
  // A layout effect, so the keys work from the first frame the page shows: a passive effect can
  // run after a key press that comes right away (Chrome handles input before React's queued work).
  useLayoutEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.repeat) return;
      const inTerminal = e.target instanceof Element && Boolean(e.target.closest(".xterm"));
      for (const id of Object.keys(SHORTCUTS) as ShortcutId[]) {
        if (inTerminal && !FROM_TERMINAL.has(id)) continue;
        const fn = ref.current[id];
        if (fn && matches(e, SHORTCUTS[id].combo)) {
          e.preventDefault();
          e.stopPropagation();
          fn();
          return;
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [enabled]);
}

// Where focus was last in each big area, so F6 brings you back to the same place.
const REGIONS = [".sidebar", "main", ".panel", ".mod-dock.alone"];
const lastIn = new WeakMap<HTMLElement, HTMLElement>();
document.addEventListener("focusin", (e) => {
  const el = e.target as HTMLElement;
  const region = el.closest?.<HTMLElement>(REGIONS.join(", "));
  if (region) lastIn.set(region, el);
});

const visible = (el: HTMLElement) => el.offsetParent !== null || getComputedStyle(el).position === "fixed";

/** F6: move focus to the next big area of the page (sidebar, the page itself, side panel), the way desktop apps do. */
export function focusNextRegion(backwards = false) {
  const regions = REGIONS.map((s) => document.querySelector<HTMLElement>(s)).filter(
    (el): el is HTMLElement => Boolean(el && visible(el) && !el.closest("[inert]")),
  );
  if (!regions.length) return;
  const at = regions.findIndex((r) => r.contains(document.activeElement));
  const next = regions[(at + (backwards ? regions.length - 1 : 1) + regions.length) % regions.length];
  // Back where you were in that area; otherwise the message box, or its first control.
  const was = lastIn.get(next);
  const target =
    (was && was.isConnected && next.contains(was) && visible(was) ? was : null) ??
    next.querySelector<HTMLElement>(".composer textarea") ??
    next.querySelector<HTMLElement>('[aria-current="page"], button:not([disabled]), input, textarea, select, a[href], [tabindex]:not([tabindex="-1"])');
  if (target) target.focus();
  else {
    // Nothing to focus (an empty page): the area itself, without a ring around all of it.
    if (!next.hasAttribute("tabindex")) next.setAttribute("tabindex", "-1");
    next.focus();
  }
}
