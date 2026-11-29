import fs from "node:fs";
import path from "node:path";
import { KeepStickerStore } from "./keep-stickers.js";
import { Invalid, text } from "./home.js";
import {
  CARE_KINDS, ROUTINE_MARKS, FLOWS, PET_EVENTS, PARTS, STICKER_KINDS, SHELF_KINDS, SHELF_STATES, EMPTY, Changed, type Part, type Side, type ShelfState,
  type Files, type ImportReport, type Bundle,
} from "./keep-types.js";
import {
  zone, mondayOf, isDay, isTime, oneOf, scale, optText, sideOf, careValue, petWeight, COLOUR, pageSvg, isAt, isBy, isStamp, optStamp, listOf, wasList, wasText,
  wasShape, intIn, VALUED, ONE_A_DAY, type Rec, type Check,
} from "./keep-check.js";

// Keep: the records two people keep together, on one machine. A third page beside Home and
// Command, off unless turned on for this machine (Settings › Keep). Its first shelf is the
// Ledger: the care log, routines, the day's doors, a win and a true thing from each of you,
// a tally, standing rules, a cycle, a pet, plain counts, and a weekly question kept sealed
// until Sunday.
//
// Rules it keeps, whoever writes (the page through keep-routes.ts, the agent through
// keep-tools.ts, both calling the same methods here):
//   1. Every record says who and when.
//   2. Nothing is silently overwritten: an edit keeps the old wording with its time, and a
//      removal is a mark, not a delete.
//   3. A read that fails says so. A file that can't be read is never taken as empty, and nothing
//      is written over it.
//   4. Everything goes out as plain files and comes back in (export, import).
//
// Each part lives in its own file under data/keep/, on this machine only. Nothing here is synced
// to another machine, and other machines can't read it (the routes are owner-only).
//
// The store is split by shelf, one layer per file, each adding its methods to the one below:
//   keep-types.ts         the records and views (all re-exported from here)
//   keep-check.ts         days, times, and the checks values and imported records pass
//   keep-base.ts          reading and writing each part's file
//   keep-ledger-care.ts   the Ledger: care and routines
//   keep-ledger.ts        the Ledger: doors, words, tally, rules, cycle, pets, weekly, slips, the day
//   keep-shelf.ts         the Shelf
//   keep-stickers.ts      the Sticker book
//   keep.ts               KeepStore: everything above, plus export and import

export * from "./keep-types.js";
export { zone, localParts, addDays, weekday, mondayOf, greetingPhrases, greets } from "./keep-check.js";

export class KeepStore extends KeepStickerStore {
  // ── Out and back in ──

  bundle(): Bundle {
    const parts: Partial<Files> = {};
    for (const p of PARTS) (parts as Record<Part, unknown>)[p] = structuredClone(this.get(p));
    return { format: "resonant-keep", version: 1, exportedAt: this.now().iso, timeZone: zone(), parts };
  }

  /** Writes one plain JSON file per part, and a short README, into dir. */
  exportTo(dir: string): string[] {
    const b = this.bundle();
    fs.mkdirSync(dir, { recursive: true });
    const written: string[] = [];
    for (const p of PARTS) {
      const file = path.join(dir, `${p}.json`);
      fs.writeFileSync(file, JSON.stringify({ version: 1, ...b.parts[p] }, null, 2));
      written.push(file);
    }
    const readme = path.join(dir, "README.txt");
    fs.writeFileSync(
      readme,
      `Keep, exported ${b.exportedAt} (times are UTC; days are ${b.timeZone}).\nOne file per part of the Ledger: ${PARTS.join(", ")}.\nEach record says who (by: you, or the agent with its session) and when (at).\nRead back in with: npm run keep -- import <this folder>\n`,
    );
    written.push(readme);
    return written;
  }

  /** Reads a folder written by exportTo. */
  static readFolder(dir: string): Bundle {
    const parts: Partial<Files> = {};
    for (const p of PARTS) {
      const file = path.join(dir, `${p}.json`);
      if (fs.existsSync(file)) (parts as Record<Part, unknown>)[p] = JSON.parse(fs.readFileSync(file, "utf8"));
    }
    return { format: "resonant-keep", version: 1, exportedAt: new Date().toISOString(), timeZone: zone(), parts };
  }

  /**
   * Adds every record whose id isn't here yet. A record already here stays as it is: an import
   * never overwrites. Each record that comes in passes the same checks as the write methods
   * (kinds, days, times, lengths, who and when, what it refers to); if any fails, nothing comes
   * in and the problems are listed. A second record for a one-a-day key (a win or true thing per
   * day and side, a cycle day, a live tick per door per day, a want per day and side, a week's
   * question, a period's start) is left out and named in skipped. With check, nothing is written:
   * it says what an import would do.
   */
  importBundle(bundle: unknown, opts: { check?: boolean } = {}): ImportReport[] {
    const b = bundle as Partial<Bundle> | null;
    if (!b || typeof b !== "object" || (b.format !== "resonant-keep" && b.format !== "clod-keep") || !b.parts || typeof b.parts !== "object") throw new Invalid("That isn't a Keep export.");
    const today = this.now().day;
    // What's coming in, list by list; each part here is read fresh (and must be readable).
    const incoming: { part: Part; key: string; list: unknown[] }[] = [];
    for (const p of PARTS) {
      const inc = (b.parts as Record<string, unknown>)[p];
      if (inc === undefined) continue;
      if (!inc || typeof inc !== "object") throw new Invalid(`${p} isn't readable.`);
      this.get(p);
      for (const key of Object.keys(EMPTY[p]())) {
        const list = (inc as Rec)[key];
        if (list === undefined) continue;
        if (!Array.isArray(list)) throw new Invalid(`${p}.${key} must be a list of records.`);
        incoming.push({ part: p, key, list });
      }
    }
    const here = (p: Part, key: string) => (this.get(p) as unknown as Record<string, Rec[]>)[key];
    const idOf = (x: unknown) => (x && typeof x === "object" && typeof (x as Rec).id === "string" ? ((x as Rec).id as string) : null);
    const known = (p: Part, key: string, id: string) =>
      here(p, key).some((x) => x.id === id) || incoming.some((i) => i.part === p && i.key === key && i.list.some((x) => idOf(x) === id));
    const checks = this.importChecks(today, known) as unknown as Record<Part, Record<string, Check>>;

    const problems: string[] = [];
    const plan: { part: Part; key: string; add: Rec[]; kept: number; skipped: ImportReport["skipped"] }[] = [];
    for (const { part, key, list } of incoming) {
      const now = here(part, key);
      const have = new Set(now.map((x) => x.id));
      const inThis = new Set<string>();
      const one = ONE_A_DAY[`${part}.${key}`];
      const taken = new Map<string, "here" | "import">();
      if (one) for (const x of now) if (one.key(x) !== null) taken.set(one.key(x)!, "here");
      let open = part === "cycle" && key === "periods" ? (now.find((x) => !x.removed && !x.end) ?? null) : null;
      const step = { part, key, add: [] as Rec[], kept: 0, skipped: [] as ImportReport["skipped"] };
      plan.push(step);
      list.forEach((raw, i) => {
        const id = idOf(raw);
        if (!id || !id.trim() || id.length > 100) return problems.push(`${part}.${key}[${i}]: a record needs an id (text, up to 100 characters).`);
        if (have.has(id)) return step.kept++;
        if (inThis.has(id)) return step.skipped.push({ list: key, id, why: "the same id is in this import twice; the first came in" });
        inThis.add(id);
        let rec: Rec;
        try {
          rec = checks[part][key](raw as Rec);
        } catch (err) {
          if (err instanceof Invalid) return problems.push(`${part}.${key}[${i}] (id ${id}): ${err.message}`);
          throw err;
        }
        const k = one?.key(rec) ?? null;
        if (k !== null && taken.has(k)) {
          const why =
            taken.get(k) === "here" ? `Keep has ${one!.what(rec)} already, and that one stays` : `this import has ${one!.what(rec)} twice; the first came in`;
          return step.skipped.push({ list: key, id, why });
        }
        if (open && !rec.removed && !rec.end)
          return step.skipped.push({ list: key, id, why: `a period that started ${open.start} hasn't ended yet, so another can't be open too` });
        if (k !== null) taken.set(k, "import");
        if (part === "cycle" && key === "periods" && !rec.removed && !rec.end) open = rec;
        step.add.push(rec);
      });
    }
    const doorsIn = plan.find((s) => s.part === "doors" && s.key === "doors");
    if (doorsIn) {
      const live = here("doors", "doors").filter((d) => !d.retired).length + doorsIn.add.filter((d) => !d.retired).length;
      if (live > 12)
        problems.push(`doors.doors: that would make ${live} doors in use, and twelve is the most a day keeps. Retire some first, or bring them in retired.`);
    }
    if (problems.length) {
      const n = problems.length;
      throw new Invalid(
        `${opts.check ? "Checked only: an import would bring nothing in" : "Nothing was imported"}: ${n} record${n === 1 ? " doesn't" : "s don't"} pass Keep's checks.\n${problems.slice(0, 12).join("\n")}${n > 12 ? `\n…and ${n - 12} more.` : ""}`,
      );
    }

    if (!opts.check) {
      const touched = [...new Set(plan.filter((s) => s.add.length).map((s) => s.part))];
      // Every file still as it was read a moment ago, before any is written: so a change made
      // meanwhile by something else never ends in half an import.
      const moved = touched.filter((p) => this.stampOf(p) !== this.seen.get(p));
      if (moved.length) {
        for (const p of moved) this.load(p);
        throw new Changed(moved[0]);
      }
      for (const s of plan) if (s.add.length) here(s.part, s.key).push(...structuredClone(s.add));
      for (const p of touched) this.save(p);
    }
    return PARTS.filter((p) => plan.some((s) => s.part === p)).map((p) => {
      const steps = plan.filter((s) => s.part === p);
      return {
        part: p,
        added: steps.reduce((a, s) => a + s.add.length, 0),
        kept: steps.reduce((a, s) => a + s.kept, 0),
        skipped: steps.flatMap((s) => s.skipped),
      };
    });
  }

  /** The checks for each list, as the write methods make them. Every list of every part has one. */
  private importChecks(today: string, known: (p: Part, key: string, id: string) => boolean): { [P in Part]: Record<keyof Files[P], Check> } {
    const past = (v: unknown, what: string) => {
      const d = isDay(v, what);
      if (d > today) throw new Invalid(`${what} (${d}) hasn't come yet.`);
      return d;
    };
    const ref = (p: Part, key: string, v: unknown, what: string) => {
      if (typeof v !== "string" || !known(p, key, v)) throw new Invalid(`${what} (${String(v)}) isn't in Keep or in this import.`);
      return v;
    };
    /** Written by its own side: the side it's on is whoever wrote it. */
    const ownSide = (r: Rec, side: unknown, what: string) => {
      const by = isBy(r.by);
      const s = oneOf(["you", "agent"] as const, side, "The side");
      if (s !== sideOf(by))
        throw new Invalid(
          `${what} is written by its own side; this one is on the ${s === "you" ? "your" : "agent's"} side but says ${s === "you" ? "the agent" : "you"} wrote it.`,
        );
      return { by, side: s };
    };
    const word = (a: unknown, side: Side, max: number, what: string) => {
      if (a === undefined || a === null) return null;
      if (typeof a !== "object") throw new Invalid(`${what} must be a record.`);
      const o = a as Rec;
      return { ...o, text: text(o.text, max, what), by: ownSide(o, side, what).by, at: isAt(o.at), was: wasList(o.was, wasText) };
    };
    const twoSides = (v: unknown, what: string) => {
      if (v === undefined || v === null) return { you: null, agent: null };
      if (typeof v !== "object") throw new Invalid(`${what} must be { "you": …, "agent": … }.`);
      return v as Rec;
    };
    const by = (r: Rec) => isBy(r.by);
    const at = (r: Rec) => isAt(r.at);
    return {
      care: {
        entries: (r) => {
          const kind = oneOf(CARE_KINDS, r.kind, "What was logged");
          if (!VALUED.includes(kind) && r.value !== undefined && r.value !== null) throw new Invalid(`A ${kind} entry doesn't carry a number.`);
          return {
            ...r,
            kind,
            day: past(r.day, "The day"),
            time: isTime(r.time, "The time"),
            value: careValue(kind, r.value),
            note: optText(r.note, 400, "The note"),
            label: this.careLabel(kind, r.label),
            edited: optStamp(r.edited, "Its last edit") ?? null,
            was: wasList(r.was, wasShape),
            routineId: r.routineId === undefined || r.routineId === null ? null : ref("routines", "routines", r.routineId, "The routine it ticked"),
            by: by(r),
            at: at(r),
            removed: optStamp(r.removed, "Its removal") ?? null,
          };
        },
      },
      routines: {
        routines: (r) => ({
          ...r,
          ...this.routineShape(r),
          created: isStamp(r.created, "When it was made"),
          was: wasList(r.was, wasShape),
          retired: optStamp(r.retired, "Its retirement") ?? null,
        }),
        marks: (r) => {
          const mark = oneOf(ROUTINE_MARKS, r.mark, "The mark");
          return {
            ...r,
            routineId: ref("routines", "routines", r.routineId, "The routine it marks"),
            day: past(r.day, "The day"),
            mark,
            time: r.time === undefined || r.time === null ? null : isTime(r.time, "The time"),
            note: optText(r.note, 200, mark === "skipped" ? "Why" : "The note"),
            by: by(r),
            at: at(r),
            removed: optStamp(r.removed, "Its removal") ?? null,
          };
        },
      },
      doors: {
        doors: (r) => ({
          ...r,
          label: text(r.label, 60, "The door"),
          order: intIn(r.order, 0, 10_000, "Its place in the day"),
          created: isStamp(r.created, "When it was made"),
          was: wasList(r.was, wasText),
          retired: optStamp(r.retired, "Its retirement") ?? null,
        }),
        ticks: (r) => ({
          ...r,
          doorId: ref("doors", "doors", r.doorId, "The door it ticks"),
          day: isDay(r.day, "The day"),
          time: r.time === undefined || r.time === null ? null : isTime(r.time, "The time"),
          note: optText(r.note, 200, "The line"),
          was: wasList(r.was, (x) => {
            if (x !== null && typeof x !== "string") throw new Invalid("An older line must be text or null.");
            return x;
          }),
          by: by(r),
          at: at(r),
          removed: optStamp(r.removed, "Its removal") ?? null,
        }),
      },
      pairs: {
        words: (r) => {
          const kind = oneOf(["win", "true"] as const, r.kind, "Which one");
          const what = kind === "win" ? "The win" : "The true thing";
          return {
            ...r,
            kind,
            day: past(r.day, "The day"),
            ...ownSide(r, r.side, what),
            text: text(r.text, 600, what),
            at: at(r),
            was: wasList(r.was, wasText),
          };
        },
      },
      tally: {
        owed: (r) => ({
          ...r,
          what: text(r.what, 200, "What's owed"),
          owes: oneOf(["you", "agent"] as const, r.owes, "Who owes"),
          created: isStamp(r.created, "When it was written"),
          was: wasList(r.was, wasText),
          settled:
            r.settled === undefined || r.settled === null
              ? null
              : { ...isStamp(r.settled, "Its settling"), how: text((r.settled as Rec).how, 300, "How it was settled") },
          removed: optStamp(r.removed, "Its removal") ?? null,
        }),
      },
      rules: {
        rules: (r) => ({
          ...r,
          text: text(r.text, 600, "The rule"),
          created: isStamp(r.created, "When it was made"),
          was: wasList(r.was, wasText),
          retired: optStamp(r.retired, "Its retirement") ?? null,
        }),
      },
      cycle: {
        periods: (r) => {
          const start = past(r.start, "The start");
          const end = r.end === undefined || r.end === null ? null : isDay(r.end, "The end");
          if (end && end < start) throw new Invalid("It can't end before it starts.");
          return {
            ...r,
            start,
            end,
            note: optText(r.note, 400, "The note"),
            created: isStamp(r.created, "When it was written"),
            was: wasList(r.was, wasShape),
            removed: optStamp(r.removed, "Its removal") ?? null,
          };
        },
        days: (r) => ({
          ...r,
          day: past(r.day, "The day"),
          flow: r.flow === undefined || r.flow === null ? null : oneOf(FLOWS, r.flow, "Flow"),
          symptoms: [...new Set(listOf(r.symptoms, "Symptoms").map((x) => text(x, 40, "A symptom").toLowerCase()))].slice(0, 12),
          mood: r.mood === undefined || r.mood === null ? null : scale(r.mood, "Mood"),
          energy: r.energy === undefined || r.energy === null ? null : scale(r.energy, "Energy"),
          note: optText(r.note, 400, "The note"),
          by: by(r),
          at: at(r),
          was: wasList(r.was, wasShape),
        }),
      },
      pets: {
        pets: (r) => ({
          ...r,
          ...this.petShape(r),
          created: isStamp(r.created, "When it was added"),
          was: wasList(r.was, wasShape),
          retired: optStamp(r.retired, "Its retirement") ?? null,
        }),
        events: (r) => {
          const kind = oneOf(PET_EVENTS, r.kind, "What happened");
          return {
            ...r,
            petId: ref("pets", "pets", r.petId, "The pet"),
            kind,
            day: isDay(r.day, "The day"),
            note: optText(r.note, 400, "The note"),
            weightKg: petWeight(kind, r.weightKg),
            due: r.due === undefined || r.due === null || r.due === "" ? null : isDay(r.due, "When it's next due"),
            by: by(r),
            at: at(r),
            removed: optStamp(r.removed, "Its removal") ?? null,
          };
        },
      },
      weekly: {
        weeks: (r) => {
          const week = isDay(r.week, "The week");
          if (mondayOf(week) !== week) throw new Invalid(`A week is named by its Monday, and ${week} isn't one.`);
          const answers = twoSides(r.answers, "The answers");
          return {
            ...r,
            week,
            question: text(r.question, 300, "The question"),
            asked: isStamp(r.asked, "When it was asked"),
            was: wasList(r.was, wasText),
            answers: { you: word(answers.you, "you", 2000, "The answer"), agent: word(answers.agent, "agent", 2000, "The answer") },
          };
        },
      },
      today: {
        slips: (r) => ({
          ...r,
          day: isDay(r.day, "The day"),
          time: isTime(r.time, "The time"),
          text: text(r.text, 1000, "The slip"),
          by: by(r),
          at: at(r),
          seen: optStamp(r.seen, "When it was seen") ?? null,
          heart: optStamp(r.heart, "Its heart") ?? null,
          hearts: wasList(r.hearts, (x) => {
            if (typeof x !== "boolean") throw new Invalid("A heart is true or false.");
            return x;
          }),
          ...(r.removed === undefined ? {} : { removed: optStamp(r.removed, "Its removal") }),
        }),
        wants: (r) => ({
          ...r,
          day: isDay(r.day, "The day"),
          ...ownSide(r, r.side, "A want"),
          text: text(r.text, 400, "The want"),
          at: at(r),
          was: wasList(r.was, wasText),
          closed:
            r.closed === undefined || r.closed === null ? null : { ...isStamp(r.closed, "Its closing"), how: text((r.closed as Rec).how, 400, "How it went") },
        }),
      },
      shelf: {
        items: (r) => {
          const kind = oneOf(SHELF_KINDS, r.kind, "What it is");
          let state: ShelfState | null = null;
          if (kind !== "music" && kind !== "recipe") {
            state = oneOf(SHELF_STATES, r.state, "Where it is");
            if (kind === "fun" && state === "on") throw new Invalid("Something for fun is either still to do or done.");
          } else if (r.state !== undefined && r.state !== null) throw new Invalid(`A ${kind} doesn't move between want, on and done.`);
          const thoughts = twoSides(r.thoughts, "What you each thought");
          if ((thoughts.you || thoughts.agent) && !["film", "series", "book"].includes(kind))
            throw new Invalid("Lines on what you thought are for films, series and books.");
          const cooked = listOf(r.cooked, "When it was cooked").map((c) => isStamp(c, "A time it was cooked"));
          if (cooked.length && kind !== "recipe") throw new Invalid("Only a recipe gets cooked.");
          return {
            ...r,
            kind,
            ...this.shelfFields(r, kind),
            state,
            moves: listOf(r.moves, "Its moves").map((m) => ({ ...isStamp(m, "A move"), state: oneOf(SHELF_STATES, (m as Rec).state, "Where it moved") })),
            thoughts: { you: word(thoughts.you, "you", 600, "What you thought"), agent: word(thoughts.agent, "agent", 600, "What you thought") },
            cooked,
            created: isStamp(r.created, "When it was added"),
            was: wasList(r.was, wasShape),
            ...(r.removed === undefined ? {} : { removed: optStamp(r.removed, "Its removal") }),
          };
        },
      },
      stickers: {
        stickers: (r) => {
          const who = by(r);
          const to = oneOf(["you", "agent"] as const, r.to, "Who it's for");
          if (to === sideOf(who)) throw new Invalid("A sticker goes to the other side from whoever gave it.");
          return {
            ...r,
            kind: oneOf(STICKER_KINDS, r.kind, "The sticker"),
            to,
            why: text(r.why, 300, "Why"),
            day: isDay(r.day, "The day"),
            by: who,
            at: at(r),
            ...(r.removed === undefined ? {} : { removed: optStamp(r.removed, "Its removal") }),
          };
        },
        pages: (r) => {
          const fills = r.fills === undefined || r.fills === null ? {} : r.fills;
          if (typeof fills !== "object" || Array.isArray(fills)) throw new Invalid("Its fills must be { shape number: colour }.");
          for (const [k, c] of Object.entries(fills as Rec)) {
            if (!/^\d+$/.test(k) || Number(k) > 5000) throw new Invalid("A filled shape is a number, counted from 0.");
            if (typeof c !== "string" || !COLOUR.test(c)) throw new Invalid("A colour is like #a8c5e0.");
          }
          return {
            ...r,
            title: text(r.title, 120, "The title"),
            note: optText(r.note, 600, "The note"),
            svg: pageSvg(r.svg),
            fills,
            strokes: listOf(r.strokes, "Its fills in order").map((x) => {
              const st = isStamp(x, "A fill");
              const colour = st.colour === null ? null : st.colour;
              if (colour !== null && (typeof colour !== "string" || !COLOUR.test(colour))) throw new Invalid("A colour is like #a8c5e0, or null to clear it.");
              return { ...st, shape: intIn(st.shape, 0, 5000, "The shape"), colour };
            }),
            by: by(r),
            at: at(r),
            ...(r.removed === undefined ? {} : { removed: optStamp(r.removed, "Its removal") }),
          };
        },
      },
    };
  }
}
