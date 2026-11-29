import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Eraser, Palette, Sticker as StickerIcon, X } from "lucide-react";
import { toast } from "./ui/toast";
import { useKeep, STICKER_KINDS, type ColouringPage, type Sticker, type StickerKind } from "../keep-api";
import { I, PartError, Section, SheetView, dayName, shift, when, word, plural, type Act, type Socket } from "./keep-ui";

// Keep › Sticker book. Stickers given to each other, each with the reason it was given, laid out a
// week to a page (you on the left leaf, the agent on the right, like the Ledger's day pages). And
// colouring pages: line drawings the agent made, which the person colours in on the page, a shape
// at a time. Every fill is kept on record server side; nothing here is ever painted over silently.

type Tab = "stickers" | "colouring";
type Book = { stickers: Sticker[]; pages: ColouringPage[]; agent: string };

function useBook(socket: Socket) {
  const keepApi = useKeep();
  const [data, setData] = useState<Book | null>(null);
  const [error, setError] = useState("");
  const refresh = useCallback(
    () =>
      keepApi
        .stickers()
        .then((r) => {
          setData(r);
          setError("");
        })
        .catch((err: Error) => setError(err.message)),
    [keepApi],
  );
  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => socket.on((msg) => msg.type === "keep_changed" && void refresh()), [socket, refresh]);
  const act: Act = useCallback(
    (fn) =>
      fn()
        .then(() => refresh())
        .catch((err: Error) => {
          toast({ text: err.message, kind: "error" });
          throw err;
        }),
    [refresh],
  );
  return { data, setData, error, act, refresh };
}

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
/** The Monday a day's week starts on. */
const weekOf = (day: string) => shift(day, -((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7));

function plainLine(b: Book): string {
  const out: string[] = [];
  const week = weekOf(today());
  const mine = b.stickers.filter((s) => s.day >= week && s.to === "you").length;
  const theirs = b.stickers.filter((s) => s.day >= week && s.to === "agent").length;
  if (mine || theirs) {
    const parts = [mine ? `${b.agent} gave you ${word(mine, true)} ${plural(mine, "sticker")}` : "", theirs ? `you gave ${word(theirs, true)}` : ""].filter(Boolean);
    const line = `This week ${parts.join(", and ")}.`;
    out.push(line);
  }
  const fresh = b.pages.find((p) => !p.strokes.length && p.by.kind !== "you");
  if (fresh) out.push(`A page from ${b.agent} is waiting to be coloured: ${fresh.title}.`);
  if (!out.length) out.push(b.stickers.length || b.pages.length ? "Nothing new this week yet." : "The book is empty so far. Give the first sticker, with a line on why.");
  return out.join(" ");
}

export function KeepStickers({ socket }: { socket: Socket }) {
  const keepApi = useKeep();
  const { data, setData, error, act, refresh } = useBook(socket);
  const [tab, setTab] = useState<Tab>("stickers");
  if (!data)
    return (
      <div className="kp">
        <h1 className="kp-greet">The Sticker book.</h1>
        {error ? <PartError text={error} onRetry={() => void keepApi.reload().then(refresh)} /> : <p className="kp-quiet">Opening the Sticker book…</p>}
      </div>
    );
  return (
    <div className="kp">
      <h1 className="kp-greet">The Sticker book.</h1>
      <p className="kp-plain">{plainLine(data)}</p>
      {error && <p className="error small">{error}</p>}
      <div className="kp-tabs" role="tablist" aria-label="The Sticker book">
        <button role="tab" aria-selected={tab === "stickers"} className={tab === "stickers" ? "on" : ""} onClick={() => setTab("stickers")}>
          <StickerIcon {...I} size={14} /> Stickers
        </button>
        <button role="tab" aria-selected={tab === "colouring"} className={tab === "colouring" ? "on" : ""} onClick={() => setTab("colouring")}>
          <Palette {...I} size={14} /> Colouring
        </button>
      </div>
      {tab === "stickers" ? <Stickers book={data} act={act} /> : <Colouring book={data} act={act} setBook={setData} />}
    </div>
  );
}

// ───────────────────────── Stickers ─────────────────────────

const KIND_NAME: Record<StickerKind, string> = {
  star: "Star",
  heart: "Heart",
  paw: "Paw",
  moon: "Moon",
  lion: "Lion",
  kitten: "Kitten",
  leaf: "Leaf",
  sun: "Sun",
  flower: "Flower",
  cup: "Cup of tea",
};

function Stickers({ book, act }: { book: Book; act: Act }) {
  const keepApi = useKeep();
  const now = weekOf(today());
  const [week, setWeek] = useState(now);
  const [giving, setGiving] = useState(false);
  const first = book.stickers.length ? weekOf(book.stickers.reduce((m, s) => (s.day < m ? s.day : m), book.stickers[0]!.day)) : now;
  const onPage = book.stickers.filter((s) => s.day >= week && s.day < shift(week, 7)).sort((a, b) => a.at.localeCompare(b.at));
  const leaf = (to: "you" | "agent") => {
    const list = onPage.filter((s) => s.to === to);
    return (
      <div className={`kp-leaf ${to}`}>
        <h3>{to === "you" ? "For you" : `For ${book.agent}`}</h3>
        {list.length ? (
          <ul className="kp-stickers">
            {list.map((s) => (
              <li key={s.id} className="kp-st">
                <StickerArt kind={s.kind} />
                <span className="kp-st-why">{s.why}</span>
                <span className="kp-st-m">
                  {s.by.kind === "you" ? "from you" : `from ${book.agent}`}, {when(s.at)}
                </span>
                {s.by.kind === "you" && (
                  <button className="kp-ink-btn kp-st-x" aria-label={`Take back the ${KIND_NAME[s.kind].toLowerCase()}`} title="Take it back (it stays on record)" onClick={() => void act(() => keepApi.takeBackSticker(s.id))}>
                    <X {...I} size={12} />
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="kp-words-none">Nothing on this side yet.</p>
        )}
      </div>
    );
  };
  return (
    <Section label="Stickers">
      <div className="kp-date kp-weeknav">
        <button className="kp-step" aria-label="The week before" disabled={week <= first} onClick={() => setWeek(shift(week, -7))}>
          <ChevronLeft {...I} size={16} />
        </button>
        <span>{week === now ? "This week" : `Week of ${dayName(week)}`}</span>
        <button className="kp-step" aria-label="The week after" disabled={week >= now} onClick={() => setWeek(shift(week, 7))}>
          <ChevronRight {...I} size={16} />
        </button>
      </div>
      <div className="kp-spread kp-book">
        {leaf("you")}
        {leaf("agent")}
      </div>
      <button className="kp-link" onClick={() => setGiving(true)}>
        Give {book.agent} a sticker
      </button>
      {giving && <GiveSheet name={book.agent} act={act} onClose={() => setGiving(false)} />}
    </Section>
  );
}

function GiveSheet({ name, act, onClose }: { name: string; act: Act; onClose: () => void }) {
  const keepApi = useKeep();
  const [kind, setKind] = useState<StickerKind | null>(null);
  const [why, setWhy] = useState("");
  return (
    <SheetView title={`A sticker for ${name}`} onClose={onClose}>
      <form
        className="kp-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (kind) void act(() => keepApi.giveSticker(kind, why)).then(onClose);
        }}
      >
        <div className="kp-stpick" role="radiogroup" aria-label="Which sticker">
          {STICKER_KINDS.map((k) => (
            <button key={k} type="button" role="radio" aria-checked={kind === k} className={kind === k ? "on" : ""} onClick={() => setKind(k)}>
              <StickerArt kind={k} size={44} />
              <span>{KIND_NAME[k]}</span>
            </button>
          ))}
        </div>
        <input className="field" placeholder="What it's for (one line)" aria-label="What it's for" value={why} onChange={(e) => setWhy(e.target.value)} maxLength={300} />
        <div className="kp-form-row end">
          <button className="btn sm primary" type="submit" disabled={!kind || !why.trim()}>
            Give it
          </button>
        </div>
      </form>
    </SheetView>
  );
}

/** Original sticker art: each drawn once as a white die-cut edge, then in colour on top. */
export function StickerArt({ kind, size = 52 }: { kind: StickerKind; size?: number }) {
  return (
    <svg className="kp-art" viewBox="0 0 64 64" width={size} height={size} aria-hidden="true">
      <g className="kp-art-cut">{ART[kind](true)}</g>
      <g>{ART[kind](false)}</g>
    </svg>
  );
}

const starPoints = (() => {
  const p: string[] = [];
  for (let i = 0; i < 10; i++) {
    const r = i % 2 ? 10.5 : 23;
    const a = (Math.PI / 5) * i - Math.PI / 2;
    p.push(`${(32 + r * Math.cos(a)).toFixed(1)},${(33 + r * Math.sin(a)).toFixed(1)}`);
  }
  return p.join(" ");
})();
const cut = { fill: "#fffdf8", stroke: "#fffdf8", strokeWidth: 9, strokeLinejoin: "round" as const, strokeLinecap: "round" as const };
const line = (c: string, w = 1.6) => ({ stroke: c, strokeWidth: w, strokeLinejoin: "round" as const, strokeLinecap: "round" as const });
const ART: Record<StickerKind, (c: boolean) => ReactNode> = {
  star: (c) => <polygon points={starPoints} {...(c ? cut : { fill: "#f2c14e", ...line("#c98f1d") })} />,
  heart: (c) => (
    <>
      <path d="M32 54C15 42 8 32 8 23a12 12 0 0 1 24-5 12 12 0 0 1 24 5c0 9-7 19-24 31z" {...(c ? cut : { fill: "#ea7f93", ...line("#c25670") })} />
      {!c && <path d="M16 22a6 6 0 0 1 6-6" fill="none" {...line("#f8c3cd", 2.4)} />}
    </>
  ),
  paw: (c) => (
    <>
      {[
        [15, 28, -20],
        [25, 17, -8],
        [39, 17, 8],
        [49, 28, 20],
      ].map(([x, y, r]) => (
        <ellipse key={x} cx={x} cy={y} rx="6" ry="7.5" transform={`rotate(${r} ${x} ${y})`} {...(c ? cut : { fill: "#a07a62", ...line("#765644", 1.4) })} />
      ))}
      <path d="M32 33c9 0 17 8 17 15 0 5-4 8-9 8-3 0-5-2-8-2s-5 2-8 2c-5 0-9-3-9-8 0-7 8-15 17-15z" {...(c ? cut : { fill: "#a07a62", ...line("#765644", 1.4) })} />
      {!c && <path d="M27 44c2-2 8-2 10 0" fill="none" {...line("#e8b9a6", 1.6)} />}
    </>
  ),
  moon: (c) => (
    <>
      <path d="M38 9a23 23 0 1 0 17 37A18 18 0 0 1 38 9z" {...(c ? cut : { fill: "#cfd8ec", ...line("#8592b8") })} />
      {!c && (
        <>
          <circle cx="24" cy="30" r="2.6" fill="#aab6d6" />
          <circle cx="31" cy="44" r="1.8" fill="#aab6d6" />
        </>
      )}
    </>
  ),
  sun: (c) => (
    <>
      {Array.from({ length: 8 }, (_, i) => (
        <line key={i} x1="32" y1="9" x2="32" y2="16" transform={`rotate(${i * 45} 32 32)`} {...(c ? cut : line("#e8893a", 3.4))} />
      ))}
      <circle cx="32" cy="32" r="12" {...(c ? cut : { fill: "#f6a94c", ...line("#e07f2c") })} />
    </>
  ),
  lion: (c) => (
    <>
      {Array.from({ length: 12 }, (_, i) => (
        <circle key={i} cx="32" cy="12" r="8" transform={`rotate(${i * 30} 32 33)`} {...(c ? cut : { fill: "#d58a3c", ...line("#a8642a", 1.3) })} />
      ))}
      <circle cx="32" cy="33" r="17" {...(c ? cut : { fill: "#d58a3c", stroke: "none" })} />
      <circle cx="21" cy="22" r="4.5" {...(c ? cut : { fill: "#f1c46e", ...line("#b98431", 1.3) })} />
      <circle cx="43" cy="22" r="4.5" {...(c ? cut : { fill: "#f1c46e", ...line("#b98431", 1.3) })} />
      <circle cx="32" cy="34" r="13.5" {...(c ? cut : { fill: "#f4ce7c", ...line("#b98431", 1.4) })} />
      {!c && (
        <>
          <circle cx="27" cy="31" r="1.8" fill="#4a3424" />
          <circle cx="37" cy="31" r="1.8" fill="#4a3424" />
          <path d="M29.5 36h5l-2.5 3z" fill="#8a5636" {...line("#8a5636", 1)} />
          <path d="M32 39c0 2-2 3-4 3M32 39c0 2 2 3 4 3" fill="none" {...line("#8a5636", 1.3)} />
        </>
      )}
    </>
  ),
  kitten: (c) => (
    <>
      <path d="M13 49c-4-9-4-20 1-28l-1-13 12 8c5-1.5 9-1.5 14 0l12-8-1 13c5 8 5 19 1 28-4 5-11 8-19 8s-15-3-19-8z" {...(c ? cut : { fill: "#bdb6c9", ...line("#7f7893", 1.4) })} />
      {!c && (
        <>
          <path d="M17 13l1 8 6-4zM47 13l-1 8-6-4z" fill="#eeb3c0" stroke="none" />
          <ellipse cx="24.5" cy="35" rx="3" ry="3.8" fill="#3b3646" />
          <ellipse cx="39.5" cy="35" rx="3" ry="3.8" fill="#3b3646" />
          <circle cx="25.5" cy="33.8" r="1" fill="#fff" />
          <circle cx="40.5" cy="33.8" r="1" fill="#fff" />
          <path d="M29.5 41h5L32 43.5z" fill="#e48aa0" {...line("#e48aa0", 1)} />
          <path d="M32 43.5c0 2-2 3-3.5 3M32 43.5c0 2 2 3 3.5 3M8 40l11 1M8 46l11-2M56 40l-11 1M56 46l-11-2" fill="none" {...line("#7f7893", 1.2)} />
        </>
      )}
    </>
  ),
  leaf: (c) => (
    <>
      <path d="M12 52C12 28 28 12 53 11c0 26-16 41-41 41z" {...(c ? cut : { fill: "#8fbf72", ...line("#5f8f48") })} />
      {!c && <path d="M14 50L44 20M24 40l-2-9M31 33l8 1" fill="none" {...line("#5f8f48", 1.4)} />}
    </>
  ),
  flower: (c) => (
    <>
      {Array.from({ length: 5 }, (_, i) => (
        <circle key={i} cx="32" cy="19" r="10" transform={`rotate(${i * 72} 32 32)`} {...(c ? cut : { fill: "#eea6bd", ...line("#c9728f", 1.4) })} />
      ))}
      <circle cx="32" cy="32" r="7.5" {...(c ? cut : { fill: "#f4cf5a", ...line("#c99a1f", 1.4) })} />
    </>
  ),
  cup: (c) => (
    <>
      <path d="M19 20c0-4 4-6 3-10M30 20c0-4 4-6 3-10" fill="none" {...(c ? { ...cut, fill: "none" } : line("#b8a48a", 1.6))} />
      <ellipse cx="31" cy="51" rx="22" ry="5" {...(c ? cut : { fill: "#e9dccb", ...line("#b39a7a", 1.4) })} />
      <path d="M44 30a7 7 0 1 1 0 12" fill="none" {...(c ? { ...cut, fill: "none" } : line("#b8573b", 3.2))} />
      <path d="M11 26h35v9c0 9-8 14-17.5 14S11 44 11 35z" {...(c ? cut : { fill: "#d9744f", ...line("#b8573b", 1.4) })} />
    </>
  ),
};

// ───────────────────────── Colouring ─────────────────────────

const COLOURS: { hex: string; name: string }[] = [
  { hex: "#e89a9a", name: "Rose" },
  { hex: "#f1b77e", name: "Apricot" },
  { hex: "#f3dc86", name: "Butter" },
  { hex: "#b5d58e", name: "Sage" },
  { hex: "#86c2a2", name: "Mint" },
  { hex: "#93c1e0", name: "Sky" },
  { hex: "#a3addf", name: "Periwinkle" },
  { hex: "#c3a3dc", name: "Lavender" },
  { hex: "#dfa0c4", name: "Orchid" },
  { hex: "#b88a66", name: "Cinnamon" },
  { hex: "#8a96a3", name: "Slate" },
  { hex: "#3e3946", name: "Ink" },
];

function Colouring({ book, act, setBook }: { book: Book; act: Act; setBook: (b: Book) => void }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const page = book.pages.find((p) => p.id === openId) ?? book.pages[0];
  if (!page) return <Section label="Colouring">{<p className="kp-quiet">No colouring pages yet. Ask {book.agent} to draw you one.</p>}</Section>;
  const others = book.pages.filter((p) => p.id !== page.id);
  return (
    <>
      <Section label={page.id === book.pages[0]!.id ? "The newest page" : "A page from the book"}>
        <PageView key={page.id} page={page} book={book} act={act} setBook={setBook} />
      </Section>
      {others.length > 0 && (
        <Section label="Other pages">
          <ul className="kp-slist">
            {others.map((p) => (
              <li key={p.id}>
                <button className="kp-srow" onClick={() => setOpenId(p.id)}>
                  <span className="kp-srow-l">
                    <span className="kp-srow-t">{p.title}</span>
                    <span className="kp-meta">
                      drawn {when(p.at)}
                      {p.strokes.length ? `, ${word(Object.keys(p.fills).length, true)} ${plural(Object.keys(p.fills).length, "shape")} coloured` : ", not coloured yet"}
                    </span>
                  </span>
                  <ChevronRight {...I} size={14} />
                </button>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}

let purify: Promise<(svg: string) => DocumentFragment> | null = null;
function loadPurify() {
  purify ??= import("dompurify").then(({ default: DOMPurify }) => {
    const p = DOMPurify(window);
    return (svg: string) =>
      p.sanitize(svg, {
        USE_PROFILES: { svg: true },
        FORBID_TAGS: ["a", "image", "foreignObject", "style", "script", "use"],
        FORBID_ATTR: ["href", "xlink:href", "src", "srcset"],
        RETURN_DOM_FRAGMENT: true,
      });
  });
  return purify;
}
/** The shapes a page can colour, in document order: the numbers the agent's colour tool uses too. */
const SHAPES = "path, circle, rect, ellipse, polygon";

function PageView({ page, book, act, setBook }: { page: ColouringPage; book: Book; act: Act; setBook: (b: Book) => void }) {
  const keepApi = useKeep();
  const box = useRef<HTMLDivElement>(null);
  const [colour, setColour] = useState<string | null>(COLOURS[5]!.hex);
  const [drawn, setDrawn] = useState<"wait" | "ok" | "bad">("wait");
  const shapes = useRef<SVGElement[]>([]);
  const pick = useRef(colour);
  pick.current = colour;

  // Draw the page once (sanitised), and number its shapes.
  useEffect(() => {
    let live = true;
    void loadPurify().then((clean) => {
      const el = box.current;
      if (!live || !el) return;
      const frag = clean(page.svg);
      const svg = frag.querySelector("svg");
      if (!svg) return setDrawn("bad");
      svg.removeAttribute("width");
      svg.removeAttribute("height");
      svg.setAttribute("role", "group");
      svg.setAttribute("aria-label", page.title);
      el.replaceChildren(svg);
      shapes.current = Array.from(svg.querySelectorAll<SVGElement>(SHAPES));
      shapes.current.forEach((s, i) => {
        s.dataset.n = String(i);
        s.setAttribute("tabindex", "0");
        s.setAttribute("role", "button");
        s.setAttribute("aria-label", `Shape ${i + 1}`);
      });
      setDrawn("ok");
    });
    return () => {
      live = false;
    };
  }, [page.svg, page.title]);

  // Lay the kept fills over the lines.
  useEffect(() => {
    if (drawn !== "ok") return;
    shapes.current.forEach((s, i) => {
      const f = page.fills[i];
      if (f) s.style.fill = f;
      else s.style.removeProperty("fill");
    });
  }, [page.fills, drawn]);

  const fill = (n: number) => {
    const c = pick.current;
    if ((page.fills[n] ?? null) === c) return;
    const fills = { ...page.fills };
    if (c) fills[n] = c;
    else delete fills[n];
    setBook({ ...book, pages: book.pages.map((p) => (p.id === page.id ? { ...p, fills } : p)) });
    void act(() => keepApi.fillPage(page.id, n, c)).catch(() => undefined);
  };
  const target = (e: { target: EventTarget }) => {
    const n = (e.target as Element).closest?.("[data-n]")?.getAttribute("data-n");
    return n == null ? null : Number(n);
  };
  const last = page.strokes.at(-1);
  return (
    <div className="kp-colour">
      <div
        ref={box}
        className="kp-canvas"
        onClick={(e) => {
          const n = target(e);
          if (n != null) fill(n);
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          const n = target(e);
          if (n == null) return;
          e.preventDefault();
          fill(n);
        }}
      />
      {drawn === "wait" && <p className="kp-quiet">Opening the page…</p>}
      {drawn === "bad" && <p className="error small">This page's drawing couldn't be shown.</p>}
      <div className="kp-palette" role="radiogroup" aria-label="Colour">
        {COLOURS.map((c) => (
          <button key={c.hex} role="radio" aria-checked={colour === c.hex} aria-label={c.name} title={c.name} className={colour === c.hex ? "on" : ""} style={{ background: c.hex }} onClick={() => setColour(c.hex)} />
        ))}
        <button role="radio" aria-checked={colour === null} aria-label="Rub out" title="Rub out" className={`kp-rub${colour === null ? " on" : ""}`} onClick={() => setColour(null)}>
          <Eraser {...I} size={15} />
        </button>
      </div>
      <div className="kp-paper kp-page-note">
        <span className="kp-page-t">{page.title}</span>
        {page.note && <span>{page.note}</span>}
        <span className="kp-paper-m">
          drawn by {page.by.kind === "you" ? "you" : book.agent}, {when(page.at)}
          {last ? ` · last coloured by ${last.by.kind === "you" ? "you" : book.agent}, ${when(last.at)}` : ""}
        </span>
      </div>
    </div>
  );
}
