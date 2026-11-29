import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { tmp } from "./helpers.ts";

// "Edit from here": going back to before one of the person's messages, with or without the
// files, Undo, keeping the old conversation, and "Fork from here". End to end over a WebSocket
// with the stand-in Claude Code, whose "write <file> <words>" keeps file checkpoints the way
// Claude Code does when the SDK turns them on.
process.env.RESONANT_CLAUDE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-claude", "claude.mjs");

const { WebSocketServer, WebSocket } = await import("ws");
const { Hub } = await import("../server/hub.ts");
const { getSessionMessages, listSessions } = await import("../server/sdk.ts");
const { attachmentsOf, pendingRewind, shownPath } = await import("../server/rewind.ts");
const { updateSettings } = await import("../server/clod-settings.ts");
const { Transcript } = await import("../web/src/transcript.ts");

const work = fs.realpathSync.native(fs.mkdtempSync(path.join(tmp, "rewind-work-")));
const plan = path.join(work, "plan.md");

const hub = new Hub();
const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
wss.on("connection", (ws) => hub.attach(ws));
await new Promise((resolve) => wss.once("listening", resolve));
const wsUrl = `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`;
after(() => {
  hub.shutdown();
  wss.close();
});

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
  return m.type === "sdk" && Boolean(msg?.local) && String(msg.message?.content ?? "").includes(text);
};
/** The conversation as Claude Code would resume it now: "role: text" in order. */
async function chain(sessionId: string) {
  const all = await getSessionMessages(sessionId, { dir: work });
  return all.map((m) => {
    const c = (m.message as { content?: unknown })?.content;
    const text = typeof c === "string" ? c : Array.isArray(c) ? c.map((b: { text?: string; content?: unknown }) => b.text ?? "").join("") : "";
    return `${m.type}: ${text.replace(/^<resonant-context\b[^>]*>[\s\S]*?<\/resonant-context>\s*/, "")}`;
  });
}

/** One prompt, waited out; returns the prompt's id. */
async function say(p: Awaited<ReturnType<typeof page>>, sessionId: string, text: string): Promise<string> {
  p.mark();
  p.send({ type: "send", sessionId, text });
  const echo = await p.next(echoOf(text), `the echo of "${text}"`);
  await p.next(isIdle, "idle");
  return (echo.message as { uuid: string }).uuid;
}

let sid = "";
const ids: Record<string, string> = {};

test("a conversation that writes a file three times", async () => {
  updateSettings({ contextNote: "off" });
  const p = await page();
  p.send({ type: "start", clientRef: "rw-1", cwd: work, text: "write plan.md one" });
  sid = String((await p.next((m) => m.type === "session_started" && m.clientRef === "rw-1", "session_started")).sessionId);
  await p.next(isIdle, "idle");
  ids.two = await say(p, sid, "write plan.md two");
  ids.three = await say(p, sid, "write plan.md three");
  assert.equal(fs.readFileSync(plan, "utf8"), "three\n");
});

test("the preview says which files would go back", async () => {
  const p = await page();
  p.send({ type: "rewind_preview", sessionId: sid, uuid: ids.two });
  const r = (await p.next((m) => m.type === "rewind_preview", "the preview")).preview as { conversation: unknown; files: string[] };
  assert.equal(r.conversation, true);
  assert.deepEqual(r.files, ["plan.md"]);
  // Nothing changed yet.
  assert.equal(fs.readFileSync(plan, "utf8"), "three\n");
});

test("going back with the files: the file is as it was, the band waits, and Undo puts it all back", async () => {
  const p = await page();
  p.send({ type: "subscribe", sessionId: sid });
  p.mark();
  p.send({ type: "rewind", sessionId: sid, uuid: ids.two, files: true, keep: false });
  const st = (await p.next((m) => m.type === "rewind_state", "the rewind")).rewind as { uuid: string; text: string; files: string[]; undoFiles: boolean };
  assert.equal(st.uuid, ids.two);
  assert.equal(st.text, "write plan.md two");
  assert.deepEqual(st.files, ["plan.md"]);
  assert.equal(st.undoFiles, true);
  assert.equal(fs.readFileSync(plan, "utf8"), "one\n");
  // Claude Code hasn't been told yet: the file on disk still has the whole conversation.
  assert.ok((await chain(sid)).includes("user: write plan.md three"));
  // A page that opens later hears about it.
  const q = await page();
  q.send({ type: "subscribe", sessionId: sid });
  assert.equal(((await q.next((m) => m.type === "rewind_state", "the band, on subscribe")).rewind as { uuid: string }).uuid, ids.two);
  // Regenerate waits until the rewind is sent or undone.
  p.mark();
  p.send({ type: "regenerate", sessionId: sid });
  assert.match(String((await p.next((m) => m.type === "error", "regenerate refused")).message), /went back/);
  p.mark();
  p.send({ type: "rewind_undo", sessionId: sid });
  assert.equal((await p.next((m) => m.type === "rewind_state", "undone")).rewind, null);
  assert.match(String((await p.next((m) => m.type === "tools_note", "the note")).text), /1 file is as it was/);
  assert.equal(fs.readFileSync(plan, "utf8"), "three\n");
  assert.equal(await pendingRewind(sid), null);
});

test("going back and sending: Claude Code carries on from before that message, in the same session", async () => {
  const p = await page();
  p.send({ type: "subscribe", sessionId: sid });
  p.mark();
  p.send({ type: "rewind", sessionId: sid, uuid: ids.two, files: true, keep: true });
  const st = (await p.next((m) => m.type === "rewind_state", "the rewind")).rewind as { keptAs?: { id: string; title: string } };
  assert.ok(st.keptAs && st.keptAs.id !== sid, "the old conversation is kept as a copy");
  assert.match(st.keptAs.title, /before going back/);
  const kept = await chain(st.keptAs.id);
  assert.ok(kept.includes("user: write plan.md three"));
  p.mark();
  p.send({ type: "send", sessionId: sid, text: "write plan.md TWO, louder" });
  const carried = await p.next((m) => m.type === "rewind_state", "carried on");
  assert.equal(carried.rewind, null);
  assert.equal(carried.carriedOn, true);
  await p.next(saysText("Wrote plan.md."), "the new reply");
  await p.next(isIdle, "idle");
  assert.ok(!p.seen.slice(-20).some((m) => m.type === "session_started"), "same session id");
  const now = await chain(sid);
  assert.deepEqual(
    now.filter((l) => l.startsWith("user: write")),
    ["user: write plan.md one", "user: write plan.md TWO, louder"],
  );
  assert.equal(fs.readFileSync(plan, "utf8"), "TWO, louder\n");
});

test("going back without the files leaves them as they are", async () => {
  const p = await page();
  p.send({ type: "subscribe", sessionId: sid });
  const four = await say(p, sid, "write plan.md four");
  p.mark();
  p.send({ type: "rewind", sessionId: sid, uuid: four, files: false, keep: false });
  const st = (await p.next((m) => m.type === "rewind_state", "the rewind")).rewind as { files: string[]; undoFiles: boolean };
  assert.deepEqual(st.files, []);
  assert.equal(st.undoFiles, false);
  assert.equal(fs.readFileSync(plan, "utf8"), "four\n");
  await say(p, sid, "hello again");
  assert.deepEqual((await chain(sid)).slice(-2), ["user: hello again", "assistant: You said: hello again"]);
  assert.ok(!(await chain(sid)).includes("user: write plan.md four"));
});

test("back before the first message: the next one starts a new conversation, and the old one is kept or put away", async () => {
  const p = await page();
  p.send({ type: "start", clientRef: "rw-2", cwd: work, text: "first words" });
  const first = String((await p.next((m) => m.type === "session_started" && m.clientRef === "rw-2", "session_started")).sessionId);
  await p.next(isIdle, "idle");
  const uuid = (await chain(first)).length && (await getSessionMessages(first, { dir: work }))[0].uuid;
  p.mark();
  p.send({ type: "rewind", sessionId: first, uuid, files: false, keep: false });
  await p.next((m) => m.type === "rewind_state" && m.rewind !== null, "the rewind");
  p.mark();
  p.send({ type: "send", sessionId: first, text: "better first words" });
  const moved = await p.next((m) => m.type === "session_started" && m.forkedFrom === first, "the new session");
  await p.next(saysText("You said: better first words"), "the reply");
  // Put away just after the new one starts.
  let all = await listSessions({ dir: work, includeProgrammatic: true });
  for (let i = 0; i < 50 && !all.find((s) => s.sessionId === first)?.archived; i++) {
    await new Promise((r) => setTimeout(r, 100));
    all = await listSessions({ dir: work, includeProgrammatic: true });
  }
  assert.equal(all.find((s) => s.sessionId === first)?.archived, true);
  assert.ok(all.some((s) => s.sessionId === moved.sessionId));
});

test("Fork from here copies the conversation up to a reply and opens the copy", async () => {
  const p = await page();
  const msgs = await getSessionMessages(sid, { dir: work });
  const reply = msgs.find((m) => m.type === "assistant" && JSON.stringify(m.message).includes("Wrote plan.md."))!;
  p.mark();
  p.send({ type: "fork_at", sessionId: sid, uuid: reply.uuid });
  const started = await p.next((m) => m.type === "session_started" && m.forkedFrom === sid, "the copy");
  const copy = await chain(String(started.sessionId));
  assert.equal(copy[copy.length - 1], "assistant: Wrote plan.md.");
  assert.ok(copy.length < (await chain(sid)).length);
});

test("files can't go back for a message with no checkpoint, and the preview says why", async () => {
  const p = await page();
  // A session written by hand, as one from before checkpoints were on.
  const old = "77777777-7777-4777-8777-777777777777";
  const dir = path.join(tmp, "claude", "projects", work.replace(/[^a-zA-Z0-9]/g, "-"));
  fs.mkdirSync(dir, { recursive: true });
  const lines = [
    {
      type: "user",
      uuid: "old-u1",
      parentUuid: null,
      sessionId: old,
      cwd: work,
      timestamp: "2026-11-20T10:00:00Z",
      message: { role: "user", content: "hello" },
    },
    {
      type: "assistant",
      uuid: "old-a1",
      parentUuid: "old-u1",
      sessionId: old,
      cwd: work,
      timestamp: "2026-11-20T10:00:01Z",
      message: { id: "m1", role: "assistant", model: "x", content: [{ type: "text", text: "hi" }] },
    },
    {
      type: "user",
      uuid: "old-u2",
      parentUuid: "old-a1",
      sessionId: old,
      cwd: work,
      timestamp: "2026-11-20T10:01:00Z",
      message: { role: "user", content: "again" },
    },
  ];
  fs.writeFileSync(path.join(dir, `${old}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  fs.utimesSync(path.join(dir, `${old}.jsonl`), new Date("2026-11-20"), new Date("2026-11-20"));
  p.send({ type: "rewind_preview", sessionId: old, uuid: "old-u2" });
  const r = (await p.next((m) => m.type === "rewind_preview", "the preview")).preview as { conversation: unknown; files: string[]; filesNote?: string };
  assert.equal(r.conversation, true);
  assert.deepEqual(r.files, []);
  assert.match(r.filesNote ?? "", /no copy of the files/);
  p.mark();
  p.send({ type: "rewind", sessionId: old, uuid: "old-u2", files: true, keep: false });
  assert.match(String((await p.next((m) => m.type === "error", "refused")).message), /no copy of the files/);
  assert.equal(await pendingRewind(old), null);
  // A reply isn't something to go back before.
  p.mark();
  p.send({ type: "rewind", sessionId: old, uuid: "old-a1", files: false, keep: false });
  assert.match(String((await p.next((m) => m.type === "error", "refused")).message), /your own messages/);
});

test("pieces: a prompt's files go back to the box, paths are named from the folder, and the page cuts the conversation", () => {
  const atts = attachmentsOf([
    { type: "text", text: "look" },
    { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBOR" } },
    { type: "document", source: { type: "text", media_type: "text/plain", data: "notes" }, title: "notes.txt" },
  ]);
  assert.deepEqual(
    atts.map((a) => [a.kind, a.name]),
    [
      ["image", "picture-1.png"],
      ["text", "notes.txt"],
    ],
  );
  assert.equal(shownPath(path.join(work, "src", "a.ts"), work), "src/a.ts");
  assert.equal(shownPath("/elsewhere/b.ts", work), "/elsewhere/b.ts");
  const t = new Transcript();
  const u = (uuid: string, text: string) => ({ type: "user", uuid, message: { role: "user", content: text } });
  const a = (uuid: string, text: string) => ({ type: "assistant", uuid, message: { id: uuid, role: "assistant", content: [{ type: "text", text }] } });
  for (const m of [u("u1", "one"), a("a1", "1"), u("u2", "two"), a("a2", "2"), u("u3", "three"), a("a3", "3")]) t.add(m, false);
  assert.equal(t.cutFrom("u2"), true);
  assert.deepEqual(
    t.items.filter((i) => i.kind === "user").map((i) => (i as { text: string }).text),
    ["one"],
  );
  assert.equal(t.cutFrom("nope"), false);
});
