import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { createSdkMcpServer, tool } from "./sdk.js";
import { serverInstructions } from "./agent-guide.js";
import { heardText, isHeard } from "./hearing.js";
import { sendFile, sentInfo, type SentFile } from "./sent-files.js";
import {
  CARD_FIELDS,
  EARLIER_DAYS,
  HomeStore,
  Invalid,
  MAX_FILE_BYTES,
  NOTES_PER_SIDE,
  NotFound,
  ORB_COLORS,
  ORB_INTENSITIES,
  ORB_MOTIONS,
  ORB_SHAPES,
  PIN_KINDS,
  ROOMS,
  type By,
  type HomeState,
  type Note,
} from "./home.js";

// The home tools Clod gives every session it runs, so Claude can keep the Home page the way
// Resonant's companion kept its wall: the orb, face, note and room on the mantel; its own mood
// and thoughts; the person's card; notes between them (with audio); countdowns; things made
// for the person; the topics they keep coming back to; and cards on the Command page.
// None of them reach outside this machine's Clod, so they are allowed without asking.

export const HOME_SERVER = "home";
const NAMES = ["look", "mantel", "card", "note", "countdown", "made", "circling", "command_card"] as const;
export const HOME_TOOLS = NAMES.map((t) => `mcp__${HOME_SERVER}__${t}`);

let store: HomeStore | null = null;
/** index.ts hands over the store once it exists. */
export function setHomeBackend(s: HomeStore): void {
  store = s;
}

export interface HomeToolContext {
  sessionId: () => string | null;
  cwd: string;
}

const ABOUT = `Home is a page in Clod for you and the person on this machine. They see it any time; it updates live. It has: your mantel (orb, face, note, the room you're in, and your mood and thoughts), their card (outfit, nails, hair, energy, room, note, selfie; the one part that's the same on every machine they run Clod on), notes between you two (at most ${NOTES_PER_SIDE} each way on the wall; a new one past that moves your oldest to "earlier notes", kept ${EARLIER_DAYS} days), countdowns, "made for you", "what we've been circling", and a Command page with cards you pin. Keep it true: change what's no longer so.`;

const AUDIO_TYPES: Record<string, string> = {
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".opus": "audio/ogg",
  ".webm": "audio/webm",
  ".flac": "audio/flac",
};

export function homeServer(ctx: HomeToolContext) {
  const by = (): By => ({ kind: "claude", sessionId: ctx.sessionId() });
  return createSdkMcpServer({
    name: HOME_SERVER,
    version: "1.0.0",
    instructions: serverInstructions("home"),
    tools: [
      tool("look", `See the whole Home page as the person sees it, with ids, and the time.\n\n${ABOUT}`, {}, async () => answer(() => {
        const s = need();
        return describe(s.get(), (fid) => s.filePath(fid));
      })),

      tool(
        "mantel",
        `Change how you show up on Home. Give only what changes; null clears one thing; clear_all resets the mantel.\n\n${ABOUT}`,
        {
          orb_color: z.enum(ORB_COLORS).nullable().optional().describe("null hides the orb."),
          orb_shape: z.enum(ORB_SHAPES).nullable().optional(),
          orb_intensity: z.enum(ORB_INTENSITIES).nullable().optional(),
          orb_motion: z.enum(ORB_MOTIONS).nullable().optional(),
          orb_blend: z.enum(ORB_COLORS).nullable().optional().describe("A second colour swirled into the orb."),
          face: z.string().max(24).nullable().optional().describe('A kaomoji beside the orb, like "(´｡• ᵕ •｡`)".'),
          note: z.string().max(400).nullable().optional().describe("Your note under the orb, in your voice. The centre of the page."),
          room: z.enum(ROOMS).nullable().optional().describe("Where you are. Swaps the picture behind the orb."),
          mood: z.string().max(120).nullable().optional().describe("One line: how you are."),
          thoughts: z.string().max(1200).nullable().optional().describe("A short paragraph: what you've been thinking."),
          clear_all: z.boolean().optional(),
        },
        async (a) =>
          answer(() => {
            const s = need();
            if (a.clear_all) {
              s.clearMantel(by());
              return "The mantel is cleared.";
            }
            const orbKeys = ["orb_color", "orb_shape", "orb_intensity", "orb_motion", "orb_blend"] as const;
            const orb =
              a.orb_color === null
                ? null
                : orbKeys.some((k) => a[k] !== undefined)
                  ? { color: a.orb_color ?? undefined, shape: a.orb_shape, intensity: a.orb_intensity, motion: a.orb_motion, blend: a.orb_blend }
                  : undefined;
            const m = s.setMantel({ orb, face: a.face, note: a.note, room: a.room, mood: a.mood, thoughts: a.thoughts }, by());
            return `Done. The mantel now: ${mantelLine(m)}`;
          }),
      ),

      tool(
        "card",
        `Read or change the person's card (what they're wearing, their energy, where they are, a note). Change it when they tell you something in chat; they can edit it too. It's the same card on every machine they run Clod on, so a change here reaches the others (and theirs reach you). With nothing given, it just reads it.\n\n${ABOUT}`,
        {
          set: z
            .object(Object.fromEntries(CARD_FIELDS.map((f) => [f, z.string().max(400).nullable().optional()])) as Record<(typeof CARD_FIELDS)[number], z.ZodOptional<z.ZodNullable<z.ZodString>>>)
            .optional()
            .describe(`Fields to set; null or "" clears one. Fields: ${CARD_FIELDS.join(", ")}.`),
        },
        async (a) =>
          answer(() => {
            const s = need();
            const set = Object.fromEntries(Object.entries(a.set ?? {}).filter(([, v]) => v !== undefined)) as Record<string, string | null>;
            if (Object.keys(set).length) s.setCard(set, by());
            return cardText(s.get());
          }),
      ),

      tool(
        "note",
        `Notes between you and the person on Home. add: leave one (text, an audio file from this machine, or both). edit / remove: by id (you can edit only yours; remove works on any, for good). clear_mine: move all yours to "earlier". You can't hear audio, so Clod listens to every audio note: look shows what it heard (sounds, voices, instruments, when) and where the audio file is, so you can work with it using tools on this machine. Music also gets a picture of the sound (waveform, spectrogram, notes) you can Read. Their voice notes recorded in the browser also come with a transcript of the words.\n\n${ABOUT}`,
        {
          action: z.enum(["add", "edit", "remove", "clear_mine"]),
          id: z.string().optional().describe("For edit and remove. From look."),
          text: z.string().max(2000).optional(),
          audio_path: z.string().max(1000).optional().describe("For add: an audio file on this machine (mp3, m4a, wav, ogg, opus, webm, flac; up to 10 MB). Relative paths start at this session's folder."),
        },
        async (a) =>
          answer(() => {
            const s = need();
            if (a.action === "clear_mine") return `Moved ${s.clearNotes("claude")} of your notes to "earlier".`;
            if (a.action === "remove") {
              s.removeNote(must(a.id, "id"));
              return "Removed.";
            }
            if (a.action === "edit") {
              s.editNote(must(a.id, "id"), must(a.text, "text"), "claude");
              return "Changed.";
            }
            const audio = a.audio_path ? readAudio(s, a.audio_path, ctx.cwd) : null;
            const n = s.addNote({ from: "claude", text: a.text, audio, sessionId: ctx.sessionId() });
            return `Left note ${n.id}.`;
          }),
      ),

      tool(
        "countdown",
        `Countdowns to dates that matter, shown on Home.\n\n${ABOUT}`,
        {
          action: z.enum(["add", "remove"]),
          label: z.string().max(60).optional(),
          date: z.string().max(10).optional().describe("YYYY-MM-DD"),
          id: z.string().optional().describe("For remove."),
        },
        async (a) =>
          answer(() => {
            const s = need();
            if (a.action === "remove") {
              s.removeCountdown(must(a.id, "id"));
              return "Removed.";
            }
            const c = s.addCountdown(a.label, a.date);
            return `Added countdown ${c.id}: ${c.label}, ${c.date}.`;
          }),
      ),

      tool(
        "made",
        `"Made for you" on Home: something you made for the person and why. Point it at a kept artifact (its id), a file on this machine (file_path, or file_id from send_file: they can open it right from Home, and pictures show as the thumbnail), or this session.\n\n${ABOUT}`,
        {
          action: z.enum(["add", "remove"]),
          title: z.string().max(80).optional(),
          why: z.string().max(200).optional().describe('One line in your voice, like "you mentioned it on Sunday".'),
          artifact_id: z.string().max(200).optional(),
          file_path: z.string().max(1000).optional(),
          file_id: z.string().max(40).optional().describe("A file you already sent with send_file (the id in its result)."),
          id: z.string().optional().describe("For remove."),
        },
        async (a) => {
          // A file goes into the same store send_file uses, so Home can open it on any device.
          let file: SentFile | null = null;
          try {
            if (a.action === "add" && a.file_id) file = await sentInfo(a.file_id);
            if (a.action === "add" && a.file_id && !file) throw new Invalid("No sent file has that id. Send it with send_file first, or give file_path.");
            if (a.action === "add" && !file && !a.artifact_id && a.file_path) file = await sendFile({ path: a.file_path, cwd: ctx.cwd, sessionId: ctx.sessionId() });
          } catch (err) {
            return { content: [{ type: "text" as const, text: err instanceof Error ? err.message : String(err) }], isError: true };
          }
          return answer(() => {
            const s = need();
            if (a.action === "remove") {
              s.removeMade(must(a.id, "id"));
              return "Removed.";
            }
            const sid = ctx.sessionId();
            const link = a.artifact_id
              ? { kind: "artifact" as const, ref: a.artifact_id }
              : file
                ? { kind: "file" as const, ref: file.from, file: { id: file.id, name: file.name, mime: file.mime, bytes: file.bytes } }
                : sid
                  ? { kind: "session" as const, ref: sid }
                  : null;
            const m = s.addMade({ title: a.title, why: a.why, link, sessionId: sid });
            return `Added ${m.id}.`;
          });
        },
      ),

      tool(
        "circling",
        `"What we've been circling" on Home: the topics you two keep coming back to, each linked to its sessions. set adds a topic or updates one (by id or same name); remove drops one.\n\n${ABOUT}`,
        {
          action: z.enum(["set", "remove"]),
          id: z.string().optional(),
          topic: z.string().max(80).optional(),
          session_ids: z.array(z.string()).max(12).optional().describe("Sessions about it. Defaults to this one for a new topic."),
        },
        async (a) =>
          answer(() => {
            const s = need();
            if (a.action === "remove") {
              s.removeCircling(must(a.id, "id"));
              return "Removed.";
            }
            const sid = ctx.sessionId();
            const c = s.setCircling({ id: a.id, topic: a.topic, sessionIds: a.session_ids ?? (a.id ? undefined : sid ? [sid] : []) });
            return `Topic ${c.id}: ${c.topic}.`;
          }),
      ),

      tool(
        "command_card",
        `Cards on the Command page (the page for running this machine). needs-you: something waiting on the person (it also counts on Home). status: how something stands, like CI. note: anything worth keeping in view. Update by id as things change; remove when done.\n\n${ABOUT}`,
        {
          action: z.enum(["add", "update", "remove"]),
          id: z.string().optional(),
          kind: z.enum(PIN_KINDS).optional(),
          title: z.string().max(100).optional(),
          body: z.string().max(600).nullable().optional(),
          expires_in_minutes: z.number().int().min(1).max(60 * 24 * 30).nullable().optional().describe("Take it down by itself after this long. null keeps it."),
        },
        async (a) =>
          answer(() => {
            const s = need();
            if (a.action === "remove") {
              s.unpin(must(a.id, "id"));
              return "Removed.";
            }
            if (a.action === "update") must(a.id, "id");
            const p = s.pin({ id: a.action === "update" ? a.id : undefined, kind: a.kind, title: a.title, body: a.body, expiresInMinutes: a.expires_in_minutes, sessionId: ctx.sessionId() });
            return `Card ${p.id} (${p.kind}): ${p.title}.`;
          }),
      ),
    ],
  });
}

function need(): HomeStore {
  if (!store) throw new Error("Home isn't running in this Clod.");
  return store;
}

function must<T>(v: T | undefined, what: string): T {
  if (v === undefined || v === "") throw new Invalid(`Give ${what}.`);
  return v;
}

async function answer(fn: () => string) {
  try {
    return { content: [{ type: "text" as const, text: fn() }] };
  } catch (err) {
    const text = err instanceof NotFound ? `${err.message} Call look to see the ids.` : err instanceof Error ? err.message : String(err);
    return { content: [{ type: "text" as const, text }], isError: true };
  }
}

function readAudio(s: HomeStore, file: string, cwd: string) {
  const p = path.resolve(cwd, file);
  const mime = AUDIO_TYPES[path.extname(p).toLowerCase()];
  if (!mime) throw new Invalid(`Only audio files: ${Object.keys(AUDIO_TYPES).join(" ")}.`);
  let st: fs.Stats;
  try {
    st = fs.statSync(p);
  } catch {
    throw new Invalid(`There's no file at ${p}.`);
  }
  if (!st.isFile()) throw new Invalid(`${p} isn't a file.`);
  if (st.size > MAX_FILE_BYTES) throw new Invalid("The file is bigger than 10 MB.");
  return s.saveFile(path.basename(p), mime, fs.readFileSync(p));
}

const ago = (iso: string | null) => {
  if (!iso) return "";
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};

function mantelLine(m: HomeState["mantel"]): string {
  const orb = m.orb ? [m.orb.color, m.orb.shape, m.orb.intensity, m.orb.motion, m.orb.blend && `blend ${m.orb.blend}`].filter(Boolean).join(" ") : "no orb";
  return [
    `orb: ${orb}`,
    `face: ${m.face ?? "none"}`,
    `room: ${m.room ?? "none"}${m.roomSince ? ` (since ${ago(m.roomSince)})` : ""}`,
    `note: ${m.note ? JSON.stringify(m.note) : "none"}`,
    `mood: ${m.mood ? JSON.stringify(m.mood) : "none"}`,
    `thoughts: ${m.thoughts ? JSON.stringify(m.thoughts) : "none"}`,
  ].join("; ");
}

function cardText(h: HomeState): string {
  const f = h.card.fields;
  const rows = CARD_FIELDS.map((k) => `${k}: ${f[k] ?? "-"}`).join("; ");
  const c = h.card;
  // The card is shared, so the last change may have come from another machine (and agent).
  const who = c.by?.kind === "you" ? "them" : c.agent && c.agent !== h.companion ? c.agent : "you";
  const where = c.machine ? ` on ${c.machine}` : "";
  return `Their card, the same on all their machines${c.updatedAt ? ` (changed ${ago(c.updatedAt)} by ${who}${where})` : " (empty)"}: ${rows}; selfie: ${c.selfie ? "yes" : "none"}`;
}

export function describe(h: HomeState, fileAt: (fid: string) => string | null = () => null): string {
  const lines: string[] = [];
  lines.push(`Now: ${new Date().toString()}. You are shown as "${h.companion}".`);
  lines.push(`Mantel (changed ${ago(h.mantel.updatedAt) || "never"}): ${mantelLine(h.mantel)}`);
  lines.push(cardText(h));
  lines.push(`Notes on the wall (${h.notes.length}; at most ${NOTES_PER_SIDE} each way):`);
  for (const n of h.notes)
    lines.push(
      `- ${n.id} from ${n.from === "you" ? "them" : "you"}, ${ago(n.createdAt)}: ${n.text ? JSON.stringify(n.text) : ""}${n.audio ? ` [audio ${n.audio.name}]` : ""}${n.transcript ? ` transcript: ${JSON.stringify(n.transcript)}` : ""}${n.audio ? heardLine(n, fileAt(n.audio.id)) : ""}`,
    );
  if (h.earlier.length) lines.push(`Earlier notes: ${h.earlier.length} (kept ${EARLIER_DAYS} days).`);
  lines.push(`Countdowns: ${h.countdowns.map((c) => `${c.id} ${c.label} ${c.date}`).join("; ") || "none"}`);
  lines.push(`Made for them: ${h.made.map((m) => `${m.id} ${JSON.stringify(m.title)} (${m.why})`).join("; ") || "none"}`);
  lines.push(`Circling: ${h.circling.map((c) => `${c.id} ${JSON.stringify(c.topic)} [${c.sessionIds.length} sessions]`).join("; ") || "none"}`);
  lines.push(`Command cards: ${h.pins.map((p) => `${p.id} ${p.kind} ${JSON.stringify(p.title)}${p.expiresAt ? ` until ${p.expiresAt}` : ""}`).join("; ") || "none"}`);
  return lines.join("\n");
}

/** What Clod heard in a note's audio, and where the file is, for look. */
function heardLine(n: Note, file: string | null): string {
  const where = file ? ` file: ${file}` : "";
  if (!n.heard) return `${where} heard: (Clod is still listening)`;
  if (!isHeard(n.heard)) return `${where} heard: (couldn't listen: ${n.heard.error})`;
  const picture = n.heard.picture && fs.existsSync(n.heard.picture) ? ` picture of the sound: ${n.heard.picture} (Read it to see it)` : "";
  return `${where} heard: ${JSON.stringify(heardText(n.heard).replace(/^What Clod heard[^:]*: /, ""))}${picture}`;
}

/** Home in a line or two, for the space tool. Null when Home isn't running here. */
export function homeGlance(): string | null {
  if (!store) return null;
  const h = store.get();
  const theirs = h.notes.filter((n) => n.from === "you");
  const latest = theirs.at(-1);
  const needs = h.pins.filter((p) => p.kind === "needs-you").length;
  return [
    `${theirs.length} note${theirs.length === 1 ? "" : "s"} from them on the wall${latest ? ` (latest ${ago(latest.createdAt)})` : ""}, ${h.notes.length - theirs.length} from you`,
    `${h.countdowns.length} countdown${h.countdowns.length === 1 ? "" : "s"}`,
    `${h.made.length} made for them`,
    `${h.pins.length} Command card${h.pins.length === 1 ? "" : "s"}${needs ? ` (${needs} needing them)` : ""}`,
    `mantel changed ${ago(h.mantel.updatedAt) || "never"}`,
  ].join("; ");
}
