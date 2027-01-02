import { useEffect, useId, useReducer, useRef, useState } from "react";
import { LoaderCircle, Search, X } from "lucide-react";
import { lessMotion, searchGifs, trendingGifs, type FoundGif, type Gif } from "../gifs";
import { isTouch } from "../mobile";
import "../gifs.css";

// The GIF button's picker, above the message box: what's popular now, or a search. A tap puts the
// GIF in the box like a picture, so words can go with it.

/** Long enough that a word being typed is one search: a free KLIPY key has 100 an hour. */
const TYPING_MS = 600;

type State = { kind: "loading"; q: string; page: number; gifs: FoundGif[] } | { kind: "shown"; q: string; page: number; gifs: FoundGif[]; more: boolean } | { kind: "failed"; q: string; page: number; gifs: FoundGif[]; why: string };
type Event = { kind: "look"; q: string } | { kind: "more" } | { kind: "again" } | { kind: "found"; gifs: FoundGif[]; more: boolean } | { kind: "error"; why: string };

export function step(s: State, e: Event): State {
  switch (e.kind) {
    case "look":
      return e.q === s.q && s.kind !== "failed" ? s : { kind: "loading", q: e.q, page: 1, gifs: [] };
    case "more":
      return s.kind === "shown" && s.more ? { kind: "loading", q: s.q, page: s.page + 1, gifs: s.gifs } : s;
    case "again":
      return s.kind === "failed" ? { kind: "loading", q: s.q, page: s.page, gifs: s.gifs } : s;
    case "found": {
      if (s.kind !== "loading") return s;
      const had = new Set(s.gifs.map((g) => g.id));
      return { kind: "shown", q: s.q, page: s.page, gifs: [...s.gifs, ...e.gifs.filter((g) => !had.has(g.id))], more: e.more };
    }
    case "error":
      return s.kind === "loading" ? { kind: "failed", q: s.q, page: s.page, gifs: s.gifs, why: e.why } : s;
  }
}

export function GifPicker({ gifKey, onPick, onClose }: { gifKey: string; onPick: (gif: Gif) => void; onClose: () => void }) {
  const [s, send] = useReducer(step, { kind: "loading", q: "", page: 1, gifs: [] });
  const [typed, setTyped] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const still = lessMotion();

  useEffect(() => {
    // On a phone the keyboard would cover what's popular: it comes with a tap on the field.
    if (!isTouch()) input.current?.focus();
  }, []);
  useEffect(() => {
    const away = (e: PointerEvent) => {
      const t = e.target as Element;
      if (!box.current?.contains(t) && !t.closest?.(".gif-btn")) onClose();
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc, true);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc, true);
    };
  }, [onClose]);

  const words = typed.trim();
  useEffect(() => {
    const t = window.setTimeout(() => send({ kind: "look", q: words }), words ? TYPING_MS : 0);
    return () => window.clearTimeout(t);
  }, [words]);

  const loading = s.kind === "loading";
  useEffect(() => {
    if (!loading) return;
    const stop = new AbortController();
    const opts = { page: s.page, signal: stop.signal };
    (s.q ? searchGifs(gifKey, s.q, opts) : trendingGifs(gifKey, opts))
      .then((r) => !stop.signal.aborted && send({ kind: "found", ...r }))
      .catch((e: Error) => !stop.signal.aborted && send({ kind: "error", why: e.message }));
    return () => stop.abort();
  }, [loading, s.q, s.page, gifKey]);

  return (
    <div ref={box} className="gif-pop" role="dialog" aria-label="Pick a GIF">
      <div className="gif-find">
        <Search size={15} strokeWidth={1.75} aria-hidden="true" />
        {/* KLIPY asks for exactly these words. */}
        <input
          ref={input}
          type="text"
          enterKeyHint="search"
          placeholder="Search KLIPY"
          aria-label="Search KLIPY"
          aria-controls={`${id}-list`}
          autoComplete="off"
          maxLength={50}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => {
            // This sits in the message box's form: Enter searches, it never sends.
            if (e.key !== "Enter") return;
            e.preventDefault();
            send({ kind: "look", q: words });
          }}
        />
        <button type="button" className="btn icon xs muted" aria-label="Close GIFs" title="Close (Esc)" onClick={onClose}>
          <X size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
      <div className="gif-scroll" id={`${id}-list`}>
        {s.gifs.length > 0 && (
          <ul className="gif-grid" aria-label={s.q ? `GIFs for ${s.q}` : "Popular GIFs"}>
            {s.gifs.map((g) => (
              <li key={g.id}>
                <button
                  type="button"
                  title={g.title}
                  aria-label={g.title}
                  onClick={() => {
                    const { thumb: _, ...gif } = g;
                    onPick(gif);
                  }}
                >
                  <img src={still && g.still ? g.still : g.thumb} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="gif-foot" role="status">
          {loading ? (
            <>
              <LoaderCircle className="spin" size={16} strokeWidth={1.75} aria-hidden="true" />
              <span className="sr-only">Looking for GIFs</span>
            </>
          ) : s.kind === "failed" ? (
            <>
              <span>{s.why}</span>
              <button type="button" className="btn sm" onClick={() => send({ kind: "again" })}>
                Try again
              </button>
            </>
          ) : !s.gifs.length ? (
            <span>No GIFs for “{s.q}”. Try other words.</span>
          ) : s.more ? (
            <button type="button" className="btn sm" onClick={() => send({ kind: "more" })}>
              More
            </button>
          ) : null}
        </div>
      </div>
      <p className="gif-by">Powered by KLIPY</p>
    </div>
  );
}
