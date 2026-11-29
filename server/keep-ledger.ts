import { KeepLedgerCare } from "./keep-ledger-care.js";
import { Invalid, NotFound, text, type By } from "./home.js";
import {
  CARE_KINDS, SCALE_KINDS, FLOWS, PET_EVENTS, Unreadable, type Part, type Side, type Door, type DoorTick, type DayWord, type Owed, type Rule, type Period,
  type CycleDayShape, type CycleDay, type PetShape, type Pet, type PetEvent, type Answer, type Week, type Slip, type Want, type PartError, type LedgerDay,
  type TodayView, type CycleView, type PetView, type SealedAnswer, type WeekView, type Counts,
} from "./keep-types.js";
import {
  localParts, addDays, weekday, mondayOf, daysBetween, isDay, isTime, oneOf, scale, optText, sideOf, petWeight, newId, greets, greetingPhrases,
} from "./keep-check.js";

// The Ledger, part two: doors, a win and a true thing, the tally, rules, the cycle, pets, the
// weekly question, slips and wants, and reading a whole day and the counts.

export class KeepLedger extends KeepLedgerCare {
  // ── Doors: the day's rituals ──

  addDoor(label: unknown, by: By): Door {
    const f = this.get("doors");
    const live = f.doors.filter((d) => !d.retired);
    if (live.length >= 12) throw new Invalid("Twelve doors is the most a day keeps.");
    const d: Door = { id: newId(), label: text(label, 60, "The door"), order: Math.max(0, ...live.map((x) => x.order + 1)), created: { by, at: this.now().iso }, was: [], retired: null };
    f.doors.push(d);
    this.save("doors");
    return d;
  }

  renameDoor(id: string, label: unknown, by: By): Door {
    const f = this.get("doors");
    const d = f.doors.find((x) => x.id === id && !x.retired);
    if (!d) throw new NotFound("That door");
    const next = text(label, 60, "The door");
    if (next !== d.label) {
      d.was.push({ value: d.label, by, at: this.now().iso });
      d.label = next;
      this.save("doors");
    }
    return d;
  }

  retireDoor(id: string, by: By): Door {
    const f = this.get("doors");
    const d = f.doors.find((x) => x.id === id && !x.retired);
    if (!d) throw new NotFound("That door");
    d.retired = { by, at: this.now().iso };
    this.save("doors");
    return d;
  }

  /**
   * Ticks a door for the day, or (done=false) takes the tick back, which is kept as removed. A tick
   * can carry one line of words (note), like what was chosen. Ticking a ticked door with a different
   * line changes the line and keeps the old one. time is when it was done (HH:MM, this machine's
   * time); now if left out, or 12:00 on a past day.
   */
  tickDoor(id: string, done: boolean, by: By, dayIn?: unknown, extra: { note?: unknown; time?: unknown } = {}): DoorTick | null {
    const f = this.get("doors");
    if (!f.doors.some((x) => x.id === id && !x.retired)) throw new NotFound("That door");
    const n = this.now();
    const day = dayIn === undefined || dayIn === null || dayIn === "" ? n.day : isDay(dayIn, "The day");
    if (day > n.day) throw new Invalid("That day hasn't come yet.");
    const live = f.ticks.find((t) => t.doorId === id && t.day === day && !t.removed);
    if (done) {
      const note = extra.note === undefined ? undefined : extra.note === null ? null : optText(typeof extra.note === "string" ? extra.note.replace(/\s+/g, " ") : extra.note, 200, "The line");
      if (live) {
        if (note === undefined || note === (live.note ?? null)) return this.withTime(live);
        live.was = [...(live.was ?? []), { value: live.note ?? null, by, at: n.iso }];
        live.note = note;
        this.save("doors");
        return this.withTime(live);
      }
      const time = extra.time === undefined || extra.time === null || extra.time === "" ? (day === n.day ? n.time : "12:00") : isTime(extra.time, "The time");
      const t: DoorTick = { id: newId(), doorId: id, day, time, note: note ?? null, was: [], by, at: n.iso, removed: null };
      f.ticks.push(t);
      this.save("doors");
      return t;
    }
    if (!live) return null;
    live.removed = { by, at: n.iso };
    this.save("doors");
    return null;
  }

  /** A tick with its local time filled in: older ticks only have at (UTC), so it's read from that. */
  private withTime(t: DoorTick): DoorTick {
    if (t.time) return t;
    const p = localParts(new Date(t.at));
    return { ...t, time: p.day === t.day ? p.time : null };
  }

  // ── A win and one true thing ──

  /** Writes your own side (the agent's from a tool, yours from the page). An edit keeps the old words. */
  writeWord(kind: unknown, value: unknown, by: By, dayIn?: unknown): DayWord {
    const f = this.get("pairs");
    const k = oneOf(["win", "true"] as const, kind, "Which one");
    const n = this.now();
    const day = dayIn === undefined || dayIn === null ? n.day : isDay(dayIn, "The day");
    if (day > n.day) throw new Invalid("That day hasn't come yet.");
    const side = sideOf(by);
    const t = text(value, 600, k === "win" ? "The win" : "The true thing");
    const had = f.words.find((w) => w.day === day && w.kind === k && w.side === side);
    if (had) {
      if (had.text === t) return had;
      had.was.push({ value: had.text, by: had.by, at: had.at });
      had.text = t;
      had.by = by;
      had.at = n.iso;
      this.save("pairs");
      return had;
    }
    const w: DayWord = { id: newId(), day, kind: k, side, text: t, by, at: n.iso, was: [] };
    f.words.push(w);
    this.save("pairs");
    return w;
  }

  // ── Tally ──

  addOwed(input: { what: unknown; owes: unknown }, by: By): Owed {
    const f = this.get("tally");
    const o: Owed = { id: newId(), what: text(input.what, 200, "What's owed"), owes: oneOf(["you", "agent"] as const, input.owes, "Who owes"), created: { by, at: this.now().iso }, was: [], settled: null, removed: null };
    f.owed.push(o);
    this.save("tally");
    return o;
  }

  settleOwed(id: string, how: unknown, by: By): Owed {
    const f = this.get("tally");
    const o = f.owed.find((x) => x.id === id && !x.removed);
    if (!o) throw new NotFound("That");
    if (o.settled) throw new Invalid("That's already settled.");
    o.settled = { how: text(how, 300, "How it was settled"), by, at: this.now().iso };
    this.save("tally");
    return o;
  }

  removeOwed(id: string, by: By): Owed {
    const f = this.get("tally");
    const o = f.owed.find((x) => x.id === id && !x.removed);
    if (!o) throw new NotFound("That");
    o.removed = { by, at: this.now().iso };
    this.save("tally");
    return o;
  }

  // ── Rules ──

  addRule(value: unknown, by: By): Rule {
    const f = this.get("rules");
    const r: Rule = { id: newId(), text: text(value, 600, "The rule"), created: { by, at: this.now().iso }, was: [], retired: null };
    f.rules.push(r);
    this.save("rules");
    return r;
  }

  editRule(id: string, value: unknown, by: By): Rule {
    const f = this.get("rules");
    const r = f.rules.find((x) => x.id === id && !x.retired);
    if (!r) throw new NotFound("That rule");
    const t = text(value, 600, "The rule");
    if (t !== r.text) {
      r.was.push({ value: r.text, by, at: this.now().iso });
      r.text = t;
      this.save("rules");
    }
    return r;
  }

  retireRule(id: string, by: By): Rule {
    const f = this.get("rules");
    const r = f.rules.find((x) => x.id === id && !x.retired);
    if (!r) throw new NotFound("That rule");
    r.retired = { by, at: this.now().iso };
    this.save("rules");
    return r;
  }

  // ── Cycle ──

  startPeriod(dayIn: unknown, by: By, noteIn?: unknown): Period {
    const f = this.get("cycle");
    const n = this.now();
    const start = dayIn === undefined || dayIn === null ? n.day : isDay(dayIn, "The start");
    if (start > n.day) throw new Invalid("That day hasn't come yet.");
    const open = f.periods.find((p) => !p.removed && !p.end);
    if (open) throw new Invalid(`A period that started ${open.start} hasn't ended yet. End it first.`);
    if (f.periods.some((p) => !p.removed && p.start === start)) throw new Invalid("One already starts that day.");
    const p: Period = { id: newId(), start, end: null, note: optText(noteIn, 400, "The note"), created: { by, at: n.iso }, was: [], removed: null };
    f.periods.push(p);
    this.save("cycle");
    return p;
  }

  endPeriod(dayIn: unknown, by: By, id?: string): Period {
    const f = this.get("cycle");
    const n = this.now();
    const p = id ? f.periods.find((x) => x.id === id && !x.removed) : f.periods.find((x) => !x.removed && !x.end);
    if (!p) throw new NotFound(id ? "That period" : "A period that hasn't ended");
    const end = dayIn === undefined || dayIn === null ? n.day : isDay(dayIn, "The end");
    if (end < p.start) throw new Invalid("It can't end before it starts.");
    p.was.push({ value: { start: p.start, end: p.end, note: p.note ?? null }, by, at: n.iso });
    p.end = end;
    this.save("cycle");
    return p;
  }

  /** The note on a period's start: the latest period unless an id is given. The old note is kept. */
  notePeriod(noteIn: unknown, by: By, id?: string): Period {
    const f = this.get("cycle");
    const live = f.periods.filter((x) => !x.removed).sort((a, b) => a.start.localeCompare(b.start));
    const p = id ? live.find((x) => x.id === id) : live.at(-1);
    if (!p) throw new NotFound(id ? "That period" : "A period");
    const note = optText(noteIn, 400, "The note");
    if (note === (p.note ?? null)) return p;
    p.was.push({ value: { start: p.start, end: p.end, note: p.note ?? null }, by, at: this.now().iso });
    p.note = note;
    this.save("cycle");
    return p;
  }

  logCycleDay(input: Partial<Record<keyof CycleDayShape | "day", unknown>>, by: By): CycleDay {
    const f = this.get("cycle");
    const n = this.now();
    const day = input.day === undefined || input.day === null ? n.day : isDay(input.day, "The day");
    if (day > n.day) throw new Invalid("That day hasn't come yet.");
    const had = f.days.find((d) => d.day === day);
    const prev: CycleDayShape = had ? { flow: had.flow, symptoms: had.symptoms, mood: had.mood, energy: had.energy, note: had.note } : { flow: null, symptoms: [], mood: null, energy: null, note: null };
    const next: CycleDayShape = { ...prev };
    if (input.flow !== undefined) next.flow = input.flow === null ? null : oneOf(FLOWS, input.flow, "Flow");
    if (input.symptoms !== undefined) {
      if (!Array.isArray(input.symptoms)) throw new Invalid("Symptoms are a list.");
      next.symptoms = [...new Set(input.symptoms.map((s) => text(s, 40, "A symptom").toLowerCase()))].slice(0, 12);
    }
    if (input.mood !== undefined) next.mood = input.mood === null ? null : scale(input.mood, "Mood");
    if (input.energy !== undefined) next.energy = input.energy === null ? null : scale(input.energy, "Energy");
    if (input.note !== undefined) next.note = optText(input.note, 400, "The note");
    if (had) {
      if (JSON.stringify(next) === JSON.stringify(prev)) return had;
      had.was.push({ value: prev, by: had.by, at: had.at });
      Object.assign(had, next, { by, at: n.iso });
      this.save("cycle");
      return had;
    }
    const d: CycleDay = { id: newId(), day, ...next, by, at: n.iso, was: [] };
    f.days.push(d);
    this.save("cycle");
    return d;
  }

  private cycleView(day: string): CycleView {
    const f = this.get("cycle");
    const periods = f.periods.filter((p) => !p.removed && p.start <= day).sort((a, b) => a.start.localeCompare(b.start));
    const current = periods.at(-1) ?? null;
    const starts = periods.map((p) => p.start);
    const gaps = starts
      .slice(1)
      .map((s, i) => daysBetween(starts[i], s))
      .slice(-6);
    let next: CycleView["next"] = null;
    if (current && gaps.length) {
      const avg = Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length);
      next = { from: addDays(current.start, Math.min(...gaps)), to: addDays(current.start, Math.max(...gaps)), around: addDays(current.start, avg), cycles: gaps.length };
    }
    const lengths = periods.filter((p) => p.end).map((p) => daysBetween(p.start, p.end!) + 1).slice(-6);
    return {
      current,
      cycleDay: current ? daysBetween(current.start, day) + 1 : null,
      log: f.days.find((d) => d.day === day) ?? null,
      last: periods.slice(-6).reverse(),
      next,
      periodDays: lengths.length ? Math.round(lengths.reduce((a, b) => a + b, 0) / lengths.length) : null,
    };
  }

  // ── Pets ──

  protected petShape(input: Partial<Record<keyof PetShape, unknown>>, prev?: PetShape): PetShape {
    return {
      name: input.name !== undefined ? text(input.name, 40, "The name") : (prev?.name ?? text(undefined, 40, "The name")),
      kind: input.kind !== undefined ? optText(input.kind, 40, "What kind") : (prev?.kind ?? null),
      born: input.born !== undefined ? (input.born === null || input.born === "" ? null : isDay(input.born, "Born")) : (prev?.born ?? null),
      notes: input.notes !== undefined ? optText(input.notes, 600, "The notes") : (prev?.notes ?? null),
    };
  }

  setPet(id: string | null, input: Partial<Record<keyof PetShape, unknown>>, by: By): Pet {
    const f = this.get("pets");
    const n = this.now();
    if (!id) {
      const p: Pet = { id: newId(), ...this.petShape(input), created: { by, at: n.iso }, was: [], retired: null };
      f.pets.push(p);
      this.save("pets");
      return p;
    }
    const p = f.pets.find((x) => x.id === id && !x.retired);
    if (!p) throw new NotFound("That pet");
    const prev: PetShape = { name: p.name, kind: p.kind, born: p.born, notes: p.notes };
    const next = this.petShape(input, prev);
    if (JSON.stringify(next) !== JSON.stringify(prev)) {
      p.was.push({ value: prev, by, at: n.iso });
      Object.assign(p, next);
      this.save("pets");
    }
    return p;
  }

  addPetEvent(petId: string, input: { kind: unknown; day?: unknown; note?: unknown; weightKg?: unknown; due?: unknown }, by: By): PetEvent {
    const f = this.get("pets");
    if (!f.pets.some((p) => p.id === petId && !p.retired)) throw new NotFound("That pet");
    const n = this.now();
    const kind = oneOf(PET_EVENTS, input.kind, "What happened");
    const weightKg = petWeight(kind, input.weightKg);
    const e: PetEvent = {
      id: newId(),
      petId,
      kind,
      day: input.day === undefined || input.day === null || input.day === "" ? n.day : isDay(input.day, "The day"),
      note: optText(input.note, 400, "The note"),
      weightKg,
      due: input.due === undefined || input.due === null || input.due === "" ? null : isDay(input.due, "When it's next due"),
      by,
      at: n.iso,
      removed: null,
    };
    f.events.push(e);
    this.save("pets");
    return e;
  }

  removePetEvent(id: string, by: By): PetEvent {
    const f = this.get("pets");
    const e = f.events.find((x) => x.id === id && !x.removed);
    if (!e) throw new NotFound("That");
    e.removed = { by, at: this.now().iso };
    this.save("pets");
    return e;
  }

  private petViews(day: string): PetView[] {
    const f = this.get("pets");
    return f.pets
      .filter((p) => !p.retired)
      .map((p) => {
        const evs = f.events.filter((e) => e.petId === p.id && !e.removed).sort((a, b) => b.day.localeCompare(a.day) || b.at.localeCompare(a.at));
        // What's due: the latest of each kind that carries a next date.
        const latest = new Map<string, PetEvent>();
        for (const e of evs) if (!latest.has(e.kind)) latest.set(e.kind, e);
        const due = [...latest.values()].filter((e) => e.due).sort((a, b) => a.due!.localeCompare(b.due!));
        return { ...p, recent: evs.filter((e) => e.day <= day).slice(0, 5), due, weight: evs.find((e) => e.weightKg !== null) ?? null };
      });
  }

  // ── The weekly question ──

  /** The Sunday a week's answers open (00:00, this machine's time zone). */
  static opens(week: string): string {
    return addDays(week, 6);
  }

  ask(question: unknown, by: By, weekIn?: unknown): Week {
    const f = this.get("weekly");
    const n = this.now();
    const week = weekIn === undefined || weekIn === null ? mondayOf(n.day) : mondayOf(isDay(weekIn, "The week"));
    const q = text(question, 300, "The question");
    const had = f.weeks.find((w) => w.week === week);
    if (had) {
      if (had.question === q) return had;
      if (had.answers.you || had.answers.agent) throw new Invalid("Someone has answered this week's question already, so it stays as it is.");
      had.was.push({ value: had.question, by: had.asked.by, at: had.asked.at });
      had.question = q;
      had.asked = { by, at: n.iso };
      this.save("weekly");
      return had;
    }
    const w: Week = { id: newId(), week, question: q, asked: { by, at: n.iso }, was: [], answers: { you: null, agent: null } };
    f.weeks.push(w);
    this.save("weekly");
    return w;
  }

  /** Your own answer to this week's question. Sealed from the other side until Sunday. */
  answer(value: unknown, by: By): Week {
    const f = this.get("weekly");
    const n = this.now();
    const w = f.weeks.find((x) => x.week === mondayOf(n.day));
    if (!w) throw new Invalid("There's no question this week yet.");
    if (n.day >= KeepLedger.opens(w.week)) throw new Invalid("It's Sunday: this week's answers are open, so they stay as written.");
    const side = sideOf(by);
    const t = text(value, 2000, "The answer");
    const had = w.answers[side];
    if (had) {
      if (had.text === t) return w;
      had.was.push({ value: had.text, by: had.by, at: had.at });
      Object.assign(had, { text: t, by, at: n.iso });
    } else w.answers[side] = { text: t, by, at: n.iso, was: [] };
    this.save("weekly");
    return w;
  }

  private weekView(day: string, viewer: Side): WeekView {
    const f = this.get("weekly");
    const today = this.now().day;
    const week = mondayOf(day);
    const opens = KeepLedger.opens(week);
    const open = today >= opens;
    const w = f.weeks.find((x) => x.week === week) ?? null;
    const seal = (a: Answer | null, side: Side): Answer | SealedAnswer | null => (!a ? null : open || side === viewer ? a : { sealed: true, at: a.at, by: a.by });
    return {
      week,
      opens,
      open,
      question: w ? { ...w, answers: { you: null, agent: null } } : null,
      you: seal(w?.answers.you ?? null, "you"),
      agent: seal(w?.answers.agent ?? null, "agent"),
      // Past weeks are open by now.
      past: f.weeks.filter((x) => x.week < week && KeepLedger.opens(x.week) <= today).sort((a, b) => b.week.localeCompare(a.week)),
    };
  }

  // ── Slips and wants ──

  leaveSlip(value: unknown, by: By): Slip {
    const f = this.get("today");
    const n = this.now();
    const s: Slip = { id: newId(), day: n.day, time: n.time, text: text(value, 1000, "The slip"), by, at: n.iso, seen: null, heart: null, hearts: [] };
    f.slips.push(s);
    this.save("today");
    return s;
  }

  private slipFor(id: unknown, by: By): Slip {
    const s = this.get("today").slips.find((x) => x.id === id && !x.removed);
    if (!s) throw new NotFound("There's no slip with that id.");
    if (sideOf(s.by) === sideOf(by)) throw new Invalid("That slip is one you left; only the other side can see or heart it.");
    return s;
  }

  seeSlip(id: unknown, by: By): Slip {
    const s = this.slipFor(id, by);
    if (s.seen) return s;
    s.seen = { by, at: this.now().iso };
    this.save("today");
    return s;
  }

  heartSlip(id: unknown, on: boolean, by: By): Slip {
    const s = this.slipFor(id, by);
    if (Boolean(s.heart) === on) return s;
    const n = this.now();
    s.hearts.push({ value: on, by, at: n.iso });
    s.heart = on ? { by, at: n.iso } : null;
    if (!s.seen) s.seen = { by, at: n.iso };
    this.save("today");
    return s;
  }

  removeSlip(id: unknown, by: By): Slip {
    const s = this.get("today").slips.find((x) => x.id === id && !x.removed);
    if (!s) throw new NotFound("There's no slip with that id.");
    if (sideOf(s.by) !== sideOf(by)) throw new Invalid("Only whoever left a slip can take it back.");
    s.removed = { by, at: this.now().iso };
    this.save("today");
    return s;
  }

  /** Your own want for the day. Changing it keeps the old wording; a closed want stays as it is. */
  setWant(value: unknown, by: By, dayIn?: unknown): Want {
    const f = this.get("today");
    const n = this.now();
    const day = dayIn === undefined || dayIn === null || dayIn === "" ? n.day : isDay(dayIn, "The day");
    const side = sideOf(by);
    const t = text(value, 400, "The want");
    const had = f.wants.find((w) => w.day === day && w.side === side);
    if (had) {
      if (had.closed) throw new Invalid("That want is closed already, so it stays as written.");
      if (had.text === t) return had;
      had.was.push({ value: had.text, by: had.by, at: had.at });
      Object.assign(had, { text: t, by, at: n.iso });
    } else f.wants.push({ id: newId(), day, side, text: t, by, at: n.iso, was: [], closed: null });
    this.save("today");
    return f.wants.find((w) => w.day === day && w.side === side)!;
  }

  /** Closes a want with a line on how it went. Either side can close either want; it says who. */
  closeWant(whose: unknown, how: unknown, by: By, dayIn?: unknown): Want {
    const f = this.get("today");
    const n = this.now();
    const day = dayIn === undefined || dayIn === null || dayIn === "" ? n.day : isDay(dayIn, "The day");
    const side = oneOf(["you", "agent"] as const, whose, "Whose want");
    const w = f.wants.find((x) => x.day === day && x.side === side);
    if (!w) throw new NotFound("There's no want for that day yet.");
    if (w.closed) throw new Invalid("That want is closed already.");
    w.closed = { by, at: n.iso, how: text(how, 400, "How it went") };
    this.save("today");
    return w;
  }

  private todayView(day: string, viewer: Side): TodayView {
    const f = this.get("today");
    const today = this.now().day;
    const eve = addDays(day, -1);
    const inSpan = (s: Slip) => s.day === day || (s.day === eve && s.time >= "18:00");
    const live = f.slips.filter((s) => !s.removed).sort((a, b) => a.at.localeCompare(b.at));
    const mine = (s: Slip) => sideOf(s.by) === viewer;
    return {
      slips: live.filter((s) => !mine(s) && (inSpan(s) || (day === today && !s.seen && s.day <= day))),
      left: live.filter((s) => mine(s) && inSpan(s)),
      want: { you: f.wants.find((w) => w.day === day && w.side === "you") ?? null, agent: f.wants.find((w) => w.day === day && w.side === "agent") ?? null },
    };
  }

  // ── Greetings that tick a door ──

  /** Sets the words that tick a door when the person's message starts with them. Empty turns it off. */
  setDoorGreeting(id: string, phrase: unknown, by: By): Door {
    const f = this.get("doors");
    const d = f.doors.find((x) => x.id === id && !x.retired);
    if (!d) throw new NotFound("That door");
    const next = optText(phrase, 120, "The greeting");
    if (next !== null && !greetingPhrases(next).length) throw new Invalid("The greeting needs a word or two.");
    const prev = d.greeting ?? null;
    if (next === prev) return d;
    (d.greetingWas ??= []).push({ value: prev, by, at: this.now().iso });
    d.greeting = next;
    this.save("doors");
    return d;
  }

  /**
   * The person's message, checked against each door's greeting: a door whose greeting it starts
   * with is ticked for today, by them, unless it already is. Returns the doors it ticked.
   */
  greet(message: string, by: By): Door[] {
    const f = this.get("doors");
    const day = this.today();
    const hits = f.doors.filter((d) => !d.retired && d.greeting && greets(d.greeting, message) && !f.ticks.some((t) => t.doorId === d.id && t.day === day && !t.removed));
    for (const d of hits) this.tickDoor(d.id, true, by);
    return hits;
  }

  // ── Reading ──

  /** A day as one side sees it. Each part either comes back whole or is named in errors. */
  day(dayIn: unknown, viewer: Side): LedgerDay {
    const n = this.now();
    const day = dayIn === undefined || dayIn === null || dayIn === "" ? n.day : isDay(dayIn, "The day");
    const errors: PartError[] = [];
    const part = <T>(p: Part, fn: () => T): T | null => {
      try {
        return fn();
      } catch (err) {
        if (err instanceof Unreadable) {
          errors.push({ part: p, error: err.message });
          return null;
        }
        throw err;
      }
    };
    const care = part("care", () => this.get("care").entries.filter((e) => e.day === day && !e.removed).sort((a, b) => a.time.localeCompare(b.time) || a.at.localeCompare(b.at)));
    const routines = part("routines", () => {
      const list = this.get("routines").routines.filter((r) => !r.retired && r.days.includes(weekday(day)) && r.created.at.slice(0, 10) <= day);
      // Status needs the care log; without it, say so rather than call everything missed.
      if (care === null) throw new Unreadable("care", "needed to work out which routines are done");
      // Routines with a window by when it opens; plain ones with no window after them.
      const sorted = list.sort((a, b) => (a.from ?? "99").localeCompare(b.from ?? "99") || a.created.at.localeCompare(b.created.at));
      const st = this.statuses(sorted, day, care);
      return sorted.map((r, i) => ({ ...r, status: st[i]! }));
    });
    const doors = part("doors", () => {
      const f = this.get("doors");
      return f.doors
        .filter((d) => !d.retired)
        .sort((a, b) => a.order - b.order)
        .map((d) => {
          const t = f.ticks.find((x) => x.doorId === d.id && x.day === day && !x.removed);
          return { ...d, tick: t ? this.withTime(t) : null };
        });
    });
    const pairs = part("pairs", () => {
      const w = this.get("pairs").words.filter((x) => x.day === day);
      const pick = (kind: "win" | "true", side: Side) => w.find((x) => x.kind === kind && x.side === side) ?? null;
      return { win: { you: pick("win", "you"), agent: pick("win", "agent") }, true: { you: pick("true", "you"), agent: pick("true", "agent") } };
    });
    const tally = part("tally", () => {
      const live = this.get("tally").owed.filter((o) => !o.removed);
      return {
        open: live.filter((o) => !o.settled).sort((a, b) => a.created.at.localeCompare(b.created.at)),
        settled: live.filter((o) => o.settled).sort((a, b) => b.settled!.at.localeCompare(a.settled!.at)).slice(0, 10),
      };
    });
    const rules = part("rules", () => this.get("rules").rules.filter((r) => !r.retired));
    const cycle = part("cycle", () => this.cycleView(day));
    const pets = part("pets", () => this.petViews(day));
    const weekly = part("weekly", () => this.weekView(day, viewer));
    const strip = part("today", () => this.todayView(day, viewer));
    return { day, today: n.day, now: n.time, care, routines, doors, pairs, tally, rules, cycle, pets, weekly, strip, errors };
  }

  /** Plain counts for the days up to and including `to`. No scores. */
  counts(days: number, toIn?: unknown): Counts {
    const n = this.now();
    const to = toIn === undefined || toIn === null || toIn === "" ? n.day : isDay(toIn, "The day");
    const from = addDays(to, -(days - 1));
    const list = Array.from({ length: days }, (_, i) => addDays(from, i));
    const care = this.get("care").entries.filter((e) => !e.removed && e.day >= from && e.day <= to);
    const out = {} as Counts["care"];
    for (const k of CARE_KINDS) {
      const es = care.filter((e) => e.kind === k);
      out[k] = { entries: es.length, days: new Set(es.map((e) => e.day)).size, total: k === "water" ? es.reduce((a, e) => a + (e.value ?? 1), 0) : null };
    }
    const scales = {} as Counts["scales"];
    for (const k of SCALE_KINDS)
      scales[k] = list.map((d) => {
        const es = care.filter((e) => e.kind === k && e.day === d).sort((a, b) => a.time.localeCompare(b.time));
        return es.at(-1)?.value ?? null;
      });
    const custom = new Map<string, { label: string; entries: number; days: Set<string> }>();
    for (const e of care.filter((x) => x.kind === "other")) {
      const label = e.label ?? "other";
      const c = custom.get(label.toLowerCase()) ?? { label, entries: 0, days: new Set<string>() };
      c.entries++;
      c.days.add(e.day);
      custom.set(label.toLowerCase(), c);
    }
    const rc = { done: 0, late: 0, skipped: 0, missed: 0 };
    const routines = this.get("routines").routines;
    for (const d of list) {
      const dayCare = care.filter((e) => e.day === d);
      const on = routines.filter((r) => r.days.includes(weekday(d)) && r.created.at.slice(0, 10) <= d && !(r.retired && r.retired.at.slice(0, 10) < d));
      for (const s of this.statuses(on, d, dayCare)) {
        if (s.state === "done") rc[s.late ? "late" : "done"]++;
        else if (s.state === "skipped" || s.state === "missed") rc[s.state]++;
      }
    }
    const doors = this.get("doors");
    const ticked = doors.ticks.filter((t) => !t.removed && t.day >= from && t.day <= to).length;
    const live = doors.doors.filter((d) => !d.retired).length;
    return {
      from,
      to,
      days,
      care: out,
      scales,
      strip: list.map((d) => ({ day: d, kinds: [...new Set(care.filter((e) => e.day === d).map((e) => e.kind))] })),
      custom: [...custom.values()].sort((a, b) => b.entries - a.entries).map((c) => ({ label: c.label, entries: c.entries, days: c.days.size })),
      routines: rc,
      doors: { ticked, of: live * days },
    };
  }
}
