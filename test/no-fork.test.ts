import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { SESSION_A, SESSION_B, tmp, user, writeSession } from "./helpers.ts";

// Never fork a live session. Two Claude Code processes on one session id each keep their own
// context and write to the same file, so the conversation splits. Clod looks for another
// process running a session before it resumes it, and never opens a home session at all.
// The process list is made up here (and the real lookup is checked at the end), so nothing
// outside the test is looked at or closed.
process.env.CLOD_CLAUDE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-claude", "claude.mjs");

const { WebSocketServer, WebSocket } = await import("ws");
const { Hub } = await import("../server/hub.ts");
const settings = await import("../server/clod-settings.ts");
const lp = await import("../server/live-processes.ts");
const { listAllSessions, sessionHistory } = await import("../server/sessions.ts");

fs.mkdirSync(path.join(tmp, "work"), { recursive: true });
// Windows CI's temp folder is a short 8.3 name; Claude Code works in the long one.
const work = fs.realpathSync.native(path.join(tmp, "work"));
const HOME = SESSION_A;
const OTHER = SESSION_B;
const THIRD = "33333333-3333-4333-8333-333333333333";

/** Saved sessions, old enough that the five-minute file check doesn't fire on them. */
function saved(id: string, text: string): string {
  const file = writeSession("tmp-work", id, [user(text, { cwd: work, sessionId: id })]);
  const old = new Date(Date.now() - 60 * 60_000);
  fs.utimesSync(file, old, old);
  return file;
}
const homeFile = saved(HOME, "the home session");
const otherFile = saved(OTHER, "open in the Desktop app");
saved(THIRD, "a third session");

// The made-up computer: who runs what, and who has been closed.
type Row = { pid: number; ppid: number; name: string; commandLine: string; since: number | null };
let running: Row[] = [];
const ended: number[] = [];
const DESKTOP = { pid: 26656, ppid: 9000, name: "claude.exe", commandLine: `"C:\\Users\\robin\\claude.exe" --output-format stream-json --resume ${OTHER}`, since: Date.UTC(2026, 10, 22, 9, 14) };
lp.setProcessLister(async (id) => ({
  hits: running.filter((r) => r.commandLine.includes(id)),
  parents: new Map(running.map((r) => [r.pid, r.ppid])),
}));
lp.setProcessEnder(async (pid) => {
  ended.push(pid);
  running = running.filter((r) => r.pid !== pid);
});

const hub = new Hub();
const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
wss.on("connection", (ws) => hub.attach(ws));
await new Promise((resolve) => wss.once("listening", resolve));
const url = `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`;
after(() => {
  hub.shutdown();
  wss.close();
  lp.setProcessLister();
  lp.setProcessEnder();
});

type Msg = { type: string; [key: string]: unknown };
async function page() {
  const ws = new WebSocket(url);
  const seen: Msg[] = [];
  const waiters: { match: (m: Msg) => boolean; resolve: (m: Msg) => void }[] = [];
  ws.on("message", (raw) => {
    const m = JSON.parse(String(raw)) as Msg;
    seen.push(m);
    for (const w of [...waiters]) if (w.match(m)) (waiters.splice(waiters.indexOf(w), 1), w.resolve(m));
  });
  await new Promise((resolve) => ws.once("open", resolve));
  after(() => ws.close());
  return {
    seen,
    send: (m: object) => ws.send(JSON.stringify(m)),
    next(match: (m: Msg) => boolean, what: string, ms = 15_000): Promise<Msg> {
      const earlier = seen.find(match);
      if (earlier) return Promise.resolve(earlier);
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`Timed out waiting for ${what}. Seen: ${seen.map((s) => s.type).join(", ")}`)), ms);
        waiters.push({ match, resolve: (m) => (clearTimeout(t), resolve(m)) });
      });
    },
  };
}
const said = (m: Msg, text: string) => m.type === "sdk" && JSON.stringify(m.message).includes(text);
const quiet = () => new Promise((r) => setTimeout(r, 300));

// ---- the home list ----

test("Wren's home session is on the list until the list is changed", () => {
  assert.deepEqual(settings.SEEDED_NO_RESUME, ["5d1c0e7a-2b4f-4c6e-9a8d-1f3e5b7c9d20"]);
  assert.ok(settings.isNoResume("5d1c0e7a-2b4f-4c6e-9a8d-1f3e5b7c9d20"));
  assert.ok(settings.isNoResume("5D1C0E7A-2B4F-4C6E-9A8D-1F3E5B7C9D20"), "case doesn't matter");
  assert.deepEqual(settings.currentSettings().noResume, settings.SEEDED_NO_RESUME);
});

test("the list takes session ids only, and an empty list stays empty", () => {
  assert.throws(() => settings.updateSettings({ noResume: "5d1c0e7a" }), /list of session ids/);
  assert.throws(() => settings.updateSettings({ noResume: ["not an id"] }), /Not a session id/);
  settings.updateSettings({ noResume: [] });
  assert.deepEqual(settings.noResume(), [], "emptied on purpose: the seeded id doesn't come back");
  settings.updateSettings({ noResume: [HOME.toUpperCase(), HOME] });
  assert.deepEqual(settings.noResume(), [HOME], "kept once, in lower case");
  const file = JSON.parse(fs.readFileSync(path.join(tmp, "data", "settings.json"), "utf8")) as { noResume: string[] };
  assert.deepEqual(file.noResume, [HOME]);
});

test("a home session still lists and reads", async () => {
  const row = (await listAllSessions(hub.registry)).find((s) => s.sessionId === HOME);
  assert.ok(row, "listed");
  assert.equal(row.home, true);
  assert.equal((await listAllSessions(hub.registry)).find((s) => s.sessionId === OTHER)?.home, undefined);
  const h = await sessionHistory(HOME, undefined);
  assert.equal(h.messages.length, 1);
});

test("a home session refuses send, fork, regenerate, take over and restart, and nothing starts", async () => {
  const before = fs.readFileSync(homeFile, "utf8");
  const p = await page();
  p.send({ type: "subscribe", sessionId: HOME });
  for (const msg of [
    { type: "send", sessionId: HOME, text: "hello home" },
    { type: "send", sessionId: HOME, text: "a copy then", fork: true },
    { type: "regenerate", sessionId: HOME },
    { type: "take_over", sessionId: HOME, pids: [1234] },
    { type: "restart", sessionId: HOME },
  ]) {
    const count = p.seen.filter((m) => m.message === settings.NO_RESUME_MESSAGE).length;
    p.send(msg);
    await p.next(() => p.seen.filter((m) => m.message === settings.NO_RESUME_MESSAGE).length > count, `the refusal of ${msg.type}`);
  }
  assert.equal(hub.registry.get(HOME), undefined, "no Claude Code started on it");
  assert.equal(fs.readFileSync(homeFile, "utf8"), before, "nothing written to it");
  assert.deepEqual(ended, [], "nothing closed");
  // Opening it to read doesn't go looking for other apps either.
  assert.ok(!p.seen.some((m) => m.type === "elsewhere"));
});

test("a routine is told to wait, not let in, on a home session", async () => {
  assert.deepEqual(await hub.sendFromServer(HOME, "wake up"), { wait: settings.NO_RESUME_MESSAGE });
  assert.equal(hub.registry.get(HOME), undefined);
});

// ---- another app running the session ----

test("opening a session another app runs says so before anyone types", async () => {
  running = [DESKTOP];
  const p = await page();
  p.send({ type: "subscribe", sessionId: OTHER });
  const e = await p.next((m) => m.type === "elsewhere", "elsewhere");
  assert.deepEqual(e.processes, [{ pid: 26656, name: "claude.exe", since: DESKTOP.since }]);
});

test("sending to it doesn't resume it: the message comes back, nothing is closed", async () => {
  running = [DESKTOP];
  const before = fs.readFileSync(otherFile, "utf8");
  const p = await page();
  p.send({ type: "send", sessionId: OTHER, text: "are you there?" });
  const e = await p.next((m) => m.type === "elsewhere" && m.text !== undefined, "elsewhere with the text");
  assert.equal(e.text, "are you there?");
  assert.equal((e.processes as { pid: number }[])[0]!.pid, 26656);
  await quiet();
  assert.equal(hub.registry.get(OTHER), undefined, "not resumed");
  assert.equal(fs.readFileSync(otherFile, "utf8"), before);
  assert.deepEqual(ended, [], "nothing closed without a yes");
});

test("regenerate and routines are refused the same way", async () => {
  running = [DESKTOP];
  const p = await page();
  p.send({ type: "regenerate", sessionId: OTHER });
  await p.next((m) => m.type === "elsewhere", "elsewhere");
  const wait = await hub.sendFromServer(OTHER, "routine prompt");
  assert.match(wait?.wait ?? "", /open in another app \(claude\.exe, PID 26656\)/);
  assert.equal(hub.registry.get(OTHER), undefined);
  assert.deepEqual(ended, []);
});

test("the process check comes before the file check: an idle file is no proof", async () => {
  // The file is an hour old, which the old guard read as "not open anywhere".
  assert.ok(fs.statSync(otherFile).mtimeMs < Date.now() - 30 * 60_000);
  running = [DESKTOP];
  assert.ok((await lp.outsideProcesses(OTHER, { fresh: true })).length === 1);
});

test("Clod's own runner never counts as outside", async () => {
  // A Claude Code under this server (through a shell, as on Windows), and one elsewhere.
  running = [
    { pid: 501, ppid: 500, name: "claude.exe", commandLine: `claude.exe --resume=${THIRD}`, since: null },
    { pid: 500, ppid: process.pid, name: "cmd.exe", commandLine: "cmd.exe /c claude", since: null },
  ];
  assert.deepEqual(await lp.outsideProcesses(THIRD, { fresh: true }), []);
  const p = await page();
  p.send({ type: "subscribe", sessionId: THIRD });
  p.send({ type: "send", sessionId: THIRD, text: "mine to open" });
  await p.next((m) => said(m, "You said: mine to open"), "the reply");
  assert.ok(hub.registry.get(THIRD), "opened here");
  assert.ok(!p.seen.some((m) => m.type === "elsewhere" && (m.processes as unknown[]).length > 0));
});

test("only a Claude Code started on the session counts, not any mention of its id", async () => {
  running = [
    { pid: 700, ppid: 1, name: "Code.exe", commandLine: `Code.exe C:\\Users\\robin\\.claude\\projects\\x\\${OTHER}.jsonl`, since: null },
    { pid: 701, ppid: 1, name: "claude.exe", commandLine: `claude.exe --resume ${OTHER}0`, since: null },
  ];
  assert.deepEqual(await lp.outsideProcesses(OTHER, { fresh: true }), []);
  assert.ok(lp.holdsSession(`claude --resume "${OTHER}"`, OTHER));
  assert.ok(lp.holdsSession(`claude.exe --session-id ${OTHER} -p`, OTHER));
  assert.ok(lp.holdsSession(`claude -r ${OTHER}`, OTHER));
  assert.ok(!lp.holdsSession(`claude --resume ${THIRD}`, OTHER));
});

test("Take over closes the other process only for the pids the person confirmed", async () => {
  running = [DESKTOP, { pid: 27000, ppid: 9000, name: "claude.exe", commandLine: `claude.exe --resume ${OTHER}`, since: null }];
  const p = await page();
  // The page saw one process; a second turned up since: nothing is closed, the page sees both.
  p.send({ type: "take_over", sessionId: OTHER, pids: [26656] });
  const changed = await p.next((m) => m.type === "elsewhere" && typeof m.error === "string", "elsewhere with what changed");
  assert.deepEqual((changed.processes as { pid: number }[]).map((x) => x.pid), [26656, 27000]);
  assert.deepEqual(ended, [], "nothing closed");
  assert.equal(hub.registry.get(OTHER), undefined);
});

test("Take over, confirmed: closes the other app's process, then opens the session here", async () => {
  running = [DESKTOP];
  const p = await page();
  p.send({ type: "subscribe", sessionId: OTHER });
  await p.next((m) => m.type === "elsewhere", "elsewhere");
  assert.deepEqual(ended, [], "looking closes nothing");
  p.send({ type: "take_over", sessionId: OTHER, pids: [26656] });
  const note = await p.next((m) => m.type === "tools_note", "the note");
  assert.match(String(note.text), /Closed claude\.exe \(PID 26656\)/);
  assert.deepEqual(ended, [26656]);
  assert.ok(hub.registry.get(OTHER), "open here now");
  await p.next((m) => m.type === "elsewhere" && (m.processes as unknown[]).length === 0, "the banner clears");
  p.send({ type: "send", sessionId: OTHER, text: "only one of me now" });
  await p.next((m) => said(m, "You said: only one of me now"), "the reply");
});

// ---- the real lookup (PowerShell on Windows, ps elsewhere) ----

test("the system lookup finds a process holding a session, and leaves this server's own out", async () => {
  const id = "44444444-4444-4444-8444-444444444444";
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", "--", "--resume", id], { stdio: "ignore", windowsHide: true });
  after(() => child.kill());
  await new Promise((r) => child.once("spawn", r));
  const ours = await lp.outsideProcesses(id, { list: lp.systemLister });
  assert.deepEqual(ours, [], "started by this process, so it's Clod's own");
  // Seen from somewhere else (a pid that started nothing), it's an outside process.
  const outside = await lp.outsideProcesses(id, { list: lp.systemLister, ownPid: 2_147_483_000 });
  const hit = outside.find((p) => p.pid === child.pid);
  assert.ok(hit, `found the child (pid ${child.pid}) in ${JSON.stringify(outside)}`);
  assert.match(hit.name, /node/i);
  if (hit.since !== null) assert.ok(Math.abs(Date.now() - hit.since) < 5 * 60_000, "started just now");
  // Closing it with the system's own tool (taskkill on Windows).
  const gone = new Promise((r) => child.once("exit", r));
  await lp.systemEnder(child.pid!);
  await gone;
  const after2 = await lp.outsideProcesses(id, { list: lp.systemLister, ownPid: 2_147_483_000 });
  assert.ok(!after2.some((p) => p.pid === child.pid));
});

test("helpers: elapsed times and parent chains", () => {
  assert.equal(lp.elapsedMs("05:03"), 303_000);
  assert.equal(lp.elapsedMs("02:00:00"), 7_200_000);
  assert.equal(lp.elapsedMs("1-00:00:01"), 86_401_000);
  assert.equal(lp.elapsedMs("junk"), null);
  const parents = new Map([
    [3, 2],
    [2, 1],
    [5, 6],
    [6, 5],
  ]);
  assert.ok(lp.startedBy(3, 1, parents));
  assert.ok(!lp.startedBy(3, 9, parents));
  assert.ok(!lp.startedBy(5, 1, parents), "a loop ends");
});

// ---- two messages at once ----

test("two messages sent at once to a session not open here start one Claude Code, not two", async () => {
  const id = "66666666-6666-4666-8666-666666666666";
  saved(id, "a quiet session");
  running = [];
  // A lookup that takes a moment, as PowerShell does on Windows.
  lp.setProcessLister(async () => {
    await new Promise((r) => setTimeout(r, 150));
    return { hits: [], parents: new Map() };
  });
  const create = hub.registry.create.bind(hub.registry);
  let opened = 0;
  hub.registry.create = (cwd, resumeId, ...rest) => {
    if (resumeId === id) opened++;
    return create(cwd, resumeId, ...rest);
  };
  try {
    const a = await page();
    const b = await page();
    a.send({ type: "subscribe", sessionId: id });
    a.send({ type: "send", sessionId: id, text: "from the phone" });
    b.send({ type: "send", sessionId: id, text: "from the desk" });
    const routine = hub.sendFromServer(id, "from a routine");
    await a.next((m) => said(m, "You said: from the phone"), "the first reply");
    await routine;
    await quiet();
    assert.equal(opened, 1, "one Claude Code on the session");
  } finally {
    hub.registry.create = create;
    lp.setProcessLister(async (sid) => ({
      hits: running.filter((r) => r.commandLine.includes(sid)),
      parents: new Map(running.map((r) => [r.pid, r.ppid])),
    }));
  }
});
