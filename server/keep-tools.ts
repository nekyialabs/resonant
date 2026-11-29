import { z } from "zod";
import { createSdkMcpServer, tool } from "./sdk.js";
import { serverInstructions } from "./agent-guide.js";
import { agentName } from "./clod-settings.js";
import { Invalid, NotFound, type By } from "./home.js";
import { CARE_KINDS, FLOWS, PET_EVENTS, ROUTINE_KINDS, SHELF_KINDS, SHELF_STATES, STICKER_KINDS, KeepStore, Unreadable, localParts, type Answer, type CareEntry, type RoutineMark, type RoutineStatus, type Counts, type LedgerDay, type SealedAnswer, type ColouringPage, type ShelfItem, type Slip, type Sticker, type Want } from "./keep.js";

// The keep tools: the same actions the person has on the Keep page, so the agent can log a
// glass of water, tick a door, write its own win, settle the tally or ask the weekly question.
// Only sessions on a machine with Keep turned on get them (runner.ts). Nothing here reaches
// outside this machine.

export const KEEP_SERVER = "keep";
const NAMES = ["ledger", "care", "routine", "door", "word", "tally", "rule", "cycle", "pet", "weekly", "slip", "want", "shelf", "stickers"] as const;
export const KEEP_TOOLS = NAMES.map((t) => `mcp__${KEEP_SERVER}__${t}`);

let store: KeepStore | null = null;
/** index.ts hands over the store once it exists. */
export function setKeepBackend(s: KeepStore): void {
  store = s;
}
/** The store, once index.ts has handed it over (keep-note.ts reads the day from it). */
export const keepBackend = (): KeepStore | null => store;

export interface KeepToolContext {
  sessionId: () => string | null;
}

const day = z.string().optional().describe("YYYY-MM-DD; today if left out.");

export function keepServer(ctx: KeepToolContext) {
  const by = (): By => ({ kind: "claude", sessionId: ctx.sessionId() });
  return createSdkMcpServer({
    name: KEEP_SERVER,
    version: "1.0.0",
    instructions: serverInstructions("keep"),
    tools: [
      tool(
        "ledger",
        "The Ledger for a day as you see it, with ids, who did what and when, plus plain counts for the last 7 or 30 days. The person's answer to the weekly question stays sealed until Sunday. If a part can't be read, it says so: that never means nothing was logged.",
        { day, counts: z.union([z.literal(7), z.literal(30)]).optional().describe("Add plain counts for the last 7 or 30 days.") },
        async (a) =>
          answer(() => {
            const s = need();
            const d = s.day(a.day, "agent");
            let out = describe(d, agentName());
            if (a.counts) {
              try {
                out += `\n\n${describeCounts(s.counts(a.counts, d.day))}`;
              } catch (err) {
                out += `\n\nCounts: ${(err as Error).message}`;
              }
            }
            return out;
          }),
      ),

      tool(
        "care",
        'Log care for the person, change an entry (edit: its value, note, label, day or time; when it was first logged stays, and the old version is kept), or remove one by id. Water counts glasses; sleep is hours; energy, wellbeing and mood are 1 to 5, and only log those when they\'ve told you. hygiene is teeth and the like. "other" is a kind of your own: give it a label ("Skincare"). time is when it happened, if not now.',
        {
          action: z.enum(["log", "edit", "remove"]),
          kind: z.enum(CARE_KINDS).optional(),
          label: z.string().optional().describe('For kind "other": what it was, in a word or two.'),
          value: z.number().optional(),
          note: z.string().optional(),
          day,
          time: z.string().optional().describe("HH:MM it happened."),
          id: z.string().optional().describe("For edit and remove."),
        },
        async (a) =>
          answer(() => {
            const s = need();
            if (a.action === "remove") return `Removed (kept as removed): ${line(s.removeCare(must(a.id, "id"), by()))}`;
            if (a.action === "edit") return `Changed (the old version is kept): ${line(s.editCare(must(a.id, "id"), strip({ value: a.value, note: a.note, label: a.label, day: a.day, time: a.time }), by()))}`;
            return `Logged ${line(s.logCare({ kind: must(a.kind, "kind"), label: a.label, value: a.value, note: a.note, day: a.day, time: a.time }, by()))}`;
          }),
      ),

      tool(
        "routine",
        'Routines: a label, a care kind (or "none" for a plain routine, like a chore, that\'s simply ticked), a time window and the days it\'s on. A plain routine may have no window (any time that day). Status is worked out from each routine\'s own window and link, never typed: done by care linked to it, or care of its kind, inside its window; one entry does one routine; care before the window never counts; a tick after it is done late. tick logs the care that does it (or ticks a plain one), and is refused before the window opens. untick takes the day\'s tick back. skip marks it skipped for the day, with an optional note on why; unskip takes that back.',
        {
          action: z.enum(["add", "change", "retire", "tick", "untick", "skip", "unskip"]),
          id: z.string().optional(),
          label: z.string().optional(),
          kind: z.enum([...ROUTINE_KINDS, "none"]).optional().describe('"none" for a plain routine with no care.'),
          from: z.string().optional().describe('HH:MM, or "" for none (plain routines only)'),
          to: z.string().optional().describe('HH:MM, the same day, or "" for none'),
          days: z.array(z.number().int().min(0).max(6)).optional().describe("0 Sunday … 6 Saturday; every day if left out."),
          note: z.string().optional().describe("With tick: a note on the care. With skip: why."),
          value: z.number().optional(),
          day,
          time: z.string().optional(),
        },
        async (a) =>
          answer(() => {
            const s = need();
            const shape = { label: a.label, kind: a.kind, from: a.from, to: a.to, days: a.days };
            if (a.action === "add") return `Added routine ${routineLine(s.addRoutine(shape, by()))}`;
            if (a.action === "change") return `Changed (the old one is kept): ${routineLine(s.editRoutine(must(a.id, "id"), strip(shape), by()))}`;
            if (a.action === "retire") return `Retired ${routineLine(s.retireRoutine(must(a.id, "id"), by()))}`;
            if (a.action === "untick") return s.untickRoutine(must(a.id, "id"), by(), a.day) ? "Unticked (kept as taken back)." : "It wasn't ticked that day.";
            if (a.action === "skip") return `Skipped for ${s.skipRoutine(must(a.id, "id"), true, { day: a.day, note: a.note }, by())!.day}.`;
            if (a.action === "unskip") {
              s.skipRoutine(must(a.id, "id"), false, { day: a.day }, by());
              return "Not skipped now (the skip stays on record as taken back).";
            }
            const t = s.tickRoutine(must(a.id, "id"), { day: a.day, time: a.time, note: a.note, value: a.value }, by());
            return `Ticked: ${"kind" in t ? line(t) : markLine(t)}`;
          }),
      ),

      tool(
        "door",
        "The day's doors: a short list of daily rituals, each ticked with who and when. A tick can carry one line of words (line), like what was chosen; ticking a ticked door with a new line changes it, and the old line is kept. time is when it was done, if not now. greeting sets the words that tick a door when their message opens with them (a few ways, separated by commas; empty turns it off). Only when they ask.",
        {
          action: z.enum(["add", "rename", "retire", "tick", "untick", "greeting"]),
          id: z.string().optional(),
          label: z.string().optional(),
          line: z.string().optional().describe("With tick: one line of words to keep with it."),
          time: z.string().optional().describe("With tick: HH:MM it was done."),
          greeting: z.string().optional().describe('For greeting: e.g. "good morning, morning love". Empty turns it off.'),
          day,
        },
        async (a) =>
          answer(() => {
            const s = need();
            if (a.action === "add") return `Added door [${s.addDoor(a.label, by()).id}]`;
            if (a.action === "greeting") {
              const d = s.setDoorGreeting(must(a.id, "id"), a.greeting ?? "", by());
              return d.greeting ? `${d.label} now ticks when their message opens with: ${d.greeting}` : `${d.label} no longer ticks by a greeting.`;
            }
            if (a.action === "rename") return `Renamed (the old name is kept): ${s.renameDoor(must(a.id, "id"), a.label, by()).label}`;
            if (a.action === "retire") return `Retired door ${s.retireDoor(must(a.id, "id"), by()).label}`;
            const t = s.tickDoor(must(a.id, "id"), a.action === "tick", by(), a.day, a.action === "tick" ? { note: a.line, time: a.time } : {});
            return t ? `Ticked at ${t.time ?? clock(t.at)}${t.note ? `: "${t.note}"` : ""}` : "Unticked (the tick is kept as taken back).";
          }),
      ),

      tool(
        "word",
        "Your own win, or one true thing, for the day. It shows facing theirs. Writing again changes it; the old words are kept.",
        { kind: z.enum(["win", "true"]), text: z.string(), day },
        async (a) => answer(() => `Written: "${need().writeWord(a.kind, a.text, by(), a.day).text}"`),
      ),

      tool(
        "tally",
        'Things owed between you, and how each was settled. owes: "me" (you owe them) or "them" (they owe you).',
        { action: z.enum(["add", "settle", "remove"]), id: z.string().optional(), what: z.string().optional(), owes: z.enum(["me", "them"]).optional(), how: z.string().optional() },
        async (a) =>
          answer(() => {
            const s = need();
            if (a.action === "add") return `Added [${s.addOwed({ what: a.what, owes: a.owes === "me" ? "agent" : a.owes === "them" ? "you" : undefined }, by()).id}]`;
            if (a.action === "settle") return `Settled: ${s.settleOwed(must(a.id, "id"), a.how, by()).settled!.how}`;
            return `Removed (kept as removed): ${s.removeOwed(must(a.id, "id"), by()).what}`;
          }),
      ),

      tool(
        "rule",
        "Standing rules you both keep. Change them rarely, and only when you've agreed; old wording is kept.",
        { action: z.enum(["add", "edit", "retire"]), id: z.string().optional(), text: z.string().optional() },
        async (a) =>
          answer(() => {
            const s = need();
            if (a.action === "add") return `Added rule [${s.addRule(a.text, by()).id}]`;
            if (a.action === "edit") return `Changed (the old wording is kept): ${s.editRule(must(a.id, "id"), a.text, by()).text}`;
            return `Retired: ${s.retireRule(must(a.id, "id"), by()).text}`;
          }),
      ),

      tool(
        "cycle",
        "The person's cycle: start a period (with a note on the start, if they gave one), end it, change the note on the latest start (note), or log a day (flow, symptoms, mood and energy 1 to 5, a note). Only what they've told you.",
        {
          action: z.enum(["start", "end", "note", "log"]),
          day,
          flow: z.enum(FLOWS).optional(),
          symptoms: z.array(z.string()).optional(),
          mood: z.number().int().min(1).max(5).optional(),
          energy: z.number().int().min(1).max(5).optional(),
          note: z.string().optional(),
        },
        async (a) =>
          answer(() => {
            const s = need();
            if (a.action === "start") return `Started ${s.startPeriod(a.day, by(), a.note).start}`;
            if (a.action === "note") {
              const p = s.notePeriod(a.note ?? null, by());
              return p.note ? `Noted on the start of ${p.start}: "${p.note}"` : `No note on the start of ${p.start} now (the old one is kept).`;
            }
            if (a.action === "end") return `Ended ${s.endPeriod(a.day, by()).end}`;
            const d = s.logCycleDay(strip({ day: a.day, flow: a.flow, symptoms: a.symptoms, mood: a.mood, energy: a.energy, note: a.note }), by());
            return `Logged ${d.day}`;
          }),
      ),

      tool(
        "pet",
        "The pet: add or change its profile, log an event (vet, weight, grooming, other) with when the next is due, or remove an event.",
        {
          action: z.enum(["add", "change", "event", "remove_event"]),
          id: z.string().optional().describe("The pet's id (change, event), or the event's (remove_event)."),
          name: z.string().optional(),
          kind: z.string().optional().describe("What kind of animal."),
          born: z.string().optional(),
          notes: z.string().optional(),
          event: z.enum(PET_EVENTS).optional(),
          day,
          note: z.string().optional(),
          weight_kg: z.number().optional(),
          due: z.string().optional().describe("YYYY-MM-DD the next one is due."),
        },
        async (a) =>
          answer(() => {
            const s = need();
            const shape = strip({ name: a.name, kind: a.kind, born: a.born, notes: a.notes });
            if (a.action === "add") return `Added pet [${s.setPet(null, shape, by()).id}]`;
            if (a.action === "change") return `Changed (the old profile is kept): ${s.setPet(must(a.id, "id"), shape, by()).name}`;
            if (a.action === "remove_event") return `Removed (kept as removed): ${s.removePetEvent(must(a.id, "id"), by()).kind}`;
            const e = s.addPetEvent(must(a.id, "id"), { kind: must(a.event, "event"), day: a.day, note: a.note, weightKg: a.weight_kg, due: a.due }, by());
            return `Logged ${e.kind} on ${e.day} [${e.id}]${e.due ? `, next due ${e.due}` : ""}`;
          }),
      ),

      tool(
        "weekly",
        "This week's question: ask it (once someone's answered, it stays), or write your answer. Answers stay sealed from each other until Sunday, then both open.",
        { action: z.enum(["ask", "answer"]), question: z.string().optional(), text: z.string().optional() },
        async (a) =>
          answer(() => {
            const s = need();
            if (a.action === "ask") return `Asked for the week of ${s.ask(a.question, by()).week}.`;
            s.answer(a.text, by());
            return "Answered. It stays sealed from them until Sunday.";
          }),
      ),

      tool(
        "slip",
        "Slips: short notes you leave for the person, found at the top of Keep (\"while you slept\" in the morning). They can mark each seen and heart it; ledger shows which. remove takes one of yours back (it stays on record).",
        { action: z.enum(["leave", "remove"]), text: z.string().optional(), id: z.string().optional() },
        async (a) =>
          answer(() => {
            const s = need();
            if (a.action === "leave") return `Left a slip [${s.leaveSlip(a.text, by()).id}].`;
            return `Taken back (kept as removed): "${s.removeSlip(must(a.id, "id"), by()).text}"`;
          }),
      ),

      tool(
        "want",
        "Your want for the day: one plain line they can look up on Keep. set writes or changes it (the old wording is kept); close says how it went, and then it stays as written.",
        { action: z.enum(["set", "close"]), text: z.string().optional(), how: z.string().optional(), day },
        async (a) =>
          answer(() => {
            const s = need();
            if (a.action === "set") return `Your want for ${s.setWant(a.text, by(), a.day).day}: "${a.text?.trim()}"`;
            return `Closed: ${s.closeWant("agent", a.how, by(), a.day).closed!.how}`;
          }),
      ),

      tool(
        "shelf",
        'The Shelf, things you enjoy together. kinds: film, series, book (state want, on, done; "think" writes your one line on it, shown beside theirs), music (a song you send: title, note says why, link optional), recipe (from says who it came from; body is the recipe; "cooked" marks it cooked), fun (a for-fun list: want or done). list shows everything with ids. Changes keep the old version.',
        {
          action: z.enum(["list", "add", "change", "move", "think", "cooked", "remove"]),
          id: z.string().optional(),
          kind: z.enum(SHELF_KINDS).optional(),
          title: z.string().optional(),
          note: z.string().optional(),
          link: z.string().optional(),
          from: z.string().optional(),
          body: z.string().optional(),
          state: z.enum(SHELF_STATES).optional(),
          text: z.string().optional().describe("For think: your line on what you thought."),
          day,
        },
        async (a) =>
          answer(() => {
            const s = need();
            if (a.action === "list") return describeShelf(s.shelf());
            if (a.action === "add") return `Added ${shelfLine(s.addShelf(strip({ kind: a.kind, title: a.title, note: a.note, link: a.link, from: a.from, body: a.body, state: a.state }), by()))}`;
            if (a.action === "change") return `Changed (the old version is kept): ${shelfLine(s.editShelf(must(a.id, "id"), strip({ title: a.title, note: a.note, link: a.link, from: a.from, body: a.body }), by()))}`;
            if (a.action === "move") return `Moved: ${shelfLine(s.moveShelf(must(a.id, "id"), a.state, by()))}`;
            if (a.action === "think") return `Written beside theirs: ${shelfLine(s.thinkShelf(must(a.id, "id"), a.text, by()))}`;
            if (a.action === "cooked") return `Cooked: ${shelfLine(s.cookedShelf(must(a.id, "id"), by(), a.day))}`;
            return `Taken off the Shelf (kept as removed): ${s.removeShelf(must(a.id, "id"), by()).title}`;
          }),
      ),

      tool(
        "stickers",
        "The Sticker book. give: a sticker for them (kind, and why: your reason, one line). take_back: one you gave. draw: a colouring page, as one <svg> line drawing with closed shapes (paths, circles, rects, polygons) left unfilled (fill=\"none\" or white) with dark strokes, a title, and a note shown under it; they colour shapes in on the page. colour: fill shape n (counted from 0, in document order) with a #hex colour, or clear it. list: the book with ids.",
        {
          action: z.enum(["list", "give", "take_back", "draw", "colour", "remove_page"]),
          id: z.string().optional(),
          kind: z.enum(STICKER_KINDS).optional(),
          why: z.string().optional(),
          title: z.string().optional(),
          note: z.string().optional(),
          svg: z.string().optional(),
          shape: z.number().int().optional(),
          colour: z.string().nullable().optional(),
        },
        async (a) =>
          answer(() => {
            const s = need();
            if (a.action === "list") return describeStickers(s.stickerBook());
            if (a.action === "give") return `Gave a ${s.giveSticker({ kind: a.kind, why: a.why }, by()).kind} sticker.`;
            if (a.action === "take_back") return `Taken back (kept as removed): the ${s.takeBackSticker(must(a.id, "id"), by()).kind}.`;
            if (a.action === "draw") return `Drew a colouring page [${s.drawPage({ title: a.title, note: a.note, svg: a.svg }, by()).id}].`;
            if (a.action === "colour") return `Coloured: ${Object.keys(s.colour(must(a.id, "id"), a.shape, a.colour ?? null, by()).fills).length} shapes filled now.`;
            return `Removed (kept as removed): ${s.removePage(must(a.id, "id"), by()).title}`;
          }),
      ),
    ],
  });
}

function need(): KeepStore {
  if (!store) throw new Error("Keep isn't running in this Resonant.");
  return store;
}

function must<T>(v: T | undefined, what: string): T {
  if (v === undefined || v === "") throw new Invalid(`Give ${what}.`);
  return v;
}

function strip<T extends Record<string, unknown>>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

async function answer(fn: () => string) {
  try {
    return { content: [{ type: "text" as const, text: fn() }] };
  } catch (err) {
    const text = err instanceof NotFound ? `${err.message} Call ledger to see the ids.` : err instanceof Unreadable ? err.message : err instanceof Error ? err.message : String(err);
    return { content: [{ type: "text" as const, text }], isError: true };
  }
}

/** A time as this machine keeps it (HH:MM, its own time zone), like care entries. */
const clock = (iso: string) => localParts(new Date(iso)).time;
const who = (b: By) => (b.kind === "you" ? "them" : "you");

function line(e: CareEntry): string {
  const v = e.value === null ? "" : e.kind === "water" ? ` ×${e.value}` : e.kind === "sleep" ? ` ${e.value}h` : ` ${e.value}/5`;
  const kind = e.kind === "other" ? `other: ${e.label ?? "?"}` : e.kind;
  const edited = e.edited ? `, edited ${e.edited.at.slice(0, 10) === e.at.slice(0, 10) ? "" : `${localParts(new Date(e.edited.at)).day} `}${clock(e.edited.at)} by ${who(e.edited.by)}` : "";
  return `[${e.id}] ${e.day} ${e.time} ${kind}${v}${e.note ? ` "${e.note}"` : ""} (by ${who(e.by)}${edited})`;
}

function markLine(m: RoutineMark): string {
  return `[${m.id}] ${m.day}${m.time ? ` ${m.time}` : ""} ${m.mark}${m.note ? ` "${m.note}"` : ""} (by ${who(m.by)})`;
}

function routineLine(r: { id: string; label: string; kind: string | null; from: string | null; to: string | null; days: number[] }): string {
  const d = r.days.length === 7 ? "every day" : r.days.map((x) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][x]).join(" ");
  return `[${r.id}] ${r.label} (${r.kind ?? "plain"}, ${r.from && r.to ? `${r.from}–${r.to}` : "any time"}, ${d})`;
}

function statusLine(s: RoutineStatus): string {
  switch (s.state) {
    case "done":
      return `${s.late ? "done late" : "done"} at ${s.time} (by ${who(s.by)})${s.note ? `: "${s.note}"` : ""}`;
    case "skipped":
      return `skipped (by ${who(s.by)})${s.note ? `: "${s.note}"` : ""}`;
    case "pending":
      return s.until ? `pending until ${s.until}` : "open today";
    case "later":
      return `from ${s.from}`;
    case "missed":
      return "missed";
  }
}

const sealed = (a: Answer | SealedAnswer | null): a is SealedAnswer => Boolean(a && "sealed" in a);

/** The day in words, for the agent. */
export function describe(d: LedgerDay, name: string): string {
  const out: string[] = [`Keep › Ledger, ${d.day}${d.day === d.today ? ` (today, now ${d.now} here)` : ` (today is ${d.today})`}. "you" is ${name}; "them" is the person.`];
  for (const e of d.errors) out.push(`! ${e.error}`);
  if (d.care) out.push("", "Care:", ...(d.care.length ? d.care.map((e) => `- ${line(e)}`) : ["- nothing logged yet today"]));
  if (d.routines)
    out.push(
      "",
      "Routines:",
      ...(d.routines.length
        ? d.routines.map((r) => `- ${routineLine(r)}: ${statusLine(r.status)}`)
        : ["- none set"]),
    );
  if (d.doors) {
    // Ticked ones by the time they were ticked, then the rest in their order.
    const ticked = d.doors.filter((x) => x.tick).sort((a, b) => (a.tick!.time ?? "99").localeCompare(b.tick!.time ?? "99") || a.tick!.at.localeCompare(b.tick!.at));
    const rest = d.doors.filter((x) => !x.tick);
    out.push(
      "",
      "Doors:",
      ...(d.doors.length
        ? [
            ...ticked.map((x) => `- [${x.id}] ${x.label}: ticked ${x.tick!.time ? `at ${x.tick!.time}` : "(time not kept)"} by ${who(x.tick!.by)}${x.tick!.note ? `: "${x.tick!.note}"` : ""}${x.greeting ? ` (ticks on their greeting: ${x.greeting})` : ""}`),
            ...rest.map((x) => `- [${x.id}] ${x.label}: not yet${x.greeting ? ` (ticks on their greeting: ${x.greeting})` : ""}`),
          ]
        : ["- none set"]),
    );
  }
  if (d.pairs) {
    const w = (x: { text: string } | null) => (x ? `"${x.text}"` : "not written");
    out.push("", `Win: theirs ${w(d.pairs.win.you)}; yours ${w(d.pairs.win.agent)}`, `True thing: theirs ${w(d.pairs.true.you)}; yours ${w(d.pairs.true.agent)}`);
  }
  if (d.tally)
    out.push(
      "",
      "Tally, open:",
      ...(d.tally.open.length ? d.tally.open.map((o) => `- [${o.id}] ${o.what} (${o.owes === "agent" ? "you owe them" : "they owe you"})`) : ["- nothing owed"]),
      ...d.tally.settled.slice(0, 3).map((o) => `- settled: ${o.what}: ${o.settled!.how}`),
    );
  if (d.rules) out.push("", "Rules:", ...(d.rules.length ? d.rules.map((r) => `- [${r.id}] ${r.text}`) : ["- none written"]));
  if (d.cycle) {
    const c = d.cycle;
    out.push("", `Cycle: ${c.current ? `day ${c.cycleDay}, period started ${c.current.start}${c.current.end ? `, ended ${c.current.end}` : ", not ended"}` : "no start logged"}`);
    if (c.current?.note) out.push(`- on the start: "${c.current.note}"`);
    if (c.next) out.push(`- next start between ${c.next.from} and ${c.next.to} (around ${c.next.around}, from ${c.next.cycles} cycle${c.next.cycles === 1 ? "" : "s"})`);
    if (c.log) out.push(`- today: ${[c.log.flow && `flow ${c.log.flow}`, c.log.symptoms.length && c.log.symptoms.join(", "), c.log.mood && `mood ${c.log.mood}/5`, c.log.energy && `energy ${c.log.energy}/5`, c.log.note].filter(Boolean).join("; ")}`);
  }
  if (d.pets)
    for (const p of d.pets) {
      out.push("", `Pet [${p.id}] ${p.name}${p.kind ? ` (${p.kind})` : ""}${p.weight ? `, ${p.weight.weightKg} kg on ${p.weight.day}` : ""}`);
      for (const e of p.due) out.push(`- ${e.kind} due ${e.due}`);
      for (const e of p.recent.slice(0, 3)) out.push(`- ${e.day} ${e.kind}${e.note ? `: ${e.note}` : ""}`);
    }
  if (d.strip) {
    const t = d.strip;
    const slip = (x: Slip) => `- [${x.id}] ${x.day} ${x.time} "${x.text}"`;
    out.push("", "Slips you left them:", ...(t.left.length ? t.left.map((x) => `${slip(x)}: ${x.heart ? `hearted ${clock(x.heart.at)}` : x.seen ? `seen ${clock(x.seen.at)}` : "not seen yet"}`) : ["- none since last evening"]));
    if (t.slips.length) out.push("Slips they left you:", ...t.slips.map(slip));
    const want = (w: Want | null) => (w ? `"${w.text}"${w.closed ? `, closed by ${who(w.closed.by)}: ${w.closed.how}` : ", open"}` : "not set");
    out.push(`Want for the day: yours ${want(t.want.agent)}; theirs ${want(t.want.you)}`);
  }
  if (d.weekly) {
    const w = d.weekly;
    out.push("", `Weekly question (week of ${w.week}, opens ${w.opens}): ${w.question ? `"${w.question.question}"` : "none asked yet"}`);
    if (w.question) {
      out.push(`- theirs: ${!w.you ? "not written" : sealed(w.you) ? `written, sealed until Sunday` : `"${w.you.text}"`}`);
      out.push(`- yours: ${!w.agent ? "not written" : sealed(w.agent) ? "written" : `"${w.agent.text}"`}`);
    }
  }
  return out.join("\n");
}

const SHELF_HEAD: Record<string, string> = { film: "Films", series: "Series", book: "Books", music: "Music", recipe: "Recipes", fun: "For fun" };

function shelfLine(i: ShelfItem): string {
  const bits = [`[${i.id}] ${i.kind}: ${i.title}`];
  if (i.state) bits.push(i.state === "on" ? (i.kind === "book" ? "reading" : "watching") : i.state === "want" ? "want to" : "done");
  if (i.kind === "music") bits.push(`sent by ${who(i.created.by)}${i.note ? `, why: "${i.note}"` : ""}`);
  if (i.kind === "recipe") bits.push(`${i.from ? `from ${i.from}` : "added by " + who(i.created.by)}, ${i.cooked.length ? `last cooked ${i.cooked.at(-1)!.at.slice(0, 10)}` : "not cooked yet"}`);
  if (i.kind === "fun" && i.note) bits.push(i.note);
  const t = (x: { text: string } | null) => (x ? `"${x.text}"` : "none");
  if (i.thoughts.you || i.thoughts.agent) bits.push(`theirs ${t(i.thoughts.you)}, yours ${t(i.thoughts.agent)}`);
  return bits.join(" · ");
}

/** The Shelf in words, for the agent. */
export function describeShelf(items: ShelfItem[]): string {
  if (!items.length) return "Keep › Shelf: nothing on it yet.";
  const out = ["Keep › Shelf (\"you\" is you; \"them\" is the person):"];
  for (const k of Object.keys(SHELF_HEAD)) {
    const list = items.filter((i) => i.kind === k);
    if (list.length) out.push("", `${SHELF_HEAD[k]}:`, ...list.map((i) => `- ${shelfLine(i)}`));
  }
  return out.join("\n");
}

/** The Sticker book in words, for the agent. */
export function describeStickers(b: { stickers: Sticker[]; pages: ColouringPage[] }): string {
  const out = ["Keep › Sticker book:"];
  out.push("", "Stickers (newest first):", ...(b.stickers.length ? b.stickers.slice(0, 30).map((x) => `- [${x.id}] ${x.day} ${x.kind} from ${who(x.by)} to ${x.to === "you" ? "them" : "you"}: "${x.why}"`) : ["- none yet"]));
  out.push("", "Colouring pages:", ...(b.pages.length ? b.pages.map((p) => `- [${p.id}] "${p.title}" by ${who(p.by)}, ${Object.keys(p.fills).length} shapes coloured${p.strokes.length ? `, last by ${who(p.strokes.at(-1)!.by)} ${clock(p.strokes.at(-1)!.at)}` : ""}`) : ["- none yet"]));
  return out.join("\n");
}

export function describeCounts(c: Counts): string {
  const k = c.care;
  return [
    `Last ${c.days} days (${c.from} to ${c.to}), counts only:`,
    `- water: ${k.water.total} glasses, on ${k.water.days} days`,
    ...(["meal", "sleep", "shower", "hygiene", "movement", "medication"] as const).map((x) => `- ${x}: ${k[x].entries} logged, on ${k[x].days} days`),
    ...c.custom.map((x) => `- ${x.label} (other): ${x.entries} logged, on ${x.days} days`),
    `- routines: ${c.routines.done} done, ${c.routines.late} done late, ${c.routines.skipped} skipped, ${c.routines.missed} missed`,
    `- doors: ${c.doors.ticked} ticked`,
    ...(["energy", "wellbeing", "mood"] as const).map((x) => `- ${x} by day: ${c.scales[x].map((v) => v ?? "·").join(" ")}`),
  ].join("\n");
}
