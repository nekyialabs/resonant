import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { canHighlight, clearHighlights, findEntries, findMatches, fold, rangesIn, setHighlights, type FindMatch } from "../find";
import type { Item, ToolCalls } from "../transcript";
import { isMac } from "../shortcuts";
import "../find.css";

// Find in this conversation: Ctrl+F (⌘F on a Mac) opens a small bar over the conversation.
// It searches the loaded conversation itself, folded work and folded rows included (find.ts),
// steps through the matches with Enter and Shift+Enter, and unfolds the turn and the row the
// current match sits in. On a phone it opens from the session details sheet.
// Pressing Ctrl+F again while the bar has focus leaves it to the browser's own find.

/** Which folded turn and row hold the current match: they open when it changes. */
export interface FindReveal {
  group: string | null;
  item: string | null;
  at: number;
}

const RevealContext = createContext<FindReveal>({ group: null, item: null, at: 0 });
export const FindRevealProvider = RevealContext.Provider;

/** A foldable part of the conversation opens when find's current match is inside it. */
export function useFindReveal(key: string | undefined, kind: "group" | "item", open: () => void) {
  const r = useContext(RevealContext);
  const want = Boolean(key) && (kind === "group" ? r.group : r.item) === key;
  useEffect(() => {
    if (want) open();
    // open is a setter; the reveal's time is what asks again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [want, r.at]);
}

interface Options {
  items: Item[];
  /** Bumped when the transcript changes (its items change in place). */
  version: number;
  busy: boolean;
  hideThinking: boolean;
  toolCalls: ToolCalls;
  cwd: string | null;
  scroller: RefObject<HTMLDivElement | null>;
  /** The conversation's "keep me at the bottom": let go when a match is shown. */
  stick: RefObject<boolean>;
  /** Messages older than what's loaded, which find can't see until they are. */
  olderCount: number;
  onLoadEarlier: () => void;
  /** Turns off Ctrl+F (another session's view is in front, say). */
  enabled?: boolean;
}

export function useFind(o: Options) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  // The query searched: a moment behind the typing, so a long conversation isn't read per key.
  const [q, setQ] = useState("");
  const [cur, setCur] = useState(0);
  const [reveal, setReveal] = useState<FindReveal>({ group: null, item: null, at: 0 });
  const input = useRef<HTMLInputElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  // The next paint scrolls the current match into view (a new query, next or previous); a
  // conversation that only grew keeps its place.
  const scrollNext = useRef(false);
  const startNear = useRef(false);

  useEffect(() => {
    const t = window.setTimeout(() => setQ(query), query ? 120 : 0);
    return () => clearTimeout(t);
  }, [query]);

  const matches = useMemo<FindMatch[]>(
    () => (open && q.trim() ? findMatches(findEntries(o.items, { busy: o.busy, hideThinking: o.hideThinking, toolCalls: o.toolCalls, cwd: o.cwd }), q) : []),
    // o.items changes in place: version says when.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [open, q, o.version, o.busy, o.hideThinking, o.toolCalls, o.cwd],
  );
  const total = matches.length;
  const at = total ? Math.min(cur, total - 1) : -1;

  const show = useCallback(
    (i: number) => {
      const m = matches[i];
      if (!m) return;
      setCur(i);
      scrollNext.current = true;
      setReveal({ group: m.entry.group, item: m.inBody ? m.entry.key : null, at: Date.now() });
    },
    [matches],
  );

  // A new query: start at the first match from where you're reading, as a browser does.
  useEffect(() => {
    startNear.current = true;
  }, [q]);
  useLayoutEffect(() => {
    if (!startNear.current || !matches.length) return;
    startNear.current = false;
    show(nearest(matches, o.scroller.current));
  }, [matches, show, o.scroller]);

  const step = useCallback((by: 1 | -1) => total && show((at + by + total) % total), [total, at, show]);

  // Mark every match on the page, and the current one more strongly. Unfolding takes a render,
  // so look again for a few frames before giving up on the element.
  useEffect(() => {
    if (!open) return;
    const fq = fold(q.trim());
    const current = at >= 0 ? matches[at] : null;
    let frame = 0;
    let tries = 0;
    const paint = () => {
      const root = o.scroller.current;
      if (!root) return;
      const els = new Map<string, Element | null>();
      const el = (key: string) => {
        if (!els.has(key)) els.set(key, root.querySelector(`[data-find-key="${CSS.escape(key)}"]`));
        return els.get(key)!;
      };
      // Its row may still be opening: wait until its words are on the page.
      const here = current ? el(current.entry.key) : null;
      if (current && (!here || !rangesIn(here, fq).length) && ++tries < 12) {
        els.clear();
        frame = requestAnimationFrame(paint);
        return;
      }
      const all: Range[] = [];
      let mine: Range | null = null;
      for (const key of new Set(matches.map((m) => m.entry.key))) {
        const e = el(key);
        if (!e) continue;
        const rs = rangesIn(e, fq);
        all.push(...rs);
        if (current?.entry.key === key && rs.length) mine = rs[Math.min(current.nth, rs.length - 1)];
      }
      setHighlights(all, mine);
      if (scrollNext.current && current) {
        scrollNext.current = false;
        const target = el(current.entry.key) ?? (current.entry.group ? root.querySelector(`[data-find-group="${CSS.escape(current.entry.group)}"]`) : null);
        if (target) bringIntoView(root, mine ?? target, o.stick);
        if (target && (!mine || !canHighlight())) flash(target);
      }
    };
    frame = requestAnimationFrame(paint);
    return () => cancelAnimationFrame(frame);
    // Painted again when the conversation changes too, so new matches are marked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, q, at, matches, reveal.at, o.version]);

  // Each ask to open focuses the box, with what was searched last selected so typing replaces it.
  // Done once the bar is drawn, in the same commit: a later frame could come before a render that
  // was put off (from the palette, on a slow machine), and find no box to focus.
  const [focusAsk, setFocusAsk] = useState(0);
  useLayoutEffect(() => {
    if (!focusAsk) return;
    input.current?.focus();
    input.current?.select();
  }, [focusAsk]);

  const openBar = useCallback(() => {
    if (!open) returnTo.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setOpen(true);
    setFocusAsk((n) => n + 1);
  }, [open]);

  const close = useCallback(() => {
    setOpen(false);
    clearHighlights();
    const back = returnTo.current;
    returnTo.current = null;
    if (back?.isConnected) back.focus({ preventScroll: true });
  }, []);
  useEffect(() => () => clearHighlights(), []);

  // Ctrl+F / ⌘F, and F3 or Ctrl+G for the next match, as in a browser.
  const enabled = o.enabled ?? true;
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      const target = e.target instanceof Element ? e.target : null;
      // A shell keeps its own keys, and a dialog in front keeps the page's.
      if (target?.closest(".xterm, [aria-modal='true']")) return;
      if (mod && !e.altKey && !e.shiftKey && e.code === "KeyF") {
        // Already in the bar: the browser's own find, for the rest of the page.
        if (open && document.activeElement === input.current) return;
        e.preventDefault();
        openBar();
        return;
      }
      if (!open || !q.trim()) return;
      if (e.code === "F3" || (mod && !e.altKey && e.code === "KeyG")) {
        e.preventDefault();
        step(e.shiftKey ? -1 : 1);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [enabled, open, q, openBar, step]);

  const bar = open ? (
    <FindBar
      inputRef={input}
      query={query}
      onQuery={setQuery}
      searching={query !== q}
      at={at}
      total={total}
      onStep={step}
      onClose={close}
      olderCount={o.olderCount}
      onLoadEarlier={o.onLoadEarlier}
    />
  ) : null;
  return { open, openBar, close, bar, reveal: open ? reveal : NO_REVEAL };
}

const NO_REVEAL: FindReveal = { group: null, item: null, at: 0 };

/** Where to start: the first match at or below the top of the view, else the last one above it. */
function nearest(matches: FindMatch[], root: HTMLElement | null): number {
  if (!root) return 0;
  const top = root.getBoundingClientRect().top;
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i].entry;
    const el =
      root.querySelector(`[data-find-key="${CSS.escape(m.key)}"]`) ?? (m.group ? root.querySelector(`[data-find-group="${CSS.escape(m.group)}"]`) : null);
    if (el && el.getBoundingClientRect().bottom > top + 8) return i;
  }
  return matches.length - 1;
}

/** Scrolls the conversation so the match sits a third of the way down, if it isn't in view. */
function bringIntoView(root: HTMLElement, target: Range | Element, stick: RefObject<boolean>) {
  const view = root.getBoundingClientRect();
  const r = target.getBoundingClientRect();
  // The bar covers the top of the view.
  if (r.top >= view.top + 72 && r.bottom <= view.bottom - 16) return;
  stick.current = false;
  root.scrollTop += r.top - view.top - Math.max(80, view.height / 3);
}

function flash(el: Element) {
  el.classList.remove("found");
  void (el as HTMLElement).offsetWidth;
  el.classList.add("found");
  window.setTimeout(() => el.classList.remove("found"), 2400);
}

function FindBar({
  inputRef,
  query,
  onQuery,
  searching,
  at,
  total,
  onStep,
  onClose,
  olderCount,
  onLoadEarlier,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  onQuery: (q: string) => void;
  searching: boolean;
  at: number;
  total: number;
  onStep: (by: 1 | -1) => void;
  onClose: () => void;
  olderCount: number;
  onLoadEarlier: () => void;
}) {
  const has = query.trim().length > 0;
  const count = !has ? "" : searching && !total ? "" : total ? `${at + 1} of ${total}` : "No matches";
  return (
    <div className="find-bar" role="search" aria-label="Find in this conversation">
      <div className="find-row">
        <Search className="find-ic" size={15} strokeWidth={1.75} aria-hidden="true" />
        <input
          ref={inputRef}
          className="find-input"
          type="search"
          enterKeyHint="search"
          autoComplete="off"
          spellCheck={false}
          aria-label="Find in this conversation"
          placeholder="Find in this conversation"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              onStep(e.shiftKey ? -1 : 1);
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              onClose();
            }
          }}
        />
        <span className={`find-count ${has && !total && !searching ? "none" : ""}`} role="status" aria-live="polite">
          {count}
        </span>
        <button
          type="button"
          className="btn icon xs muted"
          aria-label="Previous match"
          title="Previous match (Shift+Enter)"
          disabled={!total}
          onClick={() => onStep(-1)}
        >
          <ChevronUp size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <button type="button" className="btn icon xs muted" aria-label="Next match" title="Next match (Enter)" disabled={!total} onClick={() => onStep(1)}>
          <ChevronDown size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <button type="button" className="btn icon xs muted" aria-label="Close find" title="Close (Esc)" onClick={onClose}>
          <X size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
      {has && olderCount > 0 && (
        <p className="find-more">
          {olderCount} earlier {olderCount === 1 ? "message isn't" : "messages aren't"} loaded yet.{" "}
          <button type="button" className="inline-btn" onClick={onLoadEarlier}>
            Search those too
          </button>
        </p>
      )}
    </div>
  );
}
