import { KeepLedger } from "./keep-ledger.js";
import { Invalid, NotFound, text, type By } from "./home.js";
import { SHELF_KINDS, SHELF_STATES, type ShelfKind, type ShelfFields, type ShelfItem } from "./keep-types.js";
import { isDay, oneOf, optText, sideOf, newId } from "./keep-check.js";

// The Shelf: films, series, books, music, recipes and things for fun, enjoyed together.

export class KeepShelfStore extends KeepLedger {
  // ── The Shelf: things enjoyed together ──

  protected shelfFields(input: Record<string, unknown>, kind: ShelfKind, base?: ShelfFields): ShelfFields {
    const pick = <K extends keyof ShelfFields>(k: K, fn: () => ShelfFields[K]): ShelfFields[K] => (input[k] === undefined && base ? base[k] : fn());
    return {
      title: pick("title", () => text(input.title, 200, kind === "music" ? "The song" : "The title")),
      note: pick("note", () => optText(input.note, 600, kind === "music" ? "Why" : "The note")),
      link: pick("link", () => {
        const l = optText(input.link, 500, "The link");
        if (l && !/^https?:\/\//i.test(l)) throw new Invalid("A link starts with http:// or https://.");
        return l;
      }),
      from: pick("from", () => optText(input.from, 120, "Where it came from")),
      body: pick("body", () => optText(input.body, 20_000, "The recipe")),
    };
  }

  addShelf(input: Record<string, unknown>, by: By): ShelfItem {
    const f = this.get("shelf");
    const kind = oneOf(SHELF_KINDS, input.kind, "What it is");
    const n = this.now();
    const fields = this.shelfFields(input, kind);
    const stateful = kind !== "music" && kind !== "recipe";
    const state = stateful ? (input.state === undefined || input.state === null ? "want" : oneOf(SHELF_STATES, input.state, "Where it is")) : null;
    if (kind === "fun" && state === "on") throw new Invalid("Something for fun is either still to do or done.");
    const item: ShelfItem = {
      id: newId(),
      kind,
      ...fields,
      created: { by, at: n.iso },
      was: [],
      state,
      moves: state ? [{ state, by, at: n.iso }] : [],
      thoughts: { you: null, agent: null },
      cooked: [],
    };
    f.items.push(item);
    this.save("shelf");
    return item;
  }

  private shelfItem(id: unknown): ShelfItem {
    const it = this.get("shelf").items.find((x) => x.id === id && !x.removed);
    if (!it) throw new NotFound("There's nothing on the Shelf with that id.");
    return it;
  }

  /** Change the title, note, link, source or recipe. The old version is kept. */
  editShelf(id: unknown, input: Record<string, unknown>, by: By): ShelfItem {
    const it = this.shelfItem(id);
    const next = this.shelfFields(input, it.kind, it);
    const old: ShelfFields = { title: it.title, note: it.note, link: it.link, from: it.from, body: it.body };
    if (JSON.stringify(old) === JSON.stringify(next)) return it;
    // As with routines: the old version, with who changed it and when.
    it.was.push({ value: old, by, at: this.now().iso });
    Object.assign(it, next);
    this.save("shelf");
    return it;
  }

  moveShelf(id: unknown, state: unknown, by: By): ShelfItem {
    const it = this.shelfItem(id);
    if (it.state === null) throw new Invalid(`A ${it.kind} doesn't move between want, on and done.`);
    const to = oneOf(SHELF_STATES, state, "Where it is");
    if (it.kind === "fun" && to === "on") throw new Invalid("Something for fun is either still to do or done.");
    if (it.state === to) return it;
    it.state = to;
    it.moves.push({ state: to, by, at: this.now().iso });
    this.save("shelf");
    return it;
  }

  /** Your own line on a film, series or book, shown beside theirs. */
  thinkShelf(id: unknown, value: unknown, by: By): ShelfItem {
    const it = this.shelfItem(id);
    if (!["film", "series", "book"].includes(it.kind)) throw new Invalid("Lines on what you thought are for films, series and books.");
    const side = sideOf(by);
    const t = text(value, 600, "What you thought");
    const n = this.now();
    const had = it.thoughts[side];
    if (had) {
      if (had.text === t) return it;
      had.was.push({ value: had.text, by: had.by, at: had.at });
      Object.assign(had, { text: t, by, at: n.iso });
    } else it.thoughts[side] = { text: t, by, at: n.iso, was: [] };
    this.save("shelf");
    return it;
  }

  cookedShelf(id: unknown, by: By, dayIn?: unknown): ShelfItem {
    const it = this.shelfItem(id);
    if (it.kind !== "recipe") throw new Invalid("Only a recipe gets cooked.");
    const n = this.now();
    const at = dayIn === undefined || dayIn === null || dayIn === "" ? n.iso : `${isDay(dayIn, "The day")}T12:00:00.000Z`;
    it.cooked.push({ by, at });
    it.cooked.sort((a, b) => a.at.localeCompare(b.at));
    this.save("shelf");
    return it;
  }

  removeShelf(id: unknown, by: By): ShelfItem {
    const it = this.shelfItem(id);
    it.removed = { by, at: this.now().iso };
    this.save("shelf");
    return it;
  }

  /** Everything on the Shelf, newest first. Throws Unreadable if the file can't be read. */
  shelf(): ShelfItem[] {
    return this.get("shelf")
      .items.filter((x) => !x.removed)
      .sort((a, b) => b.created.at.localeCompare(a.created.at));
  }
}
