import { KeepShelfStore } from "./keep-shelf.js";
import { Invalid, NotFound, text, type By } from "./home.js";
import { STICKER_KINDS, type Sticker, type ColouringPage } from "./keep-types.js";
import { oneOf, optText, sideOf, COLOUR, pageSvg, newId } from "./keep-check.js";

// The Sticker book: stickers given with a why, and colouring pages the agent draws.

export class KeepStickerStore extends KeepShelfStore {
  // ── The Sticker book ──

  giveSticker(input: { kind?: unknown; why?: unknown }, by: By): Sticker {
    const f = this.get("stickers");
    const n = this.now();
    const st: Sticker = {
      id: newId(),
      kind: oneOf(STICKER_KINDS, input.kind, "The sticker"),
      to: sideOf(by) === "you" ? "agent" : "you",
      why: text(input.why, 300, "Why"),
      day: n.day,
      by,
      at: n.iso,
    };
    f.stickers.push(st);
    this.save("stickers");
    return st;
  }

  takeBackSticker(id: unknown, by: By): Sticker {
    const st = this.get("stickers").stickers.find((x) => x.id === id && !x.removed);
    if (!st) throw new NotFound("There's no sticker with that id.");
    if (sideOf(st.by) !== sideOf(by)) throw new Invalid("Only whoever gave a sticker can take it back.");
    st.removed = { by, at: this.now().iso };
    this.save("stickers");
    return st;
  }

  drawPage(input: { title?: unknown; note?: unknown; svg?: unknown }, by: By): ColouringPage {
    const f = this.get("stickers");
    const svg = pageSvg(input.svg);
    const n = this.now();
    const page: ColouringPage = { id: newId(), title: text(input.title, 120, "The title"), note: optText(input.note, 600, "The note"), svg, by, at: n.iso, fills: {}, strokes: [] };
    f.pages.push(page);
    this.save("stickers");
    return page;
  }

  /** Colour one shape of a page (or clear it with colour null). Each fill is kept in order. */
  colour(id: unknown, shape: unknown, colour: unknown, by: By): ColouringPage {
    const page = this.get("stickers").pages.find((x) => x.id === id && !x.removed);
    if (!page) throw new NotFound("There's no colouring page with that id.");
    const k = Number(shape);
    if (!Number.isInteger(k) || k < 0 || k > 5000) throw new Invalid("The shape is a number, counted from 0.");
    if (colour !== null && (typeof colour !== "string" || !COLOUR.test(colour))) throw new Invalid("A colour is like #a8c5e0, or null to clear it.");
    const c = colour === null ? null : (colour as string).toLowerCase();
    if ((page.fills[k] ?? null) === c) return page;
    if (c) page.fills[k] = c;
    else delete page.fills[k];
    page.strokes.push({ shape: k, colour: c, by, at: this.now().iso });
    this.save("stickers");
    return page;
  }

  removePage(id: unknown, by: By): ColouringPage {
    const page = this.get("stickers").pages.find((x) => x.id === id && !x.removed);
    if (!page) throw new NotFound("There's no colouring page with that id.");
    page.removed = { by, at: this.now().iso };
    this.save("stickers");
    return page;
  }

  /** The whole Sticker book, newest first. */
  stickerBook(): { stickers: Sticker[]; pages: ColouringPage[] } {
    const f = this.get("stickers");
    return {
      stickers: f.stickers.filter((x) => !x.removed).sort((a, b) => b.at.localeCompare(a.at)),
      pages: f.pages.filter((x) => !x.removed).sort((a, b) => b.at.localeCompare(a.at)),
    };
  }
}
