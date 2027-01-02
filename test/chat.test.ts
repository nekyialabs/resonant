import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { tmp } from "./helpers.ts";

// The conversation's extras: reactions both ways, reply-to, regenerate, the context gauge,
// the compaction line, keeping a reply. The live parts run end to end over a WebSocket with
// the stand-in Claude Code (test/fake-claude/claude.mjs), as in hub.test.ts.
process.env.RESONANT_CLAUDE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-claude", "claude.mjs");

const express = (await import("express")).default;
const auth = await import("../server/auth.ts");
const { WebSocketServer, WebSocket } = await import("ws");
const { Hub } = await import("../server/hub.ts");
const { registerChat } = await import("../server/chat-routes.ts");
const { cleanEmoji, findPrompt, mergePrompts, personsMessage, promptText, setReaction, sessionReactions } = await import("../server/reactions.ts");
const { withReply, withNotes, cleanReplyTo } = await import("../server/prompt.ts");
const { pendingNotes, replyTitle } = await import("../server/library.ts");
const { toContextInfo, contextReport, wantsWindow, windowWords } = await import("../server/context.ts");
const { updateSettings, contextNote } = await import("../server/clod-settings.ts");
const { getSessionMessages } = await import("../server/sdk.ts");
const { Transcript, splitReply, toBlocks } = await import("../web/src/transcript.ts");

const work = path.join(tmp, "chat-work");
fs.mkdirSync(work, { recursive: true });

// ---- pieces ----

test("only one emoji goes in as a reaction", () => {
  for (const ok of ["❤️", "👍", "🎉", "👩🏽‍💻", "🇬🇧", "✨"]) assert.equal(cleanEmoji(ok), ok, ok);
  for (const bad of ["", "a", "ok 👍", "<b>", "12", "❤️❤️❤️❤️❤️❤️❤️❤️❤️❤️❤️❤️❤️", 5, null]) assert.equal(cleanEmoji(bad), null, String(bad));
});

test("reactions toggle, per side, and the last one off clears the message", async () => {
  const s = "44444444-4444-4444-8444-444444444444";
  let r = await setReaction(s, "msg-1", "you", "❤️");
  assert.deepEqual(r.reactions, { you: ["❤️"] });
  r = await setReaction(s, "msg-1", "claude", "🎉", true);
  assert.deepEqual(r.reactions, { you: ["❤️"], claude: ["🎉"] });
  r = await setReaction(s, "msg-1", "claude", "🎉", true);
  assert.equal(r.changed, false);
  r = await setReaction(s, "msg-1", "you", "❤️");
  assert.deepEqual(r.reactions, { claude: ["🎉"] });
  await setReaction(s, "msg-1", "claude", "🎉", false);
  assert.deepEqual(await sessionReactions(s), {});
});

test("Claude's react tool finds the person's message: latest, n back, by id, or by a quote", () => {
  const prompts = [
    { uuid: "p1", text: "Plan the tomato beds, please" },
    { uuid: "p2", text: "Make them south facing" },
    { uuid: "p3", text: "Thank you!" },
  ];
  assert.equal(findPrompt(prompts, undefined)?.uuid, "p3");
  assert.equal(findPrompt(prompts, "last")?.uuid, "p3");
  assert.equal(findPrompt(prompts, "last-2")?.uuid, "p2");
  assert.equal(findPrompt(prompts, "p1")?.uuid, "p1");
  assert.equal(findPrompt(prompts, '"tomato beds"')?.uuid, "p1");
  assert.equal(findPrompt(prompts, "SOUTH facing")?.uuid, "p2");
  assert.equal(findPrompt(prompts, "zucchini"), null);
  assert.equal(findPrompt([], "last"), null);
});

test("react: a voice message is one of the person's messages, a routine's run isn't (#29)", () => {
  const voice = (data: string) => [{ type: "document", source: { type: "text", media_type: "text/plain", data }, title: "Voice message · heard" }];
  const heard = "A voice message (0:12), recorded by the person and sent to you in chat. Saved on this machine at /d/a.m4a.\nWhat Resonant heard: Words only.";
  assert.equal(personsMessage(voice(`${heard}\nWords (Parakeet TDT 0.6B on this machine, en; may have mistakes): Good morning, the kettle is on.`)), "(voice message) Good morning, the kettle is on.");
  // Longer talk comes a line per stretch, each with when it starts: the quote is just the words.
  assert.equal(personsMessage(voice(`${heard}\nWords (Parakeet TDT 0.6B on this machine; may have mistakes):\n0:00 Good morning.\n0:04 The kettle is on.`)), "(voice message) Good morning. The kettle is on.");
  assert.equal(personsMessage(voice(`${heard}\nWords (Whisper base on this machine; may have mistakes): none made out.`)), "(voice message)");
  // Typed words with it come first.
  assert.equal(personsMessage([{ type: "text", text: "Listen to this" }, ...voice(`${heard}\nWords (x; may have mistakes): hello`)]), "Listen to this\n\n(voice message) hello");
  // An audio file that isn't a voice message, a routine's run, and tool results aren't.
  assert.equal(personsMessage(voice('Audio file "song.mp3" (3:10), sent by the person.')), "");
  assert.equal(personsMessage('[Resonant · "Morning check" · scheduled run]\n\nSay good morning.'), "");
  assert.equal(personsMessage('[Clod · "Morning check" · timer]\n\nSay good morning.'), "");
  assert.equal(personsMessage([{ type: "tool_result", tool_use_id: "t", content: "ok" }]), "");
  assert.equal(personsMessage("Plan the beds"), "Plan the beds");
});

test("react: a message sent while Claude worked stays where it came, not after everything saved since (#29)", () => {
  const p = (uuid: string) => ({ uuid, text: uuid });
  // s1 and s2 saved; "steer" went in mid-turn after s1 (kept as a note on the turn, never saved as a message), then s2.
  assert.deepEqual(
    mergePrompts([p("s1"), p("s2")], [p("s1"), p("steer"), p("s2")]).map((x) => x.uuid),
    ["s1", "steer", "s2"],
  );
  assert.equal(findPrompt(mergePrompts([p("s1"), p("s2")], [p("s1"), p("steer"), p("s2")]), undefined)?.uuid, "s2");
  // Before the first saved one this process saw, it goes just before it.
  assert.deepEqual(mergePrompts([p("old"), p("s1")], [p("steer"), p("s1")]).map((x) => x.uuid), ["old", "steer", "s1"]);
  // Not saved yet (the turn just started): after everything.
  assert.deepEqual(mergePrompts([p("old")], [p("new")]).map((x) => x.uuid), ["old", "new"]);
  assert.deepEqual(mergePrompts([p("old"), p("s1")], [p("s1"), p("new")]).map((x) => x.uuid), ["old", "s1", "new"]);
  assert.deepEqual(mergePrompts([], []), []);
});

test("a reply quotes its message for Claude, and the page reads the quote back", () => {
  const reply = cleanReplyTo({ uuid: "a-1", role: "assistant", text: "Three beds,\n south facing." })!;
  assert.deepEqual(reply, { uuid: "a-1", role: "assistant", text: "Three beds, south facing." });
  assert.equal(cleanReplyTo({ uuid: "bad id!" }), undefined);
  const content = withReply("Why south?", reply);
  assert.equal(content, '<resonant-reply to="a-1" of="your message">Three beds, south facing.</resonant-reply>\nWhy south?');
  // Side panel notes go in front of the quote, and the page takes both off again.
  const prompt = withNotes('<resonant-note say="Reverted a.ts">The person reverted a.ts.</resonant-note>\n\n', content);
  const split = splitReply(prompt.content.toString().replace(/^<resonant-note[\s\S]*?<\/resonant-note>\s*/, ""));
  assert.deepEqual(split, { replyTo: { uuid: "a-1", role: "assistant", text: "Three beds, south facing." }, text: "Why south?" });
  assert.equal(promptText(prompt.content), "Why south?");
  // A "/" command must stay first, so it goes without the quote.
  assert.equal(withReply("/compact", reply), "/compact");
  // Quoting your own message says so.
  assert.match(String(withReply("more", { uuid: "u-1", role: "user", text: "x" })), /of="their message"/);
});

test("a reply to words picked from a message says it's part of it, both ways", () => {
  const reply = cleanReplyTo({ uuid: "a-1", role: "assistant", text: "south\n facing", part: true })!;
  assert.deepEqual(reply, { uuid: "a-1", role: "assistant", text: "south facing", part: true });
  // Only a real true counts, and an empty quote isn't a part of anything.
  assert.equal(cleanReplyTo({ uuid: "a-1", role: "assistant", text: "x", part: "yes" })!.part, undefined);
  assert.equal(cleanReplyTo({ uuid: "a-1", role: "assistant", text: "  ", part: true })!.part, undefined);
  const content = withReply("Why south?", reply);
  assert.equal(content, '<resonant-reply to="a-1" of="part of your message">south facing</resonant-reply>\nWhy south?');
  assert.deepEqual(splitReply(String(content)), { replyTo: { uuid: "a-1", role: "assistant", text: "south facing", part: true }, text: "Why south?" });
  const own = String(withReply("more", { uuid: "u-1", role: "user", text: "x", part: true }));
  assert.match(own, /of="part of their message"/);
  assert.deepEqual(splitReply(own).replyTo, { uuid: "u-1", role: "user", text: "x", part: true });
});

test("the transcript: prompts carry their id and time, a reply its quote, compaction a line", () => {
  const t = new Transcript();
  t.add({ type: "user", uuid: "u1", timestamp: "2026-11-25T09:00:00Z", message: { role: "user", content: "Plan the beds" } }, false);
  t.add({ type: "assistant", uuid: "a1", timestamp: "2026-11-25T09:00:05Z", message: { role: "assistant", content: [{ type: "text", text: "Three beds." }] } }, false);
  t.add({ type: "user", uuid: "s1", isCompactSummary: true, message: { role: "user", content: "This session is being continued from a previous conversation that ran out of context." } }, false);
  t.add({ type: "user", local: true, uuid: "u2", message: { role: "user", content: '<resonant-note say="">The person reacted ❤️ to your message (id a1).</resonant-note>\n\n<resonant-reply to="a1" of="your message">Three beds.</resonant-reply>\nWhy three?' } }, true);
  const [u1, a1, compact, u2] = t.items;
  assert.equal(u1.kind === "user" && u1.at, Date.parse("2026-11-25T09:00:00Z"));
  assert.equal(a1.kind === "assistant" && a1.uuid, "a1");
  assert.equal(compact.kind, "compact");
  // The reaction note has nothing to say on the page: no dim line for it.
  assert.equal(t.items.length, 4);
  assert.ok(u2.kind === "user" && u2.uuid === "u2" && u2.text === "Why three?" && u2.replyTo?.uuid === "a1");
  assert.ok(u2.kind === "user" && typeof u2.at === "number");
  // Live compaction: a row while it runs, then the token counts.
  t.add({ type: "system", subtype: "status", status: "compacting", uuid: "st1" }, true);
  assert.ok(t.items.at(-1)?.kind === "compact" && (t.items.at(-1) as { active?: boolean }).active);
  t.add({ type: "system", subtype: "compact_boundary", uuid: "cb1", compact_metadata: { trigger: "auto", pre_tokens: 180000, post_tokens: 12000 } }, true);
  const live = t.items.at(-1) as { kind: string; active?: boolean; before?: number; after?: number; auto?: boolean };
  assert.deepEqual([live.kind, live.active, live.before, live.after, live.auto], ["compact", false, 180000, 12000, true]);
});

test("Regenerate drops the last turn from the page, and thinking can be hidden", () => {
  const t = new Transcript();
  t.add({ type: "user", uuid: "u1", message: { role: "user", content: "one" } }, false);
  t.add({ type: "assistant", uuid: "a1", message: { role: "assistant", content: [{ type: "text", text: "first" }] } }, false);
  t.add({ type: "user", uuid: "u2", message: { role: "user", content: "two" } }, false);
  t.add({ type: "assistant", uuid: "a2", message: { role: "assistant", content: [{ type: "thinking", thinking: "hmm" }, { type: "text", text: "second" }] } }, false);
  assert.equal(t.dropLastTurn(), true);
  assert.deepEqual(t.items.map((i) => i.kind), ["user", "assistant"]);
  // The same prompt can come back once its turn starts again.
  assert.equal(t.add({ type: "user", local: true, uuid: "u3", message: { role: "user", content: "two" } }, true), true);
  t.add({ type: "assistant", uuid: "a3", message: { role: "assistant", content: [{ type: "thinking", thinking: "hmm" }, { type: "tool_use", id: "r1", name: "mcp__resonant__react", input: { emoji: "👍" } }, { type: "text", text: "again" }] } }, true);
  const shown = toBlocks(t.items, false);
  const work = shown.find((b) => b.kind === "work") as { items: { kind: string }[] } | undefined;
  // Claude's reactions show on the message, not as a step.
  assert.deepEqual(work?.items.map((i) => i.kind), ["thinking"]);
  assert.equal(toBlocks(t.items, false, { hideThinking: true }).some((b) => b.kind === "work"), false);
});

test("the gauge reads Claude Code's context usage", () => {
  assert.deepEqual({ ...toContextInfo({ totalTokens: 170_000, rawMaxTokens: 200_000, maxTokens: 180_000, percentage: 85, model: "claude-opus-5-5" }), at: 0 }, { used: 170_000, max: 200_000, percent: 85, model: "claude-opus-5-5", at: 0 });
  assert.equal(toContextInfo({ totalTokens: 1, rawMaxTokens: 0 }), null);
  assert.equal(toContextInfo(null), null);
});

// What real Claude Code answers (trimmed), so the breakdown is read the way it's sent.
const REAL_USAGE = {
  categories: [
    { id: "system_prompt", name: "System prompt", tokens: 5048, color: "promptBorder", kind: "used" },
    { id: "system_tools", name: "System tools", tokens: 22448, color: "inactive", kind: "used" },
    { id: "system_tools_deferred", name: "System tools (deferred)", tokens: 23421, color: "inactive", isDeferred: true, kind: "deferred" },
    { id: "mcp_tools", name: "MCP tools", tokens: 3100, color: "cyan", kind: "used" },
    { id: "memory_files", name: "Memory files", tokens: 2100, color: "claude", kind: "used" },
    { id: "skills", name: "Skills", tokens: 2446, color: "warning", kind: "used" },
    { id: "messages", name: "Messages", tokens: 90000, color: "purple", kind: "used" },
    { id: "autocompact_buffer", name: "Autocompact buffer", tokens: 33000, color: "inactive", kind: "buffer" },
    { id: "free_space", name: "Free space", tokens: 341858, color: "promptBorder", kind: "free" },
    { name: "Something new", tokens: 0, color: "x", kind: "used" },
  ],
  totalTokens: 125142,
  maxTokens: 500000,
  rawMaxTokens: 500000,
  percentage: 25,
  model: "claude-opus-5-5",
  autoCompactThreshold: 467000,
  isAutoCompactEnabled: true,
  memoryFiles: [
    { path: "C:\\Users\\me\\.claude\\CLAUDE.md", type: "User", tokens: 1300 },
    { path: "/work/garden/CLAUDE.md", type: "Project", tokens: 800 },
  ],
  mcpTools: [
    { name: "mcp__resonant__artifact", serverName: "resonant", tokens: 1600, isLoaded: true },
    { name: "mcp__resonant__context", serverName: "resonant", tokens: 300 },
    { name: "mcp__home__look", serverName: "home", tokens: 1200, isLoaded: true },
    { name: "mcp__routines__add", serverName: "routines", tokens: 900, isLoaded: false },
  ],
  skills: { totalSkills: 2, includedSkills: 2, tokens: 2446, skillFrontmatter: [{ name: "loop", source: "built-in", tokens: 115 }, { name: "dataviz", source: "built-in", tokens: 482 }] },
  messageBreakdown: {
    toolCallTokens: 9000, toolResultTokens: 50000, attachmentTokens: 1000, assistantMessageTokens: 20000, userMessageTokens: 10000, redirectedContextTokens: 0, unattributedTokens: 0,
    toolCallsByType: [{ name: "Bash", callTokens: 4000, resultTokens: 8000 }, { name: "Read", callTokens: 1000, resultTokens: 30000 }],
    attachmentsByType: [],
  },
};

test("the breakdown reads Claude Code's rows: in use, then the reserve, then free; deferred set aside", () => {
  const info = toContextInfo(REAL_USAGE)!;
  assert.deepEqual(
    info.parts!.map((p) => [p.id, p.tokens, p.kind]),
    [
      ["system_prompt", 5048, "used"],
      ["system_tools", 22448, "used"],
      ["mcp_tools", 3100, "used"],
      ["memory_files", 2100, "used"],
      ["skills", 2446, "used"],
      ["messages", 90000, "used"],
      ["buffer", 33000, "buffer"],
      ["free", 341858, "free"],
    ],
  );
  assert.equal(info.deferred, 23421);
  assert.equal(info.compactAt, 467000);
  assert.deepEqual(info.memory, [{ name: ".claude/CLAUDE.md", tokens: 1300 }, { name: "garden/CLAUDE.md", tokens: 800 }]);
  // Only tools in the window count; one waiting behind tool search doesn't.
  assert.deepEqual(info.mcp, [{ name: "resonant", tokens: 1900 }, { name: "home", tokens: 1200 }]);
  assert.deepEqual(info.skills?.map((s) => s.name), ["dataviz", "loop"]);
  assert.deepEqual(info.messages, { you: 10000, replies: 20000, toolCalls: 9000, toolResults: 50000, attachments: 1000, other: 0, byTool: [{ name: "Read", tokens: 31000 }, { name: "Bash", tokens: 12000 }] });
  // An older Claude Code without rows still gives the gauge.
  assert.equal(toContextInfo({ totalTokens: 5, rawMaxTokens: 10 })!.parts, undefined);
  assert.equal(toContextInfo({ ...REAL_USAGE, isAutoCompactEnabled: false })!.compactAt, null);
});

test("the agent hears how full it is past half by default, every time, or never", () => {
  const info = toContextInfo(REAL_USAGE)!;
  const half = { ...info, percent: 50 };
  assert.equal(contextNote(), "half");
  assert.equal(wantsWindow("half", info), false);
  assert.equal(wantsWindow("half", half), true);
  assert.equal(wantsWindow("always", info, info.percent), true);
  assert.equal(wantsWindow("off", half), false);
  assert.equal(wantsWindow("always", null), false);
  // Said once, it's said again when it has filled by 5 points, and every time from 80.
  assert.equal(wantsWindow("half", { ...info, percent: 54 }, 50), false);
  assert.equal(wantsWindow("half", { ...info, percent: 55 }, 50), true);
  assert.equal(wantsWindow("half", { ...info, percent: 80 }, 80), true);
  assert.equal(windowWords(half), "window 50% full, about 342k left before it compacts");
  const line = `<resonant-hud>\n08:31 · ${windowWords(half)}\n</resonant-hud>\n`;
  // The page and the react tool read past it, like Resonant's other notes.
  assert.equal(promptText(line + "Plan the beds"), "Plan the beds");
  const t = new Transcript();
  t.add({ type: "user", uuid: "u-ctx", message: { role: "user", content: line + "Plan the beds" } }, false);
  const shown = t.items.find((i) => i.kind === "user") as { text: string; notes?: string[] };
  assert.equal(shown.text, "Plan the beds");
  assert.ok(!shown.notes?.length);
  // Wherever it sits (after a reply's quote, or an older one a resent prompt carried), it stays
  // out of the bubble, and so out of what Copy, Reply and Edit from here take from it.
  const quoted = `<resonant-reply to="a-1" of="your message">Three beds</resonant-reply>\n${line}Why south?`;
  assert.equal(promptText(line + quoted), "Why south?");
  t.add({ type: "user", uuid: "u-ctx2", message: { role: "user", content: [{ type: "text", text: line + line + quoted }] } }, false);
  const again = t.items.filter((i) => i.kind === "user").at(-1) as { text: string; replyTo?: { text: string } };
  assert.equal(again.text, "Why south?");
  assert.equal(again.replyTo?.text, "Three beds");
  // A prompt that is only the note shows nothing.
  const before = t.items.length;
  t.add({ type: "user", uuid: "u-ctx3", message: { role: "user", content: line } }, false);
  assert.equal(t.items.length, before);
  assert.throws(() => updateSettings({ contextNote: "sometimes" }), /always/);
});

test("the context tool's answer says how full, where it compacts, and what's using the room", () => {
  const text = contextReport(toContextInfo(REAL_USAGE)!);
  assert.match(text, /^Context window: 25% full, 125,142 of 500,000 tokens \(claude-opus-5-5\)\./);
  assert.match(text, /compacts on its own at about 467k: 342k from now/);
  assert.match(text, /- MCP tools: 3\.1k \(0\.6%\) \(resonant 1\.9k, home 1\.2k\)/);
  assert.match(text, /- Messages: 90k \(18%\) \(the person's messages 10k, your replies 20k, tool calls 9k, tool results 50k, attachments 1k\)\. Heaviest tools: Read 31k, Bash 12k/);
  assert.match(text, /- Kept free for compacting: 33k/);
  assert.match(text, /Not loaded: 23k of tool details/);
});

test("a kept reply is titled by its heading or first line", () => {
  assert.equal(replyTitle("## The plan\n\nThree beds."), "The plan");
  assert.equal(replyTitle("\n**Three beds**, south facing.\n\nMore."), "Three beds, south facing.");
  assert.equal(replyTitle(""), "Reply");
});

// ---- live, end to end ----

const hub = new Hub();
const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
wss.on("connection", (ws) => hub.attach(ws));
await new Promise((resolve) => wss.once("listening", resolve));
const wsUrl = `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`;

const app = express();
app.use(express.json({ limit: "2mb" }));
app.post("/api/login", (req, res) => {
  auth.setSessionCookie(req, res);
  res.json({ ok: true });
});
registerChat(app, hub);
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => {
  hub.shutdown();
  wss.close();
  server.close();
});
const cookie = (await fetch(`${base}/api/login`, { method: "POST" })).headers.get("set-cookie")!.split(";")[0];
const post = (p: string, body: unknown) => fetch(base + p, { method: "POST", headers: { cookie, "Content-Type": "application/json" }, body: JSON.stringify(body) });

type Msg = { type: string; [key: string]: unknown };
async function page() {
  const ws = new WebSocket(wsUrl);
  const seen: Msg[] = [];
  const waiters: { match: (m: Msg) => boolean; resolve: (m: Msg) => void }[] = [];
  ws.on("message", (raw) => {
    const m = JSON.parse(String(raw)) as Msg;
    seen.push(m);
    for (const w of [...waiters]) if (w.match(m)) (waiters.splice(waiters.indexOf(w), 1), w.resolve(m));
  });
  await new Promise((resolve) => ws.once("open", resolve));
  after(() => ws.close());
  let from = 0;
  return {
    seen,
    send: (m: object) => ws.send(JSON.stringify(m)),
    next(match: (m: Msg) => boolean, what = "a message", ms = 15_000): Promise<Msg> {
      const earlier = seen.slice(from).find(match);
      if (earlier) return Promise.resolve(earlier);
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`Timed out waiting for ${what}. Seen: ${seen.map((s) => s.type).join(", ")}`)), ms);
        waiters.push({ match, resolve: (m) => (clearTimeout(t), resolve(m)) });
      });
    },
    mark: () => void (from = seen.length),
  };
}
const said = (m: Msg) => {
  const msg = m.message as { type?: string; message?: { content?: { text?: string }[] } };
  return m.type === "sdk" && msg?.type === "assistant" ? (msg.message?.content ?? []).map((b) => b.text ?? "").join("") : "";
};
const saysText = (text: string) => (m: Msg) => said(m).includes(text);
const isIdle = (m: Msg) => m.type === "status" && m.status === "idle";
const echoOf = (text: string) => (m: Msg) => {
  const msg = m.message as { local?: boolean; message?: { content?: unknown } };
  return m.type === "sdk" && Boolean(msg?.local) && JSON.stringify(msg.message?.content ?? "").includes(text);
};
/** The conversation as Claude Code would resume it: [role, text] in order. */
async function chain(sessionId: string) {
  const all = await getSessionMessages(sessionId, { dir: work });
  return all.map((m) => {
    const c = (m.message as { content?: unknown })?.content;
    const text = typeof c === "string" ? c : Array.isArray(c) ? c.map((b: { text?: string }) => b.text ?? "").join("") : "";
    // The agent's HUD (tested on its own in hud.test.ts).
    return `${m.type}: ${text.replace(/^<resonant-hud>[\s\S]*?<\/resonant-hud>\s*/, "")}`;
  });
}

let sid = "";

test("each prompt is saved under the id the page saw, and the gauge and a reply-to come through", async () => {
  const p = await page();
  p.send({ type: "start", clientRef: "chat-1", cwd: work, text: "plan the beds" });
  sid = String((await p.next((m) => m.type === "session_started" && m.clientRef === "chat-1", "session_started")).sessionId);
  await p.next(isIdle, "idle");
  const ctx = (await p.next((m) => m.type === "context", "the context gauge")).context as { percent: number; max: number };
  assert.equal(ctx.max, 200_000);
  assert.ok(ctx.percent > 0);
  p.mark();
  p.send({ type: "send", sessionId: sid, text: "and the paths" });
  const echo = await p.next(echoOf("and the paths"), "the echo");
  const uuid = (echo.message as { uuid?: string }).uuid!;
  assert.match(uuid, /^[0-9a-f-]{36}$/);
  await p.next(isIdle, "idle");
  // The page's id is the transcript's id: reactions and replies point at real messages.
  const saved = await getSessionMessages(sid, { dir: work });
  assert.ok(saved.some((m) => m.uuid === uuid && m.type === "user"));
  // A reply-to goes to Claude as a quote in front of the words.
  p.mark();
  p.send({ type: "send", sessionId: sid, text: "why south?", replyTo: { uuid: "x-1", role: "assistant", text: "Three beds" } });
  await p.next(saysText('You said: <resonant-reply to="x-1" of="your message">Three beds</resonant-reply>'), "the quoted prompt");
  await p.next(isIdle, "idle");
  const got = await (await fetch(`${base}/api/sessions/${sid}/context`, { headers: { cookie } })).json();
  assert.ok(got.context.percent >= ctx.percent);
});

test("the person's reaction reaches the pages now and Claude with the next message", async () => {
  const p = await page();
  p.send({ type: "subscribe", sessionId: sid });
  const r = await post(`/api/sessions/${sid}/reactions`, { uuid: "a-77", emoji: "❤️", on: true, text: "Three beds, south facing." });
  assert.deepEqual((await r.json()).reactions, { you: ["❤️"] });
  const live = await p.next((m) => m.type === "reactions", "the reactions message");
  assert.deepEqual(live.reactions, { you: ["❤️"] });
  let notes = await pendingNotes(sid);
  assert.equal(notes.length, 1);
  assert.match(notes[0].text, /reacted ❤️ to your message \(id a-77\): "Three beds, south facing\."/);
  assert.equal(notes[0].say, "");
  // Taken back before the next message: Claude never hears of it.
  await post(`/api/sessions/${sid}/reactions`, { uuid: "a-77", emoji: "❤️", on: false });
  notes = await pendingNotes(sid);
  assert.equal(notes.length, 0);
  assert.equal((await post(`/api/sessions/${sid}/reactions`, { uuid: "a-77", emoji: "nope" })).status, 400);
});

test("Regenerate replaces the last reply in place, and the old one leaves the conversation", async () => {
  const p = await page();
  p.send({ type: "subscribe", sessionId: sid });
  p.mark();
  p.send({ type: "send", sessionId: sid, text: "third message" });
  await p.next(saysText("You said: third message"), "the reply");
  await p.next(isIdle, "idle");
  const before = await chain(sid);
  p.mark();
  p.send({ type: "regenerate", sessionId: sid });
  await p.next((m) => m.type === "rewound", "rewound");
  await p.next(saysText("You said: third message"), "the new reply");
  await p.next(isIdle, "idle");
  const afterChain = await chain(sid);
  assert.equal(afterChain.length, before.length);
  assert.deepEqual(afterChain.slice(-2), ["user: third message", "assistant: You said: third message"]);
  assert.equal(afterChain.filter((l) => l === "user: third message").length, 1);
  // The session kept its id.
  assert.ok(!p.seen.some((m) => m.type === "session_started"));
});

test("Regenerate on a session's first reply starts it again as a new session", async () => {
  const p = await page();
  p.send({ type: "start", clientRef: "chat-2", cwd: work, text: "just one" });
  const first = String((await p.next((m) => m.type === "session_started" && m.clientRef === "chat-2", "session_started")).sessionId);
  await p.next(isIdle, "idle");
  p.mark();
  p.send({ type: "regenerate", sessionId: first });
  const moved = await p.next((m) => m.type === "session_started" && m.forkedFrom === first, "the new session");
  assert.notEqual(moved.sessionId, first);
  await p.next(saysText("You said: just one"), "the new reply");
});

test("past half, Claude's next message says how full; the context tool measures it mid-turn", async () => {
  const p = await page();
  p.send({ type: "start", clientRef: "ctx-1", cwd: work, text: "fill it up" });
  const id = String((await p.next((m) => m.type === "session_started" && m.clientRef === "ctx-1", "session_started")).sessionId);
  await p.next(isIdle, "idle");
  // The fake is at 50% after one turn.
  assert.equal(((await p.next((m) => m.type === "context", "the gauge")).context as { percent: number }).percent, 50);
  p.mark();
  p.send({ type: "send", sessionId: id, text: "what's on your hud?" });
  await p.next(saysText("window 50% full, about 67k left before it compacts"), "the HUD with the window in it");
  await p.next(isIdle, "idle");
  // The person doesn't see it: the echo and the saved prompt read as typed.
  assert.ok((await chain(id)).includes("user: what's on your hud?"));
  // Regenerate doesn't send that reading again: it's out of date by then.
  p.mark();
  p.send({ type: "regenerate", sessionId: id });
  await p.next((m) => m.type === "rewound", "rewound");
  await p.next(isIdle, "idle");
  const resent = (await getSessionMessages(id, { dir: work })).filter((m) => m.type === "user").at(-1);
  assert.ok(!JSON.stringify(resent?.message).includes("window 50% full"));
  assert.ok(JSON.stringify(resent?.message).includes("what's on your hud?"));
  updateSettings({ contextNote: "off" });
  try {
    p.mark();
    p.send({ type: "send", sessionId: id, text: "what's on your hud?" });
    await p.next(saysText("No HUD came with this message."), "nothing new, so no HUD");
    await p.next(isIdle, "idle");
  } finally {
    updateSettings({ contextNote: null });
  }
  p.mark();
  p.send({ type: "send", sessionId: id, text: 'resonant-tool resonant context {}' });
  const res = await p.next((m) => m.type === "sdk" && JSON.stringify(m.message).includes("Context window: "), "the context tool's answer");
  assert.match(JSON.stringify(res.message), /What's in it:.*Messages/);
  // Measuring mid-turn moves the gauge too.
  await p.next((m) => m.type === "context", "the gauge, from the tool");
  await p.next(isIdle, "idle");
});

test("compaction shows up live, and nothing to regenerate says so", async () => {
  const p = await page();
  p.send({ type: "subscribe", sessionId: sid });
  p.mark();
  p.send({ type: "send", sessionId: sid, text: "please compact" });
  const boundary = await p.next((m) => m.type === "sdk" && (m.message as { subtype?: string }).subtype === "compact_boundary", "the compact boundary");
  assert.equal((boundary.message as { compact_metadata: { pre_tokens: number } }).compact_metadata.pre_tokens, 182000);
  await p.next(isIdle, "idle");

  const q = await page();
  q.send({ type: "regenerate", sessionId: "55555555-5555-4555-8555-555555555555" });
  const err = await q.next((m) => m.type === "error", "an error");
  assert.match(String(err.message), /not found/i);
});

test("a reply kept as a document opens as an artifact, and Claude is told its id", async () => {
  const r = await post(`/api/sessions/${sid}/artifacts/from-reply`, { uuid: "a-90", text: "# Bed plan\n\nThree beds, south facing." });
  const { artifact } = await r.json();
  assert.match(artifact.id, /^reply-bed-plan-a90/);
  assert.equal(artifact.versions[0].type, "markdown");
  assert.equal(artifact.versions[0].from, "reply");
  assert.equal(artifact.versions[0].title, "Bed plan");
  const again = await (await post(`/api/sessions/${sid}/artifacts/from-reply`, { uuid: "a-90", text: "# Bed plan\n\nThree beds, south facing." })).json();
  assert.equal(again.artifact.id, artifact.id);
  const notes = await pendingNotes(sid);
  assert.ok(notes.some((n) => n.text.includes(artifact.id)));
});
