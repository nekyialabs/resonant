import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { tmp, writeSession } from "./helpers.ts";

const express = (await import("express")).default;
const auth = await import("../server/auth.ts");
const { registerWorkbench } = await import("../server/workbench.ts");
const { takeNotes } = await import("../server/library.ts");
const { Transcript, splitNotes } = await import("../web/src/transcript.ts");

// A session where Claude kept "plan" twice, showed "chart" once, and one keep call failed.
const SESSION = "77777777-7777-4777-8777-777777777777";
const OTHER = "88888888-8888-4888-8888-888888888888";
const folder = path.join(tmp, "lib-proj");
fs.mkdirSync(folder, { recursive: true });
fs.writeFileSync(path.join(tmp, "notes.md"), "# Pinned notes\n");
const TOOL = "mcp__resonant__artifact";
const call = (id: string, at: string, input: object) => ({
  type: "assistant",
  uuid: `a-${id}`,
  timestamp: at,
  cwd: folder,
  sessionId: SESSION,
  message: { role: "assistant", content: [{ type: "tool_use", id, name: TOOL, input }] },
});
const result = (id: string, at: string, isError = false) => ({
  type: "user",
  uuid: `r-${id}`,
  timestamp: at,
  cwd: folder,
  sessionId: SESSION,
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok", is_error: isError }] },
});
writeSession(folder.replace(/[^a-zA-Z0-9]/g, "-"), SESSION, [
  { type: "user", uuid: "u1", timestamp: "2026-11-26T10:00:00Z", cwd: folder, sessionId: SESSION, message: { role: "user", content: "make a plan" } },
  call("t1", "2026-11-26T10:00:01Z", { id: "plan", title: "Plan", mode: "keep", type: "markdown", content: "# Plan\n\n1. one\n" }),
  result("t1", "2026-11-26T10:00:02Z"),
  call("t2", "2026-11-26T10:00:03Z", { id: "chart", title: "Chart", mode: "show", type: "svg", content: "<svg></svg>" }),
  result("t2", "2026-11-26T10:00:04Z"),
  call("t3", "2026-11-26T10:00:05Z", { id: "plan", title: "Plan", mode: "keep", type: "markdown", content: "# Plan\n\n1. one\n2. two\n" }),
  result("t3", "2026-11-26T10:00:06Z"),
  call("t4", "2026-11-26T10:00:07Z", { id: "broken", title: "Broken", mode: "keep", type: "html", content: "<p>x</p>" }),
  result("t4", "2026-11-26T10:00:08Z", true),
]);

const app = express();
app.use(express.json({ limit: "2mb" }));
app.post("/api/login", (req, res) => {
  auth.setSessionCookie(req, res);
  res.json({ ok: true });
});
registerWorkbench(app);
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());
const cookie = (await fetch(`${base}/api/login`, { method: "POST" })).headers.get("set-cookie")!.split(";")[0];
const get = (p: string) => fetch(base + p, { headers: { cookie } });
const send = (method: string, p: string, body?: unknown) =>
  fetch(base + p, { method, headers: { cookie, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

test("a session's kept artifacts come from its transcript, failed calls and shows left out", async () => {
  const { artifacts } = await (await get(`/api/sessions/${SESSION}/artifacts`)).json();
  assert.equal(artifacts.length, 1);
  const plan = artifacts[0];
  assert.equal(plan.id, "plan");
  assert.equal(plan.cwd, folder);
  assert.deepEqual(
    plan.versions.map((v: { n: number; by: string; toolId: string }) => [v.n, v.by, v.toolId]),
    [
      [1, "claude", "t1"],
      [2, "claude", "t3"],
    ],
  );
  // Asking again doesn't copy them twice.
  const again = await (await get(`/api/sessions/${SESSION}/artifacts`)).json();
  assert.equal(again.artifacts[0].versions.length, 2);
});

test("your edit is a new version, listed in the library, and Claude is told once", async () => {
  const res = await send("POST", `/api/artifacts/${SESSION}/plan/versions`, { content: "# Plan\n\n1. one\n2. two\n3. mine\n" });
  assert.equal(res.status, 200);
  const { artifact } = await res.json();
  assert.equal(artifact.versions.length, 3);
  assert.equal(artifact.versions[2].by, "you");

  const { artifacts } = await (await get("/api/artifacts")).json();
  const plan = artifacts.find((a: { id: string }) => a.id === "plan");
  assert.equal(plan.versions, 3);
  assert.equal(plan.lastBy, "you");
  assert.equal(plan.content, undefined, "the library list carries no content");

  const notes = await (await get(`/api/sessions/${SESSION}/notes`)).json();
  assert.equal(notes.notes.length, 1);
  const text = await takeNotes(SESSION);
  assert.match(text, /^<resonant-note say="Told Claude you edited &quot;Plan&quot; \(v3\)">/);
  assert.match(text, /3\. mine/);
  assert.equal(await takeNotes(SESSION), "", "notes go once");

  const split = splitNotes(text + "next question");
  assert.deepEqual(split.notes, ['Told Claude you edited "Plan" (v3)']);
  assert.equal(split.text, "next question");
});

test("a second edit replaces the waiting note about the same artifact", async () => {
  await send("POST", `/api/artifacts/${SESSION}/plan/versions`, { content: "a" });
  await send("POST", `/api/artifacts/${SESSION}/plan/versions`, { content: "b" });
  const { notes } = await (await get(`/api/sessions/${SESSION}/notes`)).json();
  assert.equal(notes.length, 1);
  assert.match(notes[0].say, /\(v5\)/);
  await takeNotes(SESSION);
});

test("keeping something Claude showed makes it a kept artifact", async () => {
  const res = await send("POST", `/api/sessions/${SESSION}/artifacts/promote`, { toolId: "t2" });
  assert.equal(res.status, 200);
  const { artifact } = await res.json();
  assert.equal(artifact.id, "chart");
  assert.equal(artifact.versions[0].from, "show");
  const twice = await (await send("POST", `/api/sessions/${SESSION}/artifacts/promote`, { toolId: "t2" })).json();
  assert.equal(twice.artifact.versions.length, 1, "keeping twice adds nothing");
  assert.equal((await send("POST", `/api/sessions/${SESSION}/artifacts/promote`, { toolId: "nope" })).status, 404);
  assert.match(await takeNotes(SESSION), /kept "Chart"/);
});

test("edits to unknown artifacts and bad ids are refused", async () => {
  assert.equal((await send("POST", `/api/artifacts/${OTHER}/plan/versions`, { content: "x" })).status, 404);
  assert.equal((await send("POST", `/api/artifacts/${SESSION}/Bad%20Id/versions`, { content: "x" })).status, 404);
  assert.equal((await send("POST", `/api/artifacts/${SESSION}/plan/versions`, { content: "  " })).status, 400);
});

test("pins: add, list, remove; only pinned files can be read from anywhere", async () => {
  const file = path.join(tmp, "notes.md");
  assert.equal((await get(`/api/pinned/file?path=${encodeURIComponent(file)}`)).status, 403);
  let r = await (await send("POST", "/api/pins", { kind: "file", path: file })).json();
  assert.equal(r.pins.length, 1);
  assert.equal(r.pins[0].key, `file:${file}`);
  const read = await (await get(`/api/pinned/file?path=${encodeURIComponent(file)}`)).json();
  assert.equal(read.text, "# Pinned notes\n");

  r = await (await send("POST", "/api/pins", { kind: "artifact", sessionId: SESSION, id: "plan", title: "Plan" })).json();
  r = await (await send("POST", "/api/pins", { kind: "message", sessionId: SESSION, uuid: "a-t1", text: "hello", role: "assistant" })).json();
  assert.equal(r.pins.length, 3);
  // Pinning again doesn't duplicate.
  r = await (await send("POST", "/api/pins", { kind: "artifact", sessionId: SESSION, id: "plan", title: "Plan" })).json();
  assert.equal(r.pins.length, 3);
  assert.equal((await send("POST", "/api/pins", { kind: "file", path: "relative.txt" })).status, 400);

  r = await (await send("DELETE", `/api/pins?key=${encodeURIComponent(`file:${file}`)}`)).json();
  assert.equal(r.pins.length, 2);
  assert.equal((await get(`/api/pinned/file?path=${encodeURIComponent(file)}`)).status, 403);
});

test("the page shows notes as dim lines before the prompt, not in it", () => {
  const t = new Transcript();
  t.add({ type: "user", uuid: "x1", message: { role: "user", content: '<resonant-note say="Told Claude you reverted src/a.ts">long text for Claude</resonant-note>\n\nWhat now?' } }, false);
  const kinds = t.items.map((i) => i.kind);
  assert.deepEqual(kinds, ["notice", "user"]);
  assert.equal((t.items[0] as { text: string }).text, "Told Claude you reverted src/a.ts");
  assert.equal((t.items[1] as { text: string }).text, "What now?");
});

test("comments on diff lines go to Claude as one message", async () => {
  const { commentsPrompt } = await import("../web/src/components/ChangesPanel.tsx");
  const text = commentsPrompt([
    { name: "src/a.ts", side: "new", line: 12, code: "  const max = 120;", text: "Cap at 60." },
    { name: "src/b.ts", side: "old", line: 3, code: "log(`x`)", text: "Why remove this?" },
  ]);
  assert.equal(
    text,
    "Comments on your changes, from the diff:\n\nsrc/a.ts, line 12: `const max = 120;`\nCap at 60.\n\nsrc/b.ts, removed line 3: `log('x')`\nWhy remove this?",
  );
});
