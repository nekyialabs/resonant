import { clock } from "./listen/describe.js";
import { songText, type SongHeard, type SongPart } from "./listen/song.js";

// A song heard by an audio model on OpenRouter (cloud-voice.ts). Audio models describe music well
// and are poor at tempo and timing, so this machine measures those first (listen/song.ts) and the
// model gets them with the song: it says what each part sounds like, and never when it is.

/** What was measured here, for the model to hear the song by. */
export interface SongMeasured {
  tempo_bpm: number | null;
  key: { tonic: string; mode: string; confidence?: number } | null;
  parts: SongPart[];
}

export const SONG_PROMPT = `You listen to one piece of music for someone who can't hear it, and say what it sounds like.
You get the music and its measured timeline: numbered parts with their times, how loud they come in, and which are the same music coming back (same letter). The times, tempo and key are measured. Rely on them, and don't give your own.
- parts: one entry for every numbered part, with its number. One or two short sentences on what is heard in it: which instruments and what they play, whether someone sings and how the voice sounds, how full or bare it is, and what is new or gone since the part before. When a part comes back, say what is different this time, or that it's the same.
- overall: three to five sentences on the whole piece: its style, the mood it carries and how that moves from start to end, the voice if there is one, how it's played and recorded, and the moment that stands out most, with its part's number.
- instruments: the ones clearly heard, the most prominent first.
- Say what is in the sound. If you're not sure of something, say so or leave it out. Don't name the song or who plays it, and don't write down the lyrics: another model does that.
Answer in English, plainly, as JSON.`;

export const SONG_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["overall", "instruments", "parts"],
  properties: {
    overall: { type: "string" },
    instruments: { type: "array", items: { type: "string" } },
    parts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["part", "sound"],
        properties: { part: { type: "integer" }, sound: { type: "string" } },
      },
    },
  },
};

/** The timeline as the model reads it: "2. 0:17–0:50 part B, comes in louder (+7 dB)". */
export function songAsk(m: SongMeasured, seconds: number): string {
  const key = m.key && (m.key.confidence ?? 1) >= 0.6 ? `, in ${m.key.tonic} ${m.key.mode}` : "";
  const tempo = m.tempo_bpm ? `, about ${Math.round(m.tempo_bpm)} beats a minute` : "";
  const lines = songText(m.parts)
    .split("\n")
    .map((l, i) => `${i + 1}. ${l}`);
  return `Music of ${clock(seconds)}${tempo}${key}. Its measured parts:\n${lines.join("\n")}`;
}

/** The model's answer, kept to what Resonant understands. Throws when nothing in it is usable. */
export function songFrom(text: string, parts: SongPart[], model: string): SongHeard {
  const json = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  let r: { overall?: unknown; instruments?: unknown; parts?: unknown };
  try {
    r = JSON.parse(json) as typeof r;
  } catch (e) {
    throw new Error("the song model's answer wasn't the JSON Resonant asked for", { cause: e });
  }
  // One line each: a line break would read as another part.
  const str = (v: unknown, n: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, n) : "");
  const sounds = parts.map(() => "");
  for (const p of Array.isArray(r?.parts) ? (r.parts as { part?: unknown; sound?: unknown }[]) : []) {
    const at = Number(p?.part) - 1;
    if (at in sounds && !sounds[at]) sounds[at] = str(p.sound, 400);
  }
  const overall = str(r?.overall, 1500);
  if (!overall && !sounds.some(Boolean)) throw new Error("the song model gave back nothing about the song");
  const instruments = (Array.isArray(r.instruments) ? r.instruments : [])
    .map((x) => str(x, 40))
    .filter(Boolean)
    .slice(0, 8);
  return { overall, instruments, parts: sounds, model };
}
