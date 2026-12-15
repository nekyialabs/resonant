import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmp } from "./helpers.ts";

// The agent's voice: the Play button under a reply and the voice_note tool both ask the voice
// server for the words as audio. Resonant keeps a copy so a second Play starts at once, and says
// plainly why when there's no voice to be had. A stand-in voice server answers here.

const { speech, fitForSpeech, registerSpeak, MAX_SPOKEN_CHARS, Speaking, voiceServerSpeaker, elevenLabsSpeaker } = await import("../server/speak.ts");
const { artifactServer } = await import("../server/artifacts.ts");
const { sentInfo } = await import("../server/sent-files.ts");
const auth = await import("../server/auth.ts");
const express = (await import("express")).default;
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
type VoiceServer = import("../server/listen/remote.ts").VoiceServer;

const MP3 = Buffer.from("ID3\u0003fake-mp3-bytes");

function stand(over: { connected?: boolean; state?: string; jobs?: string[]; fail?: string } = {}) {
  const asked: string[] = [];
  const server = {
    connection: over.connected === false ? null : { server: "studio-pc", url: "https://studio-pc.example:10000", on: true },
    check: async () => ({ state: over.state ?? "on", jobs: over.jobs ?? ["words", "voice"], card: null, version: "0.1.0" }),
    speak: async (input: string) => {
      asked.push(input);
      await new Promise((r) => setTimeout(r, 20));
      if (over.fail) throw new Error(over.fail);
      return MP3;
    },
  };
  return { server: server as unknown as VoiceServer, speaker: voiceServerSpeaker(server as unknown as VoiceServer), asked };
}

test("long replies are cut at the last sentence that fits", () => {
  assert.equal(fitForSpeech("  Hello   there.\n\nHi. "), "Hello there. Hi.");
  const long = "One sentence here. ".repeat(400);
  const cut = fitForSpeech(long);
  assert.ok(cut.length <= MAX_SPOKEN_CHARS);
  assert.ok(cut.endsWith("here."));
});

test("the words are made once, kept, and two presses at once share one job", async () => {
  const root = fs.mkdtempSync(path.join(tmp, "speech-"));
  const { speaker, asked } = stand();
  const [a, b] = await Promise.all([speech("Good morning.", { root, speaker }), speech("Good morning.", { root, speaker })]);
  assert.deepEqual(a, MP3);
  assert.deepEqual(b, MP3);
  assert.equal(asked.length, 1, "one job for two presses");
  assert.deepEqual(await speech("Good morning.", { root, speaker }), MP3);
  assert.equal(asked.length, 1, "the kept copy plays again without asking");
  assert.equal(fs.readdirSync(root).filter((n) => n.endsWith(".mp3")).length, 1);
  await assert.rejects(speech("   ", { root, speaker }), /nothing to say/);
});

test("the voice server is ready only when connected, answering and with a voice set up", async () => {
  const ready = (o: Parameters<typeof stand>[0]) => stand(o).speaker.ready();
  assert.deepEqual(await ready({}), { ready: true });
  assert.match((await ready({ connected: false })).why!, /No voice server is connected/);
  assert.match((await ready({ state: "paused" })).why!, /paused/);
  assert.match((await ready({ state: "off" })).why!, /isn't answering/);
  assert.match((await ready({ jobs: ["words"] })).why!, /no voice set up/);
});

// A stand-in for ElevenLabs' text-to-speech endpoint.
const eleven = { asked: [] as { voice: string; key: string; body: { text: string; model_id: string } }[] };
const elevenServer = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => chunks.push(c));
  req.on("end", () => {
    const voice = /^\/v1\/text-to-speech\/([^/?]+)\?output_format=mp3_44100_128$/.exec(req.url ?? "")?.[1];
    const key = String(req.headers["xi-api-key"] ?? "");
    if (!voice) return res.writeHead(404).end();
    if (key !== "sk_good") {
      res.writeHead(401, { "content-type": "application/json" });
      return res.end(JSON.stringify({ detail: { status: "invalid_api_key", message: "Invalid API key" } }));
    }
    if (voice !== "Voice123") {
      res.writeHead(404, { "content-type": "application/json" });
      return res.end(JSON.stringify({ detail: { status: "voice_not_found", message: "A voice with that id was not found." } }));
    }
    eleven.asked.push({ voice, key, body: JSON.parse(Buffer.concat(chunks).toString()) });
    res.writeHead(200, { "content-type": "audio/mpeg" });
    res.end(Buffer.from("ID3 eleven"));
  });
});
await new Promise<void>((r) => elevenServer.listen(0, "127.0.0.1", r));
after(() => elevenServer.close());
const elevenBase = `http://127.0.0.1:${(elevenServer.address() as AddressInfo).port}`;

test("ElevenLabs speaks with the person's own key, voice and model, and says plainly what's wrong", async () => {
  const good = elevenLabsSpeaker({ key: "sk_good", voiceId: "Voice123", model: "eleven_multilingual_v2", base: elevenBase });
  assert.deepEqual(await good.ready(), { ready: true });
  assert.equal((await good.speak("Hello, love.")).toString(), "ID3 eleven");
  assert.deepEqual(eleven.asked.at(-1)!.body, { text: "Hello, love.", model_id: "eleven_multilingual_v2" });
  await assert.rejects(elevenLabsSpeaker({ key: "sk_bad", voiceId: "Voice123", base: elevenBase }).speak("Hi."), /the API key wasn't accepted \(Invalid API key\)/);
  await assert.rejects(elevenLabsSpeaker({ key: "sk_good", voiceId: "Nobody", base: elevenBase }).speak("Hi."), /there's no voice with that id/);
  assert.match((await elevenLabsSpeaker({ key: "", voiceId: "Voice123" }).ready()).why!, /API key/);
  assert.match((await elevenLabsSpeaker({ key: "sk_good", voiceId: "" }).ready()).why!, /voice id/);
});

test("the speaking choice is kept on this machine; the key is never shown back, and off means off", async () => {
  const file = path.join(tmp, "data", `speaking-${Date.now()}.json`);
  const choice = new Speaking(file, stand().server, elevenBase);
  assert.equal(choice.info().choice, "voice-server", "the voice server is the default");
  assert.deepEqual(await choice.speaker().ready(), { ready: true });

  const info = choice.update({ choice: "elevenlabs", elevenlabs: { key: " sk_good ", voiceId: "Voice123" } });
  assert.deepEqual(info.elevenlabs, { hasKey: true, voiceId: "Voice123", model: "eleven_v4" });
  assert.equal(JSON.stringify(info).includes("sk_good"), false, "the key never goes back to the page");
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal((await choice.speaker().speak("Hi.")).toString(), "ID3 eleven");
  // A restart reads it back; changing the voice keeps the key.
  const again = new Speaking(file, stand().server, elevenBase);
  again.update({ elevenlabs: { voiceId: "Voice123", model: "eleven_flash_v2_5" } });
  assert.equal(again.info().elevenlabs.hasKey, true);
  assert.equal(again.speaker().id, "elevenlabs:Voice123:eleven_flash_v2_5", "a different voice is a different kept copy");
  assert.throws(() => again.update({ elevenlabs: { voiceId: "not a voice!" } }), /doesn't look like an ElevenLabs voice id/);
  assert.throws(() => again.update({ elevenlabs: { model: "eleven_v9" } }), /Pick one/);
  assert.throws(() => again.update({ choice: "loud" }), /choice is/);
  again.update({ elevenlabs: { key: "" } });
  assert.equal(again.info().elevenlabs.hasKey, false);

  again.update({ choice: "off" });
  assert.match((await again.speaker().ready()).why!, /switched off/);
  await assert.rejects(again.speaker().speak("Hi."), /switched off/);
});

test("the route needs a login, answers audio, and says why it can't", async () => {
  const root = fs.mkdtempSync(path.join(tmp, "speech-route-"));
  const app = express();
  app.use(express.json());
  app.post("/api/login", (req, res) => {
    auth.setSessionCookie(req, res);
    res.json({ ok: true });
  });
  registerSpeak(app, { root, speaking: new Speaking(path.join(tmp, "data", "speaking-route.json"), stand().server) });
  const broken = express();
  broken.use(express.json());
  broken.post("/api/login", (req, res) => {
    auth.setSessionCookie(req, res);
    res.json({ ok: true });
  });
  registerSpeak(broken, { root, speaking: new Speaking(path.join(tmp, "data", "speaking-broken.json"), stand({ fail: "studio-pc couldn't speak it: the voice server is paused" }).server) });
  const servers = [app.listen(0, "127.0.0.1"), broken.listen(0, "127.0.0.1")];
  await Promise.all(servers.map((s) => new Promise((resolve) => s.once("listening", resolve))));
  after(() => servers.forEach((s) => s.close()));
  const [base, brokenBase] = servers.map((s) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`);

  assert.equal((await fetch(`${base}/api/speak`)).status, 401);
  const cookie = (await fetch(`${base}/api/login`, { method: "POST" })).headers.get("set-cookie")!.split(";")[0]!;
  const post = (b: string, body: unknown) =>
    fetch(`${b}/api/speak`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });

  assert.deepEqual(await (await fetch(`${base}/api/speak`, { headers: { cookie } })).json(), { ready: true });
  const ok = await post(base, { text: "Hello, love." });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("content-type"), "audio/mpeg");
  assert.deepEqual(Buffer.from(await ok.arrayBuffer()), MP3);
  assert.equal((await post(base, { text: " " })).status, 400);
  const no = await post(brokenBase, { text: "Something new to say." });
  assert.equal(no.status, 503);
  assert.match(((await no.json()) as { error: string }).error, /paused/);

  // The choice from Settings: the page sees whether a key is kept, never the key.
  const patch = (body: unknown) => fetch(`${base}/api/speaking`, { method: "PATCH", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
  const set = (await (await patch({ choice: "elevenlabs", elevenlabs: { key: "sk_secret", voiceId: "Voice123" } })).json()) as { choice: string; elevenlabs: { hasKey: boolean } };
  assert.equal(set.choice, "elevenlabs");
  assert.equal(set.elevenlabs.hasKey, true);
  const got = await (await fetch(`${base}/api/speaking`, { headers: { cookie } })).text();
  assert.equal(got.includes("sk_secret"), false);
  assert.equal((await patch({ choice: "shout" })).status, 400);
  await patch({ choice: "off" });
  assert.equal(((await (await fetch(`${base}/api/speak`, { headers: { cookie } })).json()) as { ready: boolean }).ready, false);
});

async function mcp(server: { instance: unknown }) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await (server.instance as { connect: (t: unknown) => Promise<void> }).connect(serverSide);
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(clientSide);
  after(() => client.close());
  return async (name: string, args: Record<string, unknown> = {}) => {
    const res = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    return { text: res.content.map((c) => c.text).join("\n"), isError: Boolean(res.isError) };
  };
}

test("voice_note sends the words as a voice note card, and says why when there's no voice", async () => {
  const store = fs.mkdtempSync(path.join(tmp, "voice-note-store-"));
  const THIS = "99999999-9999-4999-8999-999999999999";
  const spoken: string[] = [];
  const call = await mcp(
    artifactServer({
      cwd: tmp,
      sessionId: () => THIS,
      sentRoot: store,
      speak: async (text) => (spoken.push(text), MP3),
    }),
  );
  const ok = await call("voice_note", { text: "Thinking of you. Back soon." });
  assert.equal(ok.isError, false);
  assert.deepEqual(spoken, ["Thinking of you. Back soon."]);
  const mark = JSON.parse(ok.text.split("\n").find((l) => l.startsWith("[resonant-file] "))!.slice("[resonant-file] ".length));
  assert.equal(mark.name, "voice-note.mp3");
  assert.equal(mark.mime, "audio/mpeg");
  assert.equal((await sentInfo(mark.id, store))?.sessionId, THIS);

  const quiet = await mcp(
    artifactServer({
      cwd: tmp,
      sentRoot: store,
      speak: async () => {
        throw new Error("No voice server is connected.");
      },
    }),
  );
  const bad = await quiet("voice_note", { text: "Hello." });
  assert.equal(bad.isError, true);
  assert.match(bad.text, /^Couldn't send the voice note: No voice server is connected\./);
});
