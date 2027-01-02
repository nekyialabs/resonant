import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { tmp } from "./helpers.ts";

// claude.ai artifacts (Claude Code's own Artifact tool): the setting turns the tool on for
// sessions, and pages Claude publishes or reads land in the library as a copy with a link.
process.env.RESONANT_CLAUDE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-claude", "claude.mjs");

const { readCall, savedFile, inlineHtml, pageTitle, libraryId } = await import("../server/claude-artifacts.ts");
const { updateSettings, currentSettings } = await import("../server/clod-settings.ts");
const { syncSession, listLibrary } = await import("../server/library.ts");
const { orientation } = await import("../server/agent-guide.ts");
const { claudePageOf } = await import("../web/src/transcript.ts");
const { WebSocketServer, WebSocket } = await import("ws");
const { Hub } = await import("../server/hub.ts");

test("which Artifact calls make or fetch a page", () => {
  const url = "https://claude.ai/artifact/GardenPlan77AbCdEfGhIjKl";
  assert.deepEqual(readCall({ file_path: "C:\\work\\page.html" }, `Published to ${url}`), { action: "publish", url, key: "GardenPlan77AbCdEfGhIjKl", file: "C:\\work\\page.html" });
  assert.equal(readCall({ action: "publish", file_path: "a.png", asset: true, url }, "ok"), null, "an asset upload isn't a page");
  assert.equal(readCall({ action: "list" }, `- Title — ${url}`), null);
  assert.equal(readCall({ action: "read", url, path: "data.json" }, "ok"), null, "one of the artifact's other files");
  const saved = "C:\\Users\\Robin Ash\\.claude\\projects\\x\\tool-results\\artifact-25a8.html";
  const read = readCall({ action: "read", url: "https://claude.ai/code/artifact/abcDEF123" }, `Artifact 25a8 · owned by you (writer)\nSaved file: ${saved} (68 KB)\n<cowritten-artifact-html>…`);
  assert.deepEqual(read, { action: "read", url: "https://claude.ai/artifact/abcDEF123", key: "abcDEF123", file: saved });
  assert.equal(libraryId("GardenPlan77AbCdEfGhIjKl"), "claude-gardenplan77abcdefghijkl");
});

test("finding the saved file, the inline page and the title", () => {
  assert.equal(savedFile("see https://claude.ai/artifact/abc and /home/me/a page.html."), "/home/me/a page.html");
  assert.equal(savedFile("no file here, just https://claude.ai/artifact/abc.html"), null);
  assert.equal(inlineHtml("header\n<cowritten-artifact-html><!doctype html><html><body>hi</body></html></cowritten-artifact-html>"), "<!doctype html><html><body>hi</body></html>");
  assert.equal(pageTitle("<head><title>Tom &amp; Jerry</title>", "html"), "Tom & Jerry");
  assert.equal(pageTitle("intro\n# The plan\n", "markdown"), "The plan");
});

test("the page knows a claude.ai page call when it sees one", () => {
  const tool = (input: object, text: string, isError = false) =>
    ({ kind: "tool", key: "k", id: "t", name: "Artifact", input, result: { text, isError, images: [] }, children: [] }) as never;
  const page = claudePageOf(tool({ file_path: "/w/a.html" }, "Published to https://claude.ai/artifact/AbC123xyz"));
  assert.equal(page?.libraryId, libraryId("AbC123xyz"));
  assert.equal(page?.action, "publish");
  assert.equal(claudePageOf(tool({ file_path: "/w/a.html" }, "Published to https://claude.ai/artifact/AbC123xyz", true)), null);
  assert.equal(claudePageOf(tool({ action: "list" }, "https://claude.ai/artifact/AbC123xyz")), null);
});

test("the guide tells Claude when to use which artifact tool, only when it's on", () => {
  const facts = { machine: "pc", agentName: "Claude", otherMachines: [], dataDir: "/d" };
  assert.doesNotMatch(orientation(facts), /claude\.ai/);
  assert.match(orientation({ ...facts, claudeArtifacts: true }), /only when they ask for\s+claude\.ai or a link to share/);
});

test("the setting is off until turned on", () => {
  assert.equal(currentSettings().claudeArtifacts, false);
  assert.equal(updateSettings({ claudeArtifacts: true }).claudeArtifacts, true);
  assert.equal(updateSettings({ claudeArtifacts: false }).claudeArtifacts, false);
});

// ---- End to end: a session with the setting off, then on ----

const work = path.join(tmp, "claude-art-work");
fs.mkdirSync(work, { recursive: true });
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
async function run(text: string): Promise<{ sessionId: string; said: string }> {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve) => ws.once("open", resolve));
  let sessionId = "";
  let said = "";
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`Timed out on "${text}"`)), 20_000);
    ws.on("message", (raw) => {
      const m = JSON.parse(String(raw)) as Msg;
      if (m.type === "session_started") sessionId = String(m.sessionId);
      const msg = m.message as { type?: string; message?: { content?: { text?: string }[] } } | undefined;
      if (m.type === "sdk" && msg?.type === "assistant") said += (msg.message?.content ?? []).map((b) => b.text ?? "").join("");
      if (m.type === "status" && m.status === "idle" && sessionId) {
        clearTimeout(t);
        resolve();
      }
    });
    ws.send(JSON.stringify({ type: "start", clientRef: `r-${Math.random()}`, cwd: work, text }));
  });
  ws.close();
  return { sessionId, said };
}

test("with the setting off, sessions don't get the Artifact tool", async () => {
  updateSettings({ claudeArtifacts: false });
  const r = await run("claude-artifact publish page.html");
  assert.match(r.said, /don't have the Artifact tool/);
});

test("a published page lands in the library as it was when published, with its claude.ai link", async () => {
  updateSettings({ claudeArtifacts: true });
  const file = path.join(work, "page.html");
  fs.writeFileSync(file, "<!doctype html><html><head><title>Bean rows</title></head><body><p>first</p></body></html>");
  const r = await run("claude-artifact publish page.html");
  assert.match(r.said, /Published it on claude\.ai/);
  // The copy is taken as the tool answers; real Claude takes far longer than this to change the file again.
  const snaps = path.join(process.env.DATA_DIR!, "library", "claude-ai");
  for (let i = 0; i < 100 && !(fs.existsSync(snaps) && fs.readdirSync(snaps).length); i++) await new Promise((r) => setTimeout(r, 20));
  // Claude changes the file after publishing; the copy keeps what was published.
  fs.writeFileSync(file, "<!doctype html><html><head><title>Bean rows</title></head><body><p>changed later</p></body></html>");
  const arts = await syncSession(r.sessionId);
  const page = arts.find((a) => a.id.startsWith("claude-"));
  assert.ok(page, "kept in the library");
  const v = page.versions[0];
  assert.equal(v.title, "Bean rows");
  assert.equal(v.from, "claude.ai");
  assert.match(v.url ?? "", /^https:\/\/claude\.ai\/artifact\/Fk[0-9a-f]{20}$/);
  assert.match(v.content, /first/);
  // Syncing again adds nothing.
  assert.equal((await syncSession(r.sessionId)).find((a) => a.id === page.id)?.versions.length, 1);
  const listed = (await listLibrary()).find((a) => a.id === page.id);
  assert.equal(listed?.url, v.url);
});

test("a page read from claude.ai comes from the file the read saved", async () => {
  const r = await run("claude-artifact read https://claude.ai/artifact/GardenPlan42");
  assert.match(r.said, /Opened it/);
  const arts = await syncSession(r.sessionId);
  const page = arts.find((a) => a.id === libraryId("GardenPlan42"));
  assert.ok(page);
  assert.equal(page.versions[0].title, "Garden plan");
  assert.match(page.versions[0].content, /beans along the fence/);
  assert.equal(page.versions[0].url, "https://claude.ai/artifact/GardenPlan42");
});
