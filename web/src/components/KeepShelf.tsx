import { useCallback, useEffect, useState } from "react";
import { BookOpen, ChevronDown, ChevronRight, Clapperboard, CookingPot, ExternalLink, Music, Sparkles, X, type LucideIcon } from "lucide-react";
import { toast } from "./ui/toast";
import { KeepQueued, useKeep, type ShelfItem, type ShelfKind, type ShelfState } from "../keep-api";
import { I, PartError, Section, SheetView, Who, at, when, word, plural, type Act, type Socket } from "./keep-ui";

// Keep › Shelf: things enjoyed together. Films and series and books move from want to, to on now,
// to done, and each of you can write one line on what you thought, side by side on paper. Songs
// carry who sent them and why; recipes say who they came from and when they were last cooked;
// and there's a for-fun list. Same calm shape as the Ledger: a plain line, then one tab at a time.

type Tab = "watch" | "book" | "music" | "recipe" | "fun";
const TABS: { id: Tab; label: string; Icon: LucideIcon }[] = [
  { id: "watch", label: "Films and series", Icon: Clapperboard },
  { id: "book", label: "Books", Icon: BookOpen },
  { id: "music", label: "Music", Icon: Music },
  { id: "recipe", label: "Recipes", Icon: CookingPot },
  { id: "fun", label: "For fun", Icon: Sparkles },
];
const inTab = (t: Tab, i: ShelfItem) => (t === "watch" ? i.kind === "film" || i.kind === "series" : i.kind === t);

interface Ctx {
  items: ShelfItem[];
  name: string;
  act: Act;
  open: (id: string) => void;
}

function useShelf(socket: Socket) {
  const keepApi = useKeep();
  const [data, setData] = useState<{ items: ShelfItem[]; agent: string } | null>(null);
  const [error, setError] = useState("");
  const refresh = useCallback(
    () =>
      keepApi
        .shelf()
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
          // Saved on this device until the machine is back (outbox.ts): done, as far as you're concerned.
          if (err instanceof KeepQueued) return void toast({ text: err.message, kind: "info" });
          toast({ text: err.message, kind: "error" });
          throw err;
        }),
    [refresh],
  );
  return { data, error, act, refresh };
}

const names = (xs: ShelfItem[]) => (xs.length <= 2 ? xs.map((x) => x.title).join(" and ") : `${xs[0]!.title}, ${xs[1]!.title} and ${word(xs.length - 2, true)} more`);

function plainLine(items: ShelfItem[], name: string): string {
  if (!items.length) return "Nothing on the Shelf yet. Add the first thing you'd like to share.";
  const out: string[] = [];
  const watching = items.filter((i) => (i.kind === "film" || i.kind === "series") && i.state === "on");
  const reading = items.filter((i) => i.kind === "book" && i.state === "on");
  if (watching.length) out.push(`Watching ${names(watching)}.`);
  if (reading.length) out.push(`Reading ${names(reading)}.`);
  const song = items.find((i) => i.kind === "music");
  if (song) out.push(`Last song: ${song.title}, from ${song.created.by.kind === "you" ? "you" : name}.`);
  if (!out.length) {
    const want = items.filter((i) => i.state === "want" && i.kind !== "fun").length;
    out.push(want ? `${word(want)} ${plural(want, "thing")} waiting on the want list.` : "Nothing on the go right now.");
  }
  return out.join(" ");
}

export function KeepShelf({ socket }: { socket: Socket }) {
  const keepApi = useKeep();
  const { data, error, act, refresh } = useShelf(socket);
  const [tab, setTab] = useState<Tab>("watch");
  const [openId, setOpenId] = useState<string | null>(null);
  const close = useCallback(() => setOpenId(null), []);
  if (!data)
    return (
      <div className="kp">
        <h1 className="kp-greet">The Shelf.</h1>
        {error ? <PartError text={error} onRetry={() => void keepApi.reload().then(refresh)} /> : <p className="kp-quiet">Opening the Shelf…</p>}
      </div>
    );
  const ctx: Ctx = { items: data.items, name: data.agent, act, open: setOpenId };
  const item = openId ? data.items.find((i) => i.id === openId) : undefined;
  return (
    <div className="kp">
      <h1 className="kp-greet">The Shelf.</h1>
      <p className="kp-plain">{plainLine(data.items, data.agent)}</p>
      {error && <p className="error small">{error}</p>}
      <div className="kp-tabs" role="tablist" aria-label="What's on the Shelf">
        {TABS.map(({ id, label, Icon }) => (
          <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? "on" : ""} onClick={() => setTab(id)}>
            <Icon {...I} size={14} /> {label}
          </button>
        ))}
      </div>
      {tab === "watch" || tab === "book" ? <Watch ctx={ctx} tab={tab} /> : tab === "music" ? <Songs ctx={ctx} /> : tab === "recipe" ? <Recipes ctx={ctx} /> : <Fun ctx={ctx} />}
      {item && (
        <SheetView title={item.title} onClose={close}>
          {item.kind === "recipe" ? <RecipeSheet ctx={ctx} item={item} onGone={close} /> : <ItemSheet ctx={ctx} item={item} onGone={close} />}
        </SheetView>
      )}
    </div>
  );
}

// ───────────────────────── Films, series and books ─────────────────────────

const STATE_LABEL = (book: boolean): Record<ShelfState, string> => (book ? { want: "Want to read", on: "Reading", done: "Read" } : { want: "Want to watch", on: "Watching", done: "Watched" });
const KIND_NAME: Record<ShelfKind, string> = { film: "Film", series: "Series", book: "Book", music: "Song", recipe: "Recipe", fun: "For fun" };

function Watch({ ctx, tab }: { ctx: Ctx; tab: "watch" | "book" }) {
  const { items, open, name } = ctx;
  const [fold, setFold] = useState(false);
  const book = tab === "book";
  const L = STATE_LABEL(book);
  const mine = items.filter((i) => inTab(tab, i));
  const by = (s: ShelfState) => mine.filter((i) => i.state === s);
  const row = (i: ShelfItem) => (
    <li key={i.id}>
      <button className="kp-srow" onClick={() => open(i.id)}>
        <span className="kp-srow-l">
          <span className="kp-srow-t">{i.title}</span>
          <span className="kp-meta">
            {!book && `${KIND_NAME[i.kind]} · `}
            {i.thoughts.you && i.thoughts.agent ? "both of you wrote a line" : i.thoughts.you ? "you wrote a line" : i.thoughts.agent ? `${name} wrote a line` : `added by ${i.created.by.kind === "you" ? "you" : name}, ${when(i.created.at, false)}`}
          </span>
        </span>
        <ChevronRight {...I} size={14} />
      </button>
    </li>
  );
  const done = by("done");
  return (
    <>
      {by("on").length > 0 && (
        <Section label={L.on}>
          <ul className="kp-slist">{by("on").map(row)}</ul>
        </Section>
      )}
      <Section label={L.want}>
        {by("want").length ? <ul className="kp-slist">{by("want").map(row)}</ul> : <p className="kp-quiet">{book ? "No books waiting." : "Nothing waiting to be watched."}</p>}
        <AddWatch ctx={ctx} book={book} />
      </Section>
      {done.length > 0 && (
        <div className="kp-sec">
          <button className="kp-fold" aria-expanded={fold} onClick={() => setFold(!fold)}>
            <span>
              {word(done.length)} {L.done.toLowerCase()}
            </span>
            <ChevronDown {...I} size={14} className={`kp-chev ${fold ? "up" : ""}`} />
          </button>
          {fold && <ul className="kp-slist">{done.map(row)}</ul>}
        </div>
      )}
    </>
  );
}

function AddWatch({ ctx, book }: { ctx: Ctx; book: boolean }) {
  const keepApi = useKeep();
  const [title, setTitle] = useState<string | null>(null);
  const [kind, setKind] = useState<"film" | "series">("film");
  if (title === null)
    return (
      <button className="kp-link" onClick={() => setTitle("")}>
        {book ? "Add a book" : "Add a film or series"}
      </button>
    );
  return (
    <form
      className="kp-form kp-addbox"
      onSubmit={(e) => {
        e.preventDefault();
        void ctx.act(() => keepApi.addShelf({ kind: book ? "book" : kind, title })).then(() => setTitle(null));
      }}
    >
      <input className="field" autoFocus placeholder={book ? "The book, and who wrote it" : "The title"} aria-label="Title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
      <div className="kp-form-row">
        {!book && (
          <span className="pswitch" role="radiogroup" aria-label="Film or series">
            {(["film", "series"] as const).map((k) => (
              <button type="button" key={k} role="radio" aria-checked={kind === k} className={kind === k ? "on" : ""} onClick={() => setKind(k)}>
                {KIND_NAME[k]}
              </button>
            ))}
          </span>
        )}
        <button className="btn sm ghost kp-push" type="button" onClick={() => setTitle(null)}>
          Cancel
        </button>
        <button className="btn sm primary" type="submit" disabled={!title.trim()}>
          Add
        </button>
      </div>
    </form>
  );
}

function ItemSheet({ ctx, item, onGone }: { ctx: Ctx; item: ShelfItem; onGone: () => void }) {
  const keepApi = useKeep();
  const { act, name } = ctx;
  const book = item.kind === "book";
  const L = STATE_LABEL(book);
  const last = item.moves.at(-1);
  return (
    <div className="kp-stack">
      <p className="kp-quiet">
        {KIND_NAME[item.kind]} · added by <Who by={item.created.by} name={name} />, {when(item.created.at, false)}
        {last && item.moves.length > 1 && (
          <>
            {" "}
            · {L[last.state].toLowerCase()} since {when(last.at, false)}
          </>
        )}
      </p>
      <span className="pswitch kp-states" role="radiogroup" aria-label="Where it is">
        {(["want", "on", "done"] as const).map((s) => (
          <button key={s} role="radio" aria-checked={item.state === s} className={item.state === s ? "on" : ""} onClick={() => void act(() => keepApi.moveShelf(item.id, s))}>
            {L[s]}
          </button>
        ))}
      </span>
      <h3 className="kp-sub">What you thought</h3>
      <div className="kp-spread">
        <div className="kp-leaf you">
          <h3>You</h3>
          <MyLine ctx={ctx} item={item} />
        </div>
        <div className="kp-leaf agent">
          <h3>{name}</h3>
          <div className="kp-words">
            {item.thoughts.agent ? (
              <>
                <span className="kp-words-t">{item.thoughts.agent.text}</span>
                <small>
                  {when(item.thoughts.agent.at)}
                  {item.thoughts.agent.was.length > 0 && ` · changed, was “${item.thoughts.agent.was.at(-1)!.value}”`}
                </small>
              </>
            ) : (
              <span className="kp-words-none">Not written yet.</span>
            )}
          </div>
        </div>
      </div>
      <button className="kp-link kp-quiet-link" onClick={() => void act(() => keepApi.removeShelf(item.id)).then(onGone)}>
        Take it off the Shelf
      </button>
    </div>
  );
}

function MyLine({ ctx, item }: { ctx: Ctx; item: ShelfItem }) {
  const keepApi = useKeep();
  const [text, setText] = useState<string | null>(null);
  const t = item.thoughts.you;
  if (text !== null)
    return (
      <form
        className="kp-words writing"
        onSubmit={(e) => {
          e.preventDefault();
          void ctx.act(() => keepApi.thinkShelf(item.id, text)).then(() => setText(null));
        }}
      >
        <textarea autoFocus aria-label="What you thought" value={text} onChange={(e) => setText(e.target.value)} maxLength={600} rows={3} />
        <span className="kp-words-acts">
          <button className="kp-ink-btn" type="button" onClick={() => setText(null)}>
            Cancel
          </button>
          <button className="kp-ink-btn strong" type="submit" disabled={!text.trim()}>
            Keep it
          </button>
        </span>
      </form>
    );
  return (
    <button className="kp-words" onClick={() => setText(t?.text ?? "")} aria-label={t ? `What you thought: ${t.text}. Change it` : "Write what you thought"}>
      {t ? (
        <>
          <span className="kp-words-t">{t.text}</span>
          <small>
            {when(t.at)}
            {t.was.length > 0 && ` · changed, was “${t.was.at(-1)!.value}”`}
          </small>
        </>
      ) : (
        <span className="kp-words-blank">Write yours</span>
      )}
    </button>
  );
}

// ───────────────────────── Music ─────────────────────────

function Songs({ ctx }: { ctx: Ctx }) {
  const keepApi = useKeep();
  const { items, name, act } = ctx;
  const songs = items.filter((i) => i.kind === "music");
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const [link, setLink] = useState("");
  return (
    <Section label="Songs sent">
      {songs.length ? (
        <ul className="kp-songs">
          {songs.map((s) => (
            <li key={s.id} className={`kp-song ${s.created.by.kind === "you" ? "you" : "agent"}`}>
              <span className="kp-song-t">{s.title}</span>
              {s.note && <span className="kp-song-why">{s.note}</span>}
              <span className="kp-song-m">
                <span>
                  from {s.created.by.kind === "you" ? "you" : name} · {when(s.created.at)}
                </span>
                <span className="kp-slip-acts">
                  {s.link && (
                    <a className="kp-ink-btn" href={s.link} target="_blank" rel="noreferrer noopener">
                      Listen <ExternalLink {...I} size={12} />
                    </a>
                  )}
                  <button className="kp-ink-btn" aria-label={`Take ${s.title} off the Shelf`} title="Take it off (it stays on record)" onClick={() => void act(() => keepApi.removeShelf(s.id))}>
                    <X {...I} size={13} />
                  </button>
                </span>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="kp-quiet">No songs yet. Send one with a line on why.</p>
      )}
      <form
        className="kp-form kp-addbox"
        onSubmit={(e) => {
          e.preventDefault();
          void act(() => keepApi.addShelf({ kind: "music", title, note: note || undefined, link: link || undefined })).then(() => {
            setTitle("");
            setNote("");
            setLink("");
          });
        }}
      >
        <input className="field" placeholder="A song, and who it's by" aria-label="Song" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
        {title.trim() && (
          <>
            <input className="field" placeholder="Why (one line)" aria-label="Why" value={note} onChange={(e) => setNote(e.target.value)} maxLength={600} />
            <input className="field" type="url" inputMode="url" placeholder="A link (optional)" aria-label="Link" value={link} onChange={(e) => setLink(e.target.value)} maxLength={500} />
            <div className="kp-form-row end">
              <button className="btn sm primary" type="submit">
                Send it
              </button>
            </div>
          </>
        )}
      </form>
    </Section>
  );
}

// ───────────────────────── Recipes ─────────────────────────

function cookedLine(i: ShelfItem): string {
  const c = i.cooked.at(-1);
  return c ? `last cooked ${when(c.at, false)}` : "not cooked yet";
}

function Recipes({ ctx }: { ctx: Ctx }) {
  const { items, open } = ctx;
  const list = items.filter((i) => i.kind === "recipe").sort((a, b) => a.title.localeCompare(b.title));
  const [adding, setAdding] = useState(false);
  return (
    <Section label="Recipes">
      {list.length ? (
        <ul className="kp-slist">
          {list.map((r) => (
            <li key={r.id}>
              <button className="kp-srow" onClick={() => open(r.id)}>
                <span className="kp-srow-l">
                  <span className="kp-srow-t">{r.title}</span>
                  <span className="kp-meta">
                    {r.from ? `from ${r.from} · ` : ""}
                    {cookedLine(r)}
                  </span>
                </span>
                <ChevronRight {...I} size={14} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="kp-quiet">No recipes yet.</p>
      )}
      {adding ? (
        <RecipeForm ctx={ctx} onDone={() => setAdding(false)} />
      ) : (
        <button className="kp-link" onClick={() => setAdding(true)}>
          Add a recipe
        </button>
      )}
    </Section>
  );
}

function RecipeForm({ ctx, item, onDone }: { ctx: Ctx; item?: ShelfItem; onDone: () => void }) {
  const keepApi = useKeep();
  const [title, setTitle] = useState(item?.title ?? "");
  const [from, setFrom] = useState(item?.from ?? "");
  const [body, setBody] = useState(item?.body ?? "");
  return (
    <form
      className="kp-form kp-addbox"
      onSubmit={(e) => {
        e.preventDefault();
        const b = { title, from: from || null, body: body || null };
        void ctx.act(() => (item ? keepApi.editShelf(item.id, b) : keepApi.addShelf({ kind: "recipe", ...b }))).then(onDone);
      }}
    >
      <input className="field" autoFocus placeholder="What it's called" aria-label="Recipe" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
      <input className="field" placeholder="Who it came from" aria-label="Who it came from" value={from} onChange={(e) => setFrom(e.target.value)} maxLength={120} />
      <textarea className="field" rows={8} placeholder="Ingredients, then the method" aria-label="The recipe" value={body} onChange={(e) => setBody(e.target.value)} maxLength={20000} />
      <div className="kp-form-row end">
        <button className="btn sm ghost" type="button" onClick={onDone}>
          Cancel
        </button>
        <button className="btn sm primary" type="submit" disabled={!title.trim()}>
          {item ? "Keep the change" : "Add"}
        </button>
      </div>
    </form>
  );
}

function RecipeSheet({ ctx, item, onGone }: { ctx: Ctx; item: ShelfItem; onGone: () => void }) {
  const keepApi = useKeep();
  const { act, name } = ctx;
  const [editing, setEditing] = useState(false);
  if (editing) return <RecipeForm ctx={ctx} item={item} onDone={() => setEditing(false)} />;
  const c = item.cooked.at(-1);
  return (
    <div className="kp-stack">
      <p className="kp-quiet">
        {item.from ? `From ${item.from}. ` : ""}Added by <Who by={item.created.by} name={name} />, {when(item.created.at, false)}
        {item.was.length > 0 && `; changed ${when(item.was.at(-1)!.at, false)}`}.
      </p>
      {item.body ? <div className="kp-recipe">{item.body}</div> : <p className="kp-quiet">No method written down yet.</p>}
      <div className="kp-form-row">
        <button className="btn sm primary" onClick={() => void act(() => keepApi.cookedShelf(item.id))}>
          Cooked it today
        </button>
        <span className="kp-meta">
          {c ? (
            <>
              {word(item.cooked.length)} {plural(item.cooked.length, "time")}, last {when(c.at, false)} by <Who by={c.by} name={name} />
            </>
          ) : (
            "Not cooked yet"
          )}
        </span>
      </div>
      <div className="kp-form-row">
        <button className="kp-link" onClick={() => setEditing(true)}>
          Change it
        </button>
        <button className="kp-link kp-quiet-link kp-push" onClick={() => void act(() => keepApi.removeShelf(item.id)).then(onGone)}>
          Take it off the Shelf
        </button>
      </div>
    </div>
  );
}

// ───────────────────────── For fun ─────────────────────────

function Fun({ ctx }: { ctx: Ctx }) {
  const keepApi = useKeep();
  const { items, name, act } = ctx;
  const list = items.filter((i) => i.kind === "fun");
  const todo = list.filter((i) => i.state !== "done");
  const done = list.filter((i) => i.state === "done");
  const [fold, setFold] = useState(false);
  const [title, setTitle] = useState("");
  return (
    <Section label="For fun">
      {todo.length ? (
        <ul className="kp-todo">
          {todo.map((i) => (
            <li key={i.id}>
              <button className="kp-tick" role="checkbox" aria-checked={false} aria-label={`${i.title}, done`} onClick={() => void act(() => keepApi.moveShelf(i.id, "done"))} />
              <span className="kp-todo-l">
                {i.title}
                {i.note && <span className="kp-meta"> · {i.note}</span>}
              </span>
              <span className="kp-todo-r">
                <Who by={i.created.by} name={name} />
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="kp-quiet">{done.length ? "All done. Add the next one." : "Nothing on the list yet."}</p>
      )}
      <form
        className="kp-add kp-addbox"
        onSubmit={(e) => {
          e.preventDefault();
          void act(() => keepApi.addShelf({ kind: "fun", title })).then(() => setTitle(""));
        }}
      >
        <input className="field" placeholder="Something for fun" aria-label="Something for fun" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
        <button className="btn sm primary" type="submit" disabled={!title.trim()}>
          Add
        </button>
      </form>
      {done.length > 0 && (
        <>
          <button className="kp-fold" aria-expanded={fold} onClick={() => setFold(!fold)}>
            <span>{word(done.length)} done</span>
            <ChevronDown {...I} size={14} className={`kp-chev ${fold ? "up" : ""}`} />
          </button>
          {fold && (
            <ul className="kp-list kp-folded">
              {done.map((i) => {
                const d = i.moves.at(-1)!;
                return (
                  <li key={i.id}>
                    <span className="kp-t">{when(d.at, false)}</span>
                    <span className="kp-li-main">
                      <span>{i.title}</span>
                      <span className="kp-meta">
                        ticked by <Who by={d.by} name={name} /> at {at(d.at)}
                      </span>
                    </span>
                    <button className="kp-x" aria-label={`Put ${i.title} back on the list`} title="Back on the list" onClick={() => void act(() => keepApi.moveShelf(i.id, "want"))}>
                      <X {...I} />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </Section>
  );
}
