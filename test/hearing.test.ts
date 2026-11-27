import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.ts";

const { Hearing, fromListen, heardText, hearAttachments, hearMusicEars, isHeard, wantsPicture } = await import("../server/hearing.ts");
const { HomeStore } = await import("../server/home.ts");
const { describe } = await import("../server/home-tools.ts");
const { cleanAttachments, toContent } = await import("../server/prompt.ts");

const FAKE = path.resolve("test/fake-hear-music.mjs");
const wav = Buffer.from("RIFF fake audio").toString("base64");

/** Runs the stand-in hear-music through node, as if it were installed. */
function withFake<T>(fn: () => Promise<T>): Promise<T> {
  const before = process.env.HEAR_MUSIC;
  process.env.HEAR_MUSIC = `${process.execPath} ${FAKE}`;
  return fn().finally(() => {
    if (before === undefined) delete process.env.HEAR_MUSIC;
    else process.env.HEAR_MUSIC = before;
  });
}

test("hear-music's answer becomes what Clod keeps, and words Claude reads", () => {
  const h = fromListen({
    summary: "0:49 of audio: mostly music (97%). Instruments: glockenspiel and piano. G minor, about 152 bpm.",
    duration: 49.2,
    mix: { music: 0.97 },
    voices: [],
    instruments: [{ label: "Glockenspiel" }, { label: "Piano" }],
    genres: [{ label: "Classical music" }],
    sounds: [{ label: "Dog", details: ["Bark"], times: [[6.2, 7.7], [20, 21]] }],
    music_analysis: { tempo_bpm: 151.8, key: { tonic: "G", mode: "minor", confidence: 0.71 } },
  });
  assert.equal(h.tempo, 152);
  assert.equal(h.key, "G minor");
  assert.deepEqual(h.instruments, ["Glockenspiel", "Piano"]);
  assert.deepEqual(h.sounds[0], { label: "Dog", details: ["Bark"], at: [6.2, 20] });
  const words = heardText(h);
  assert.match(words, /^What Clod heard .*: 0:49 of audio/);
  assert.match(words, /Sounds: Dog \(Bark\) at 0:06, 0:20/);
  assert.match(words, /Instruments \(a first guess\): Glockenspiel, Piano/);
  assert.equal(heardText({ error: "hear-music isn't installed on this machine.", heardAt: "" }), "Clod couldn't listen to it: hear-music isn't installed on this machine.");
  assert.throws(() => fromListen({ nope: true }), /doesn't understand/);
});

test("a hear-music command (HEAR_MUSIC) listens one file at a time, and says plainly when it can't", async () => {
  const calls: string[][] = [];
  const hearing = new Hearing(
    hearMusicEars("python3 -m hear_music", async (cmd, args) => {
      calls.push([cmd, ...args]);
      if (args.includes("--help")) return "usage: hear-music listen [-h] input";
      if (args.some((a) => a.includes("broken"))) throw new Error("ffmpeg couldn't read that file");
      return JSON.stringify({ summary: `heard ${path.basename(args[3]!)}`, duration: 3, mix: {} });
    }),
  );
  const st = await hearing.status();
  assert.equal(st.available, true);
  assert.equal(st.command, "python3 -m hear_music");
  const [a, b, c] = await Promise.all([hearing.hear("one.wav"), hearing.hear("broken.wav"), hearing.hear("two.wav")]);
  assert.ok(isHeard(a) && a.summary === "heard one.wav");
  assert.ok(!isHeard(b) && /ffmpeg couldn't read/.test(b.error));
  assert.ok(isHeard(c) && c.summary === "heard two.wav");
  assert.ok(calls.filter((x) => x.includes("--max-seconds")).length === 3);
  assert.ok(calls.every((x) => x[0] === "python3" && x[1] === "-m"));

  const none = new Hearing(hearMusicEars("hear-music", async () => {
    throw new Error("not found");
  }));
  const down = await none.status();
  assert.equal(down.available, false);
  assert.match(down.reason!, /didn't answer: not found/);
  const r = await none.hear("x.wav");
  assert.ok(!isHeard(r) && /didn't answer/.test(r.error));

  const old = new Hearing(hearMusicEars("hear-music", async () => {
    throw new Error("hear-music: error: argument command: invalid choice: 'listen'");
  }));
  assert.match((await old.status()).reason!, /too old/);
});

test("audio sent in chat is saved on the machine and reaches Claude as what Clod heard", async () => {
  const files = cleanAttachments([
    { kind: "audio", name: "garden.m4a", mediaType: "audio/mp4", data: wav },
    { kind: "text", name: "notes.txt", mediaType: "text/plain", data: "beds" },
  ]);
  assert.throws(() => cleanAttachments([{ kind: "audio", name: "x.exe", mediaType: "application/octet-stream", data: wav }]), /not an audio file/);
  const dir = fs.mkdtempSync(path.join(tmp, "chat-audio-"));
  const out = await withFake(() => hearAttachments(files, new Hearing(), dir));
  assert.equal(out.length, 2);
  assert.equal(out[0]!.kind, "text");
  assert.equal(out[0]!.name, "garden.m4a · heard");
  assert.match(out[0]!.data, /Audio file "garden.m4a" \(0:12\), sent by the person\. Saved on this machine at .*\.m4a\./);
  assert.match(out[0]!.data, /What Clod heard .*mostly speech/);
  assert.match(out[0]!.data, /Sounds: Dog \(Bark\) at 0:06; Rain at 0:00/);
  assert.equal(out[1]!.name, "notes.txt");
  const saved = fs.readdirSync(dir);
  assert.equal(saved.length, 1);
  assert.ok(saved[0]!.endsWith(".m4a"));
  assert.doesNotMatch(out[0]!.data, /picture of the sound/, "speech gets no picture");
  // Audio never goes to Claude as audio.
  const content = toContent("listen", [files[0]!]);
  assert.deepEqual(content, [{ type: "text", text: "listen" }]);
});

test("a voice note on Home gets heard, and notes heard before a failure can be tried again", async () => {
  const dir = fs.mkdtempSync(path.join(tmp, "home-hear-"));
  const store = new HomeStore(dir);
  const queued: string[] = [];
  store.onAudioNote = (note) => queued.push(note.id);
  const file = store.saveFile("hello.webm", "audio/webm", Buffer.from("not really audio"));
  const note = store.addNote({ from: "you", text: "for you", audio: file });
  store.addNote({ from: "you", text: "no audio" });
  assert.deepEqual(queued, [note.id], "only notes with audio are listened to");
  assert.deepEqual(store.unheard().map((n) => n.id), [note.id]);

  const heard = await withFake(() => new Hearing().hear(store.filePath(file.id)!));
  assert.ok(store.setHeard(note.id, heard));
  const kept = store.get().notes.find((n) => n.id === note.id)!;
  assert.ok(isHeard(kept.heard) && /dog \(bark\)/.test(kept.heard.summary));
  assert.deepEqual(store.unheard(), []);

  // A failure is kept so the page can say why, and is retried later.
  store.setHeard(note.id, { error: "hear-music isn't installed on this machine.", heardAt: new Date().toISOString() });
  assert.deepEqual(store.unheard().map((n) => n.id), [note.id]);
  assert.equal(store.setHeard("000000000000", heard), false);
  // It survives a restart.
  assert.ok(!isHeard(new HomeStore(dir).get().notes.find((n) => n.id === note.id)!.heard));
});

test("music sent in chat also reaches Claude as a picture of the sound", async () => {
  const song = Buffer.from("RIFF song").toString("base64");
  const files = cleanAttachments([{ kind: "audio", name: "tune.mp3", mediaType: "audio/mpeg", data: song }]);
  const dir = fs.mkdtempSync(path.join(tmp, "chat-song-"));
  const out = await withFake(() => hearAttachments(files, new Hearing(), dir));
  assert.deepEqual(out.map((f) => [f.kind, f.name]), [["text", "tune.mp3 · heard"], ["image", "tune.mp3 · picture"]]);
  assert.match(out[0]!.data, /mostly music/);
  assert.match(out[0]!.data, /A picture of the sound is attached, saved at .*\.mp3\.picture\.png\./);
  assert.equal(out[1]!.mediaType, "image/png");
  assert.ok(Buffer.from(out[1]!.data, "base64").subarray(1, 4).toString() === "PNG");
  const blocks = toContent("what is this?", out);
  assert.deepEqual(blocks.map((b) => b.type), ["text", "document", "image"]);
});

test("hear-music draws with visualize, else the plain spectrogram, and only music gets a picture", async () => {
  const dir = fs.mkdtempSync(path.join(tmp, "pictures-"));
  const tried: string[] = [];
  const ears = (works: string[], mix: Record<string, number> = { music: 0.9 }) =>
    hearMusicEars("hear-music", async (_cmd, args) => {
      if (args.includes("--help")) return "usage: hear-music listen";
      const how = args[0]!;
      if (how === "listen") return JSON.stringify({ summary: "a tune", duration: 3, mix });
      tried.push(how);
      if (!works.includes(how)) throw new Error(`${how} failed`);
      fs.writeFileSync(args[args.indexOf("--out") + 1]!, "png");
      return "{}";
    });
  const file = (name: string) => path.join(dir, name);
  const a = await new Hearing(ears(["visualize", "spectrogram"])).hear(file("a.wav"), true);
  assert.ok(isHeard(a) && a.picture === `${file("a.wav")}.picture.png`);
  assert.deepEqual(tried.splice(0), ["visualize"]);
  const b = await new Hearing(ears(["spectrogram"])).hear(file("b.wav"), true);
  assert.ok(isHeard(b) && b.picture === `${file("b.wav")}.picture.png`);
  assert.deepEqual(tried.splice(0), ["visualize", "spectrogram"]);
  const c = await new Hearing(ears([])).hear(file("c.wav"), true);
  assert.ok(isHeard(c) && !c.picture);
  assert.ok(!fs.existsSync(`${file("c.wav")}.picture.png`));
  tried.splice(0);
  const talk = await new Hearing(ears(["visualize"], { speech: 0.9 })).hear(file("d.wav"), true);
  assert.ok(isHeard(talk) && !talk.picture);
  assert.deepEqual(tried, [], "speech isn't drawn");
  assert.equal(wantsPicture(fromListen({ summary: "song", mix: { singing: 0.2, music: 0.2 } })), true);
});

test("look shows where a Home note's audio is, and its picture, so Claude can work with them", async () => {
  const dir = fs.mkdtempSync(path.join(tmp, "home-look-"));
  const store = new HomeStore(dir);
  const file = store.saveFile("tune.wav", "audio/wav", Buffer.from("RIFF song"));
  const note = store.addNote({ from: "you", text: "listen", audio: file });
  const at = (fid: string) => store.filePath(fid);
  // A plain substring check: a Windows path's backslashes would be read as escapes in a RegExp.
  assert.ok(describe(store.get(), at).includes(`file: ${store.filePath(file.id)} heard: (Clod is still listening)`));
  const heard = await withFake(() => new Hearing().hearWithPicture(store.filePath(file.id)!));
  assert.ok(isHeard(heard) && heard.picture === `${store.filePath(file.id)}.picture.png`);
  store.setHeard(note.id, heard);
  const look = describe(store.get(), at);
  assert.match(look, /heard: ".*mostly music/);
  assert.match(look, /picture of the sound: .*\.picture\.png \(Read it to see it\)/);
  // Removing the note takes its picture with it.
  store.removeNote(note.id);
  assert.ok(!fs.existsSync(heard.picture!));
});

// Speech to text (server/listen/speech.ts): a stand-in Whisper, so these run without the model.
const { heardWords } = await import("../web/src/transcript.ts");

/** Ears that hear whatever mix the file's name says: "talk", "song" or "rain". */
const namedEars = {
  locate: async () => ({ command: "test ears" }),
  listen: async (file: string) => {
    const name = path.basename(file);
    const mix = name.includes("talk") ? { speech: 0.8, quiet: 0.2 } : name.includes("song") ? { music: 0.9, singing: 0.6 } : { other: 1 };
    return { raw: { summary: `heard ${name}`, duration: 12, mix, voices: [] }, draw: async () => false, layout: null };
  },
};

function fakeSpeech(opts: { fail?: string; broken?: boolean } = {}) {
  const asked: string[] = [];
  return {
    asked,
    locate: async () => (opts.fail ? { reason: opts.fail } : { command: "Whisper test on this machine" }),
    transcribe: async (file: string) => {
      asked.push(path.basename(file));
      if (opts.broken) throw new Error("the recognizer fell over");
      return {
        text: "Water the tomatoes. Then check the beds.",
        segments: [
          { at: 0.4, end: 2.1, text: "Water the tomatoes." },
          { at: 65.2, end: 67, text: "Then check the beds." },
        ],
        language: "en",
        model: "Whisper test",
      };
    },
  };
}

test("talk is written down for Claude, with when each part starts; sounds without voices aren't", async () => {
  const speech = fakeSpeech();
  const hearing = new Hearing(namedEars, speech);
  const st = await hearing.status();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(hearing.known?.words, { available: true, command: "Whisper test on this machine", reason: null });
  assert.equal(st.available, true);

  const talk = await hearing.hear("/x/talk.wav");
  assert.ok(isHeard(talk) && talk.words?.segments.length === 2);
  const text = heardText(talk);
  assert.match(text, /^What Clod heard \(a sound model names the sounds, and Whisper writes down the words\): heard talk.wav/);
  assert.match(text, /\nWords \(Whisper test on this machine, en; may have mistakes\):\n0:00 Water the tomatoes\.\n1:05 Then check the beds\.$/);

  const rain = await hearing.hear("/x/rain.wav");
  assert.ok(isHeard(rain) && !rain.words && !rain.wordsError);
  assert.deepEqual(speech.asked, ["talk.wav"], "only files with voices are written down");

  const song = await hearing.hear("/x/song.wav");
  assert.ok(isHeard(song));
  assert.match(heardText(song), /Words \(Whisper test on this machine, en; sung, so less sure; may have mistakes\)/);

  // The page reads the words back out of what Claude got.
  assert.deepEqual(heardWords(text), {
    words: [
      { at: "0:00", text: "Water the tomatoes." },
      { at: "1:05", text: "Then check the beds." },
    ],
    wordsNote: "Whisper test, en; may have mistakes",
  });
  assert.deepEqual(heardWords("What Clod heard (x): y\nWords (Whisper base on this machine; may have mistakes): Hello there."), {
    words: [{ at: null, text: "Hello there." }],
    wordsNote: "Whisper base; may have mistakes",
  });
  assert.deepEqual(heardWords("What Clod heard (a sound model; it names sounds): rain"), {});
});

test("when the words can't be written down, the sounds still come through, with why", async () => {
  const missing = new Hearing(namedEars, fakeSpeech({ fail: "Clod couldn't get its speech model (HTTP 404)." }));
  const a = await missing.hear("/x/talk.wav");
  assert.ok(isHeard(a) && a.summary === "heard talk.wav" && !a.words);
  assert.match(heardText(a), /\nWords: Clod couldn't write down what was said: Clod couldn't get its speech model \(HTTP 404\)\.$/);
  assert.deepEqual(heardWords(heardText(a)), { words: [], wordsNote: "Couldn't write down the words: Clod couldn't get its speech model (HTTP 404)." });

  const broken = await new Hearing(namedEars, fakeSpeech({ broken: true })).hear("/x/talk.wav");
  assert.ok(isHeard(broken) && broken.wordsError === "the recognizer fell over");
});

test("words a hear-music listen wrote down itself are kept, and Clod doesn't write them again", async () => {
  const speech = fakeSpeech();
  const hearing = new Hearing(hearMusicEars(`${process.execPath} ${FAKE}`), speech);
  const heard = await hearing.hear(path.join(tmp, "garden.wav"));
  assert.ok(isHeard(heard), JSON.stringify(heard));
  assert.equal(heard.words?.model, "Whisper tiny");
  assert.deepEqual(heard.words?.segments.map((s) => [s.at, s.text]), [[0.4, "The tomatoes need water before the rain."], [8.1, "Can you check the beds?"]]);
  assert.deepEqual(speech.asked, []);
});
