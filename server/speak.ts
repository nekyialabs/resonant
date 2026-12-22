import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Express, Request, Response } from "express";
import { requireAuth } from "./auth.js";
import { config } from "./config.js";
import { voiceServer } from "./voice-server-routes.js";
import type { VoiceServer } from "./listen/remote.js";
import { cloudVoice, type CloudVoice } from "./cloud-voice.js";
import type { SpeakingChoice, SpeakingInfo } from "./protocol.js";

// The agent's voice: replies read aloud from the Play button under a message, and voice notes the
// agent sends (the voice_note tool). Who speaks is one choice in Settings › Hearing › Speaking:
//
//   off           no Play button, and voice_note says speaking is off
//   voice-server  the voice set up on a connected voice server (Resonant Voice, local, free)
//   elevenlabs    ElevenLabs, with the person's own API key and voice id
//   cloud         a speech model on OpenRouter, with the person's own key (cloud-voice.ts)
//
// Both Play and voice_note come through here, so either choice works for both. Resonant keeps a
// copy of each one in data/speech/, so pressing Play again, or on the phone later, starts at once.
//
//   GET   /api/speak      { ready, why? }   whether Play can work right now
//   POST  /api/speak      { text }          the words as audio (audio/mpeg)
//   GET   /api/speaking   SpeakingInfo      the choice (never the ElevenLabs key)
//   PATCH /api/speaking   { choice?, elevenlabs?: { key?, voiceId?, model? } }

/** About four minutes of speech: longer replies are cut at a sentence. */
export const MAX_SPOKEN_CHARS = 4000;
/** Copies kept: the oldest go first past this. */
const KEEP_FILES = 400;

export const ELEVENLABS_MODELS = [
  { id: "eleven_v4", label: "Eleven v4 (most expressive)" },
  { id: "eleven_multilingual_v2", label: "Multilingual v2 (steady for long replies)" },
  { id: "eleven_v3", label: "Eleven v3" },
  { id: "eleven_flash_v2_5", label: "Flash v2.5 (quickest, cheapest)" },
];
const ELEVENLABS_DEFAULT_MODEL = ELEVENLABS_MODELS[0]!.id;
const ELEVENLABS_URL = "https://api.elevenlabs.io";

export function speechRoot(): string {
  return path.join(config.dataDir, "speech");
}

/** The words cut to what one request can carry, at the last sentence that fits. */
export function fitForSpeech(text: string, max = MAX_SPOKEN_CHARS): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  return end > max / 2 ? cut.slice(0, end + 1) : cut;
}

/** One way of turning words into the agent's voice. */
export interface Speaker {
  /** Part of the kept copy's name: a different voice is a different copy. */
  id: string;
  ready(): Promise<{ ready: boolean; why?: string }>;
  speak(words: string): Promise<Buffer>;
}

export function voiceServerSpeaker(server: VoiceServer = voiceServer, voice = "default"): Speaker {
  return {
    id: `voice-server:${server.connection?.server ?? ""}:${voice}`,
    async ready() {
      if (!server.connection) return { ready: false, why: "No voice server is connected (Settings › Hearing)." };
      const s = await server.check();
      if (s.state !== "on") return { ready: false, why: s.state === "paused" ? "The voice server is paused." : "The voice server isn't answering." };
      if (!s.jobs.includes("voice")) return { ready: false, why: "The voice server has no voice set up yet." };
      return { ready: true };
    },
    speak: (words) => server.speak(words, voice, "mp3"),
  };
}

export function elevenLabsSpeaker(opts: { key: string; voiceId: string; model?: string; base?: string }): Speaker {
  const model = opts.model || ELEVENLABS_DEFAULT_MODEL;
  return {
    id: `elevenlabs:${opts.voiceId}:${model}`,
    async ready() {
      if (!opts.key) return { ready: false, why: "Add your ElevenLabs API key in Settings › Hearing › Keys." };
      if (!opts.voiceId) return { ready: false, why: "Add the ElevenLabs voice id in Settings › Hearing › Speaking." };
      return { ready: true };
    },
    async speak(words) {
      if (!opts.key || !opts.voiceId) throw new Error((await this.ready()).why);
      let res: globalThis.Response;
      try {
        res = await fetch(`${opts.base ?? ELEVENLABS_URL}/v1/text-to-speech/${encodeURIComponent(opts.voiceId)}?output_format=mp3_44100_128`, {
          method: "POST",
          headers: { "xi-api-key": opts.key, "Content-Type": "application/json", Accept: "audio/mpeg" },
          body: JSON.stringify({ text: words, model_id: model }),
          signal: AbortSignal.timeout(30_000 + words.length * 50),
        });
      } catch (e) {
        const late = (e as Error).name === "TimeoutError";
        throw new Error(late ? "ElevenLabs didn't answer in time." : `Couldn't reach ElevenLabs: ${(e as Error).message}.`, { cause: e });
      }
      if (!res.ok) throw new Error(`ElevenLabs said no: ${await elevenLabsError(res)}`);
      return Buffer.from(await res.arrayBuffer());
    },
  };
}

async function elevenLabsError(res: globalThis.Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { detail?: string | { message?: string; status?: string } } | null;
  const d = body?.detail;
  const msg = typeof d === "string" ? d : d?.message || d?.status;
  if (res.status === 401) return `the API key wasn't accepted${msg ? ` (${msg})` : ""}.`;
  if (res.status === 404) return `there's no voice with that id${msg ? ` (${msg})` : ""}.`;
  return (msg || `HTTP ${res.status}`).slice(0, 300);
}

/** A speech model on OpenRouter (Settings › Hearing › Speaking, set to OpenRouter): the model, voice and key kept in cloud-voice.ts. */
export function cloudSpeaker(cloud: CloudVoice = cloudVoice): Speaker {
  return {
    id: cloud.speakerId,
    ready: async () => cloud.speakReady(),
    async speak(words) {
      const r = cloud.speakReady();
      if (!r.ready) throw new Error(r.why);
      try {
        return await cloud.speak(words);
      } catch (e) {
        throw new Error(`The cloud couldn't speak it: ${(e as Error).message}.`, { cause: e });
      }
    },
  };
}

const off: Speaker = {
  id: "off",
  ready: async () => ({ ready: false, why: "Speaking is switched off in Settings › Hearing › Speaking." }),
  speak: async () => {
    throw new Error("Speaking is switched off in Settings › Hearing › Speaking.");
  },
};

type Stored = { choice: SpeakingChoice; elevenlabs: { key: string; voiceId: string; model: string } };
const CHOICES: SpeakingChoice[] = ["off", "voice-server", "elevenlabs", "cloud"];

/** The choice, kept in data/speaking.json on this machine (the ElevenLabs key with it, never sent to the page). */
export class Speaking {
  private stored: Stored;
  constructor(
    private readonly file: string,
    private readonly server: VoiceServer = voiceServer,
    private readonly elevenLabsBase?: string,
    private readonly cloud: CloudVoice = cloudVoice,
  ) {
    this.stored = this.read();
  }

  private read(): Stored {
    try {
      const v = JSON.parse(fs.readFileSync(this.file, "utf8")) as Partial<Stored>;
      const el = (v.elevenlabs ?? {}) as Partial<Stored["elevenlabs"]>;
      return {
        choice: CHOICES.includes(v.choice as SpeakingChoice) ? (v.choice as SpeakingChoice) : "voice-server",
        elevenlabs: { key: String(el.key ?? ""), voiceId: String(el.voiceId ?? ""), model: String(el.model || ELEVENLABS_DEFAULT_MODEL) },
      };
    } catch {
      return { choice: "voice-server", elevenlabs: { key: "", voiceId: "", model: ELEVENLABS_DEFAULT_MODEL } };
    }
  }

  private write(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.stored, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  info(): SpeakingInfo {
    const el = this.stored.elevenlabs;
    return { choice: this.stored.choice, elevenlabs: { hasKey: Boolean(el.key), voiceId: el.voiceId, model: el.model }, elevenlabsModels: ELEVENLABS_MODELS };
  }

  /** key: a new key, or "" (or null) to forget it; left out, the kept key stays. */
  update(patch: { choice?: unknown; elevenlabs?: { key?: unknown; voiceId?: unknown; model?: unknown } }): SpeakingInfo {
    if (patch.choice !== undefined) {
      if (!CHOICES.includes(patch.choice as SpeakingChoice)) throw new Error("choice is off, voice-server, elevenlabs or cloud");
      this.stored.choice = patch.choice as SpeakingChoice;
    }
    const el = patch.elevenlabs;
    if (el) {
      if (el.key !== undefined) this.stored.elevenlabs.key = typeof el.key === "string" ? el.key.trim() : "";
      if (el.voiceId !== undefined) {
        const id = typeof el.voiceId === "string" ? el.voiceId.trim() : "";
        if (id && !/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error("That doesn't look like an ElevenLabs voice id (letters and numbers, like 21m00Tcm4TlvDq8ikWAM).");
        this.stored.elevenlabs.voiceId = id;
      }
      if (el.model !== undefined) {
        if (!ELEVENLABS_MODELS.some((m) => m.id === el.model)) throw new Error("Pick one of the ElevenLabs models offered.");
        this.stored.elevenlabs.model = el.model as string;
      }
    }
    this.write();
    return this.info();
  }

  /** Who speaks now. */
  speaker(): Speaker {
    if (this.stored.choice === "off") return off;
    if (this.stored.choice === "elevenlabs") return elevenLabsSpeaker({ ...this.stored.elevenlabs, base: this.elevenLabsBase });
    if (this.stored.choice === "cloud") return cloudSpeaker(this.cloud);
    return voiceServerSpeaker(this.server);
  }
}

/** This machine's choice. */
export const speaking = new Speaking(path.join(config.dataDir, "speaking.json"));

const keyOf = (text: string, speakerId: string) => crypto.createHash("sha256").update(`${speakerId}\n${text}`).digest("hex").slice(0, 32);

/** Jobs already asked for, so two presses (or two pages) wait for the same sound. */
const making = new Map<string, Promise<Buffer>>();

/** The words in the agent's voice, from the copy kept here or freshly made. */
export async function speech(text: string, opts: { root?: string; speaker?: Speaker } = {}): Promise<Buffer> {
  const root = opts.root ?? speechRoot();
  const speaker = opts.speaker ?? speaking.speaker();
  const words = fitForSpeech(text);
  if (!words) throw new Error("There's nothing to say.");
  const key = keyOf(words, speaker.id);
  const file = path.join(root, `${key}.mp3`);
  try {
    const kept = await fs.promises.readFile(file);
    void fs.promises.utimes(file, new Date(), new Date()).catch(() => {});
    return kept;
  } catch {
    /* not made yet */
  }
  const already = making.get(key);
  if (already) return already;
  const job = (async () => {
    const audio = await speaker.speak(words);
    await fs.promises.mkdir(root, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.promises.writeFile(tmp, audio);
    await fs.promises.rename(tmp, file);
    void tidy(root);
    return audio;
  })();
  making.set(key, job);
  try {
    return await job;
  } finally {
    making.delete(key);
  }
}

/** Keep the newest copies only. */
async function tidy(root: string, keep = KEEP_FILES): Promise<void> {
  try {
    const names = (await fs.promises.readdir(root)).filter((n) => n.endsWith(".mp3"));
    if (names.length <= keep) return;
    const dated = await Promise.all(names.map(async (n) => ({ n, at: (await fs.promises.stat(path.join(root, n))).mtimeMs })));
    dated.sort((a, b) => b.at - a.at);
    await Promise.all(dated.slice(keep).map(({ n }) => fs.promises.rm(path.join(root, n), { force: true })));
  } catch {
    /* a tidy that fails tries again next time */
  }
}

export function registerSpeak(app: Express, opts: { root?: string; speaking?: Speaking } = {}): void {
  const choice = () => opts.speaking ?? speaking;
  app.get("/api/speak", requireAuth, async (_req: Request, res: Response) => {
    res.json(await choice().speaker().ready());
  });
  app.post("/api/speak", requireAuth, async (req: Request, res: Response) => {
    const text = typeof req.body?.text === "string" ? req.body.text : "";
    if (!text.trim()) return void res.status(400).json({ error: "There's nothing to say." });
    try {
      const audio = await speech(text, { root: opts.root, speaker: choice().speaker() });
      res.set("Content-Type", "audio/mpeg").set("Cache-Control", "private, max-age=86400").send(audio);
    } catch (e) {
      res.status(503).json({ error: (e as Error).message || "Couldn't speak it." });
    }
  });
  app.get("/api/speaking", requireAuth, (_req: Request, res: Response) => {
    res.json(choice().info());
  });
  app.patch("/api/speaking", requireAuth, (req: Request, res: Response) => {
    try {
      res.json(choice().update((req.body ?? {}) as Parameters<Speaking["update"]>[0]));
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });
}
