import { KeepBase } from "./keep-base.js";
import { Invalid, NotFound, text, type By } from "./home.js";
import {
  CARE_KINDS, ROUTINE_KINDS, type CareKind, type CareShape, type CareEntry, type RoutineShape, type Routine, type RoutineMark, type RoutineStatus,
} from "./keep-types.js";
import { weekday, isDay, isTime, oneOf, optText, careValue, newId, TIME } from "./keep-check.js";

// The Ledger, part one: the care log and routines, and how a routine stands on a day.

export class KeepLedgerCare extends KeepBase {
  // ── Care ──

  /** A kind of your own carries its own label; the named kinds don't. */
  protected careLabel(kind: CareKind, v: unknown): string | null {
    if (kind !== "other") return null;
    if (v === undefined || v === null || (typeof v === "string" && !v.trim())) throw new Invalid('Care of your own kind ("other") needs a label, like "Skincare".');
    return text(v, 40, "The label").replace(/\s+/g, " ");
  }

  logCare(input: { kind: unknown; value?: unknown; note?: unknown; label?: unknown; day?: unknown; time?: unknown; routineId?: string | null }, by: By): CareEntry {
    const f = this.get("care");
    const kind = oneOf(CARE_KINDS, input.kind, "What was logged");
    const n = this.now();
    const value = careValue(kind, input.value);
    const label = this.careLabel(kind, input.label);
    const day = input.day === undefined || input.day === null ? n.day : isDay(input.day, "The day");
    if (day > n.day) throw new Invalid("That day hasn't come yet.");
    const time = input.time === undefined || input.time === null ? (day === n.day ? n.time : "12:00") : isTime(input.time, "The time");
    const entry: CareEntry = { id: newId(), day, time, kind, value, note: optText(input.note, 400, "The note"), label, routineId: input.routineId ?? null, by, at: n.iso, edited: null, was: [], removed: null };
    f.entries.push(entry);
    this.save("care");
    return entry;
  }

  /**
   * Changes an entry's value, note, label, day or time. Its kind stays. When it was first logged
   * (at) never changes; edited says who changed it last and when, and was keeps each older version.
   */
  editCare(id: string, input: { value?: unknown; note?: unknown; label?: unknown; day?: unknown; time?: unknown }, by: By): CareEntry {
    const f = this.get("care");
    const e = f.entries.find((x) => x.id === id && !x.removed);
    if (!e) throw new NotFound("That entry");
    const n = this.now();
    const prev: CareShape = { day: e.day, time: e.time, value: e.value, note: e.note, label: e.label ?? null };
    const next: CareShape = { ...prev };
    if (input.value !== undefined) next.value = careValue(e.kind, input.value);
    if (input.note !== undefined) next.note = optText(input.note, 400, "The note");
    if (input.label !== undefined) next.label = this.careLabel(e.kind, input.label);
    if (input.day !== undefined && input.day !== null) next.day = isDay(input.day, "The day");
    if (input.time !== undefined && input.time !== null) next.time = isTime(input.time, "The time");
    if (next.day > n.day) throw new Invalid("That day hasn't come yet.");
    if (JSON.stringify(next) === JSON.stringify(prev)) return e;
    const last = e.edited ?? { by: e.by, at: e.at };
    e.was = [...(e.was ?? []), { value: prev, by: last.by, at: last.at }];
    Object.assign(e, next);
    e.edited = { by, at: n.iso };
    this.save("care");
    return e;
  }

  /** Marks it removed (who, when). It stays in the file. */
  removeCare(id: string, by: By): CareEntry {
    const f = this.get("care");
    const e = f.entries.find((x) => x.id === id && !x.removed);
    if (!e) throw new NotFound("That entry");
    e.removed = { by, at: this.now().iso };
    this.save("care");
    return e;
  }

  // ── Routines ──

  protected routineShape(input: Partial<Record<keyof RoutineShape, unknown>>, prev?: RoutineShape): RoutineShape {
    const label = input.label !== undefined ? text(input.label, 80, "The routine's name") : prev?.label;
    const none = (v: unknown) => v === null || v === "" || v === "none";
    const kind = input.kind !== undefined ? (none(input.kind) ? null : oneOf(ROUTINE_KINDS, input.kind, "The care kind")) : (prev?.kind ?? null);
    const from = input.from !== undefined ? (none(input.from) ? null : isTime(input.from, "The start")) : (prev?.from ?? null);
    const to = input.to !== undefined ? (none(input.to) ? null : isTime(input.to, "The end")) : (prev?.to ?? null);
    let days = prev?.days ?? [0, 1, 2, 3, 4, 5, 6];
    if (input.days !== undefined) {
      if (!Array.isArray(input.days) || !input.days.length || input.days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw new Invalid("Days are 0 (Sunday) to 6 (Saturday), at least one.");
      days = [...new Set(input.days as number[])].sort();
    }
    if (!label) throw new Invalid("A routine needs a name.");
    if (kind && (!from || !to)) throw new Invalid("A routine about care needs a from and to time: it's done when that care is logged in its window.");
    if (Boolean(from) !== Boolean(to)) throw new Invalid("Give both a from and a to time, or neither (any time that day).");
    if (from && to && from >= to) throw new Invalid("The window must end after it starts, on the same day.");
    return { label, kind, from, to, days };
  }

  addRoutine(input: Partial<Record<keyof RoutineShape, unknown>>, by: By): Routine {
    const f = this.get("routines");
    const r: Routine = { id: newId(), ...this.routineShape(input), created: { by, at: this.now().iso }, was: [], retired: null };
    f.routines.push(r);
    this.save("routines");
    return r;
  }

  editRoutine(id: string, input: Partial<Record<keyof RoutineShape, unknown>>, by: By): Routine {
    const f = this.get("routines");
    const r = f.routines.find((x) => x.id === id && !x.retired);
    if (!r) throw new NotFound("That routine");
    const prev: RoutineShape = { label: r.label, kind: r.kind, from: r.from, to: r.to, days: r.days };
    const next = this.routineShape(input, prev);
    if (JSON.stringify(next) === JSON.stringify(prev)) return r;
    r.was.push({ value: prev, by, at: this.now().iso });
    Object.assign(r, next);
    this.save("routines");
    return r;
  }

  retireRoutine(id: string, by: By): Routine {
    const f = this.get("routines");
    const r = f.routines.find((x) => x.id === id && !x.retired);
    if (!r) throw new NotFound("That routine");
    r.retired = { by, at: this.now().iso };
    this.save("routines");
    return r;
  }

  private liveRoutine(id: string): Routine {
    const r = this.get("routines").routines.find((x) => x.id === id && !x.retired);
    if (!r) throw new NotFound("That routine");
    return r;
  }

  private liveMark(routineId: string, day: string, mark: RoutineMark["mark"]): RoutineMark | undefined {
    return this.get("routines").marks.find((m) => m.routineId === routineId && m.day === day && m.mark === mark && !m.removed);
  }

  /**
   * Done. A care routine logs its care, tied to it; a plain routine gets a tick. Either way it has
   * to be at or after the window opens: care before then isn't this routine (log it on its own).
   * After the window closes it still counts, as done late. A skip for that day is taken back.
   * Ticking something already done that day changes nothing. On a past day with no time given, the
   * time is the window's start (or 12:00 with no window).
   */
  tickRoutine(id: string, input: { day?: unknown; time?: unknown; note?: unknown; value?: unknown }, by: By): CareEntry | RoutineMark {
    const r = this.liveRoutine(id);
    const n = this.now();
    const day = input.day === undefined || input.day === null || input.day === "" ? n.day : isDay(input.day, "The day");
    if (day > n.day) throw new Invalid("That day hasn't come yet.");
    if (!r.days.includes(weekday(day))) throw new Invalid(`${r.label} isn't on that day.`);
    const time = input.time === undefined || input.time === null || input.time === "" ? (day === n.day ? n.time : (r.from ?? "12:00")) : isTime(input.time, "The time");
    if (r.from && time < r.from)
      throw new Invalid(`${r.label} opens at ${r.from}, so ${time} is before it.${r.kind ? ` If it happened, log the ${r.kind === "other" ? "care" : r.kind} on its own.` : ""}`);
    const st = this.statuses([r], day)[0]!;
    if (st.state === "done") {
      if (st.entryId) return this.get("care").entries.find((e) => e.id === st.entryId)!;
      return this.get("routines").marks.find((m) => m.id === st.markId)!;
    }
    const skip = this.liveMark(r.id, day, "skipped");
    if (skip) {
      skip.removed = { by, at: n.iso };
      this.save("routines");
    }
    if (r.kind) return this.logCare({ kind: r.kind, label: r.kind === "other" ? r.label : undefined, value: input.value, note: input.note ?? null, day, time, routineId: r.id }, by);
    const m: RoutineMark = { id: newId(), routineId: r.id, day, mark: "done", time, note: optText(input.note, 200, "The note"), by, at: n.iso, removed: null };
    this.get("routines").marks.push(m);
    this.save("routines");
    return m;
  }

  /** Takes back the day's tick: a plain routine's tick, or the care logged by ticking it. Kept as removed. */
  untickRoutine(id: string, by: By, dayIn?: unknown): number {
    const r = this.liveRoutine(id);
    const n = this.now();
    const day = dayIn === undefined || dayIn === null || dayIn === "" ? n.day : isDay(dayIn, "The day");
    let count = 0;
    if (r.kind) {
      for (const e of this.get("care").entries.filter((x) => x.routineId === r.id && x.day === day && !x.removed)) {
        e.removed = { by, at: n.iso };
        count++;
      }
      if (count) this.save("care");
    } else {
      const m = this.liveMark(r.id, day, "done");
      if (m) {
        m.removed = { by, at: n.iso };
        count = 1;
        this.save("routines");
      }
    }
    return count;
  }

  /**
   * Skips a routine for a day (on=false takes the skip back, kept as removed), with an optional
   * note on why. Something already done can't be skipped. Skipping again changes the note.
   */
  skipRoutine(id: string, on: boolean, input: { day?: unknown; note?: unknown }, by: By): RoutineMark | null {
    const r = this.liveRoutine(id);
    const n = this.now();
    const day = input.day === undefined || input.day === null || input.day === "" ? n.day : isDay(input.day, "The day");
    if (day > n.day) throw new Invalid("That day hasn't come yet.");
    const live = this.liveMark(r.id, day, "skipped");
    if (!on) {
      if (!live) return null;
      live.removed = { by, at: n.iso };
      this.save("routines");
      return null;
    }
    if (!r.days.includes(weekday(day))) throw new Invalid(`${r.label} isn't on that day.`);
    if (this.statuses([r], day)[0]!.state === "done") throw new Invalid(`${r.label} is done already that day. Untick it first.`);
    const note = optText(input.note, 200, "Why");
    if (live) {
      if (live.note === note || input.note === undefined) return live;
      live.removed = { by, at: n.iso };
    }
    const m: RoutineMark = { id: newId(), routineId: r.id, day, mark: "skipped", time: null, note, by, at: n.iso, removed: null };
    this.get("routines").marks.push(m);
    this.save("routines");
    return m;
  }

  /**
   * The day's status for each of these routines, worked out together so that one care entry does
   * one routine. Each routine looks at its own window and its own link only: care linked to it, or
   * unlinked care of its kind (and, for "other", its label). Care linked to another routine, care
   * before the window, and times that aren't HH:MM never count. The care log and marks are read
   * here unless given.
   */
  protected statuses(rs: Routine[], day: string, careIn?: CareEntry[]): RoutineStatus[] {
    const n = this.now();
    const care = (careIn ?? this.get("care").entries.filter((e) => e.day === day && !e.removed)).filter((e) => TIME.test(e.time));
    const marks = this.get("routines").marks.filter((m) => m.day === day && !m.removed);
    const used = new Set<string>();
    const byTime = (a: CareEntry, b: CareEntry) => a.time.localeCompare(b.time) || a.at.localeCompare(b.at);
    const out = new Map<string, RoutineStatus>();
    const done = (r: Routine, time: string, by: By, ids: { entryId?: string; markId?: string }, note: string | null): RoutineStatus => ({
      state: "done",
      time,
      by,
      ...(r.to && time > r.to ? { late: true as const } : {}),
      ...ids,
      note,
    });
    // Linked care and plain ticks first: they belong to their routine.
    for (const r of rs) {
      if (r.kind) {
        const linked = care.filter((e) => e.routineId === r.id && (!r.from || e.time >= r.from)).sort(byTime);
        const hit = linked.find((e) => !r.to || e.time <= r.to) ?? linked[0];
        if (hit) {
          used.add(hit.id);
          out.set(r.id, done(r, hit.time, hit.by, { entryId: hit.id }, hit.note));
        }
      } else {
        const m = marks.find((x) => x.routineId === r.id && x.mark === "done");
        if (m) out.set(r.id, done(r, m.time ?? "00:00", m.by, { markId: m.id }, m.note));
      }
    }
    // Then unlinked care inside a window, earliest routine first, one entry each.
    for (const r of [...rs].sort((a, b) => (a.from ?? "").localeCompare(b.from ?? ""))) {
      if (out.has(r.id) || !r.kind) continue;
      const hit = care
        .filter((e) => !e.routineId && !used.has(e.id) && e.kind === r.kind && (r.kind !== "other" || (e.label ?? "").toLowerCase() === r.label.toLowerCase()) && e.time >= r.from! && e.time <= r.to!)
        .sort(byTime)[0];
      if (hit) {
        used.add(hit.id);
        out.set(r.id, done(r, hit.time, hit.by, { entryId: hit.id }, hit.note));
      }
    }
    return rs.map((r) => {
      const got = out.get(r.id);
      if (got) return got;
      const skip = marks.find((x) => x.routineId === r.id && x.mark === "skipped");
      if (skip) return { state: "skipped", by: skip.by, at: skip.at, note: skip.note, markId: skip.id };
      if (day < n.day) return { state: "missed" };
      if (day > n.day) return r.from ? { state: "later", from: r.from } : { state: "pending", until: null };
      if (!r.from || !r.to) return { state: "pending", until: null };
      if (n.time > r.to) return { state: "missed" };
      if (n.time >= r.from) return { state: "pending", until: r.to };
      return { state: "later", from: r.from };
    });
  }
}
