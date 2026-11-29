import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import { voiceText } from "./hearing.js";
import { BuiltInSpeech, recommendedSpeech, SPEECH_MODELS, speechModelInstalled } from "./listen/speech.js";

// npm run try-speech -- <audio file>              every speech model already on this machine, plus the recommended one
// npm run try-speech -- <audio file> small.en base those models (downloading any that aren't here yet)
// npm run try-speech -- <audio file> --all         every model Resonant knows (downloads a few GB the first time)
//
// Writes one recording down with each model, side by side, with how long each took, so you can
// see which one understands your voice best: your accent, how fast you talk, the words you use.
// Then pick it in Settings › General › Speech to text, on the machine that hears your voice
// messages. Your own voice message is the best sample: Resonant keeps them in data/chat-audio/.
// Run it from Resonant's folder; Resonant can keep running meanwhile. Nothing leaves the machine.

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--") && !SPEECH_MODELS[a.toLowerCase()]);
if (!file || !fs.existsSync(file)) {
  console.error(`Use: npm run try-speech -- <audio file> [${Object.keys(SPEECH_MODELS).join(" | ")} ...] [--all]`);
  process.exit(2);
}
delete process.env.RESONANT_SPEECH_MODEL;
const named = args.map((a) => a.toLowerCase()).filter((a) => SPEECH_MODELS[a]);
const ids = args.includes("--all")
  ? Object.keys(SPEECH_MODELS)
  : named.length
    ? named
    : Object.keys(SPEECH_MODELS).filter((id) => id === recommendedSpeech() || speechModelInstalled(config.dataDir, id));

console.log(`${path.basename(file)}, with ${ids.map((id) => SPEECH_MODELS[id]!.label).join(", ")}\n`);
let measured = false;
for (const id of ids) {
  const m = SPEECH_MODELS[id]!;
  if (!speechModelInstalled(config.dataDir, id)) console.log(`(getting ${m.label} first, about ${m.mb} MB)`);
  const speech = new BuiltInSpeech(config.dataDir, { want: () => id });
  const started = Date.now();
  try {
    const w = await speech.transcribe(path.resolve(file), 15 * 60);
    const took = ((Date.now() - started) / 1000).toFixed(1);
    if (w.fellBack) {
      console.log(`== ${m.label}: couldn't use it: ${w.fellBack}\n`);
      continue;
    }
    console.log(`== ${m.label} (${took} s${m.english ? ", English only" : ""}${id === recommendedSpeech() ? ", recommended" : ""})`);
    for (const s of w.segments) console.log(`${Math.floor(s.at / 60)}:${String(Math.round(s.at % 60)).padStart(2, "0")} ${s.text}`);
    if (!w.segments.length) console.log("(no words made out)");
    if (!measured && w.voice) {
      measured = true;
      console.log(`\n${voiceText(w.voice, null)}`);
    }
    console.log("");
  } catch (e) {
    console.log(`== ${m.label}: ${(e as Error).message}\n`);
  }
}
console.log("Pick the one that got your words right in Settings › General › Speech to text.");
process.exit(0);
