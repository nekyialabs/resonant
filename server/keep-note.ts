import { keepSettings } from "./clod-settings.js";
import type { By } from "./home.js";
import { localParts, type LedgerDay } from "./keep.js";
import { keepBackend } from "./keep-tools.js";

// The Keep line: one short note with each of the person's messages, the way <resonant-context> says
// how full the context window is. It tells the agent where the day stands in the Ledger (doors
// ticked and still open, routines, anything owed, whether each side has written a win and a true
// thing), so it can steer the day without calling the ledger tool every turn. The person never
// sees it (server/hidden-notes.ts and web/src/transcript.ts take it out).
//
// Only on a machine with Keep on, the Ledger shelf showing, and the note not turned off in
// Settings › Keep. "you" is the agent and "them" the person, as in the ledger tool.

const YOU: By = { kind: "you" };

/** Whether messages here carry the Keep line. */
export function keepNoteOn(): boolean {
  const k = keepSettings();
  return k.on && k.note && k.shelves.includes("ledger");
}

const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c] ?? c);
const who = (b: By) => (b.kind === "you" ? "them" : "you");
const hm = (iso: string) => localParts(new Date(iso)).time;

/** "a, b and c", at most `max` named and then how many more. */
function list(items: string[], max = 6): string {
  const shown = items.slice(0, max);
  const more = items.length - shown.length;
  if (more > 0) shown.push(`${more} more`);
  return shown.length < 2 ? shown.join("") : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
}

/**
 * The line for a day as the agent sees it. `greeted`: doors the person's greeting ticked just now.
 * Written as plain sentences, one line, with no ids (the ledger tool has those).
 */
export function keepLine(d: LedgerDay, greeted: string[] = []): string {
  const out: string[] = [];
  if (greeted.length) out.push(`Their greeting just ticked ${list(greeted.map(esc))}.`);

  if (d.doors === null) out.push("Doors: couldn't be read.");
  else if (d.doors.length) {
    const ticked = d.doors.filter((x) => x.tick).map((x) => `${esc(x.label)} ${hm(x.tick!.at)} (${who(x.tick!.by)})`);
    const open = d.doors.filter((x) => !x.tick).map((x) => esc(x.label));
    const bits = [ticked.length ? `ticked ${list(ticked, 8)}` : "none ticked yet", open.length ? `still open ${list(open, 8)}` : "all done"];
    out.push(`Doors: ${bits.join("; ")}.`);
  }

  if (d.routines === null) out.push("Routines: couldn't be read.");
  else if (d.routines.length) {
    const by: Record<string, string[]> = {};
    for (const r of d.routines) {
      const s = r.status as { state: string; time?: string; until?: string; from?: string };
      const label = esc(r.label);
      const say =
        s.state === "done" && s.time
          ? `${label} ${s.time}`
          : s.state === "pending" && s.until
            ? `${label} (until ${s.until})`
            : s.state === "later" && s.from
              ? `${label} (from ${s.from})`
              : label;
      (by[s.state] ??= []).push(say);
    }
    const order: [string, string][] = [
      ["pending", "open now"],
      ["later", "later"],
      ["done", "done"],
      ["missed", "missed"],
      ["skipped", "skipped"],
    ];
    const known = new Set(order.map(([k]) => k));
    for (const k of Object.keys(by)) if (!known.has(k)) order.push([k, k]);
    out.push(
      `Routines: ${order
        .filter(([k]) => by[k]?.length)
        .map(([k, say]) => `${say} ${list(by[k], 8)}`)
        .join("; ")}.`,
    );
  }

  if (d.tally === null) out.push("Owed: couldn't be read.");
  else if (!d.tally.open.length) out.push("Owed: nothing open.");
  else {
    const owed = d.tally.open.map((o) => `${o.owes === "agent" ? "you owe them" : "they owe you"} "${esc(o.what)}"`);
    out.push(`Owed: ${list(owed, 4)}.`);
  }

  if (d.pairs === null) out.push("Wins and true things: couldn't be read.");
  else {
    const pair = (what: string, p: { you: unknown; agent: unknown }) =>
      p.you && p.agent
        ? `${what}: both written.`
        : !p.you && !p.agent
          ? `${what}: neither written yet.`
          : `${what}: ${p.you ? "theirs written, yours not yet" : "yours written, theirs not yet"}.`;
    out.push(pair("Win", d.pairs.win), pair("True thing", d.pairs.true));
  }

  return `<resonant-keep day="${d.day}" now="${d.now}">${out.join(" ")}</resonant-keep>`;
}

/** The line for now, or "" when it's off here or Keep can't be read at all. */
export function keepNoteNow(greeted: string[] = []): string {
  const store = keepBackend();
  if (!store || !keepNoteOn()) return "";
  try {
    return keepLine(store.day(undefined, "agent"), greeted);
  } catch {
    return "";
  }
}

/**
 * The person's message, against each door's greeting (Settings are per door, off unless set):
 * ticks the doors it opens with, as theirs. Returns the labels it ticked.
 */
export function greetDoors(message: string): string[] {
  const store = keepBackend();
  const k = keepSettings();
  if (!store || !k.on || !k.shelves.includes("ledger") || !message.trim()) return [];
  try {
    return store.greet(message, YOU).map((d) => d.label);
  } catch {
    return [];
  }
}
