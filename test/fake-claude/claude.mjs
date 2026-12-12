#!/usr/bin/env node
// A stand-in for Claude Code, for tests. It speaks the same stream-json protocol the Agent SDK
// uses with the real one (control requests on stdin and stdout, messages as JSON lines), so a
// test can drive Resonant end to end without signing in or spending anything.
//
// It answers each prompt from a script, decided by the prompt's words:
//   contains "permission"  asks to run a Bash command (offering "Allow always"), then says whether it ran,
//                          where an always-rule was kept, and what the person said on a Deny;
//                          "subagent permission" has a subagent ask
//   contains "question"    asks a multiple-choice question (AskUserQuestion; "two questions" asks two),
//                          then says what was answered
//   contains "compact"     says the conversation was compacted, as /compact does
//   "send file(s) <paths>" calls Resonant's send_file tool once per path (through the SDK, as Claude Code calls an
//                          in-process MCP server), so the page shows the file
//   "resonant-tool <server> <tool> <json>"  calls any of Resonant's in-process tools with those arguments
//   "claude-artifact publish <file>" / "claude-artifact read <claude.ai url>"
//                          calls Claude Code's own Artifact tool (claude.ai pages), which only exists when
//                          CLAUDE_CODE_ARTIFACT=1; a read saves the page under the session's tool-results, as the real one does
//   "what were you told?"  replies with what Resonant added to the system prompt, or that it added nothing
//   contains "slow"        takes FAKE_SLOW_MS (default 2 s) before it answers, as a long turn does
//   contains "busy"        hears "overloaded" from the API twice (api_retry), then answers
//   Resonant's restart note    (a turn picked up after a restart) says it carries on
//   "bench seed N"         writes N saved turns (a prompt, a command, an edit, two replies each), for the speed tests
//   "stream long [chunks ms]"  streams a 9 KB reply in small pieces (streaming.spec.ts)
//   "bench steps N [ms]"   a turn of N tool calls, one every ms (150 by default), then a reply (perf.spec.ts)
//   "live work [slow]"     streams a thought, a Write, an Edit and a long Bash (with tool_progress)
//                          as content-block deltas, the way Claude Code does with partial messages on
//   "background demo"      starts a dev server and a Monitor in the background, whose output
//                          get_task_output reads and stop_task ends
//   "long command"         a Bash command that runs until it ends (30 s) or is moved to the background
//   "how full am i?"       replies with the <resonant-context> line that came with the message, or says none came
//   "how is the day?"      replies with the <resonant-keep> line that came with the message, or says none came
//   "how is home?"         replies with the <resonant-home> line that came with the message, or says none came
//   "Name a git branch"    replies "plant-labels" (Resonant naming a worktree's branch)
//   "plant labels"         writes src/labels.ts in its folder: longest with Opus, shorter with Sonnet, one line with Haiku
//   "please run the dev server on <port>"  runs a Bash command that prints http://localhost:<port>/, as a dev server does
//                          (not "start ...": a session named that would match the phone test's Send/Start button)
//   "what did i attach?"   lists the pictures and documents that came with the message (each document's title and
//                          its lines that start with "selector:" or "- ")
//   "Write a git commit message" / "Write a GitHub pull request"
//                          replies with a made-up commit message or pull request (Resonant's Git drafts)
//   "write <file> <words>" writes the words to the file with its Write tool (relative to the folder), keeping
//                          a checkpoint of the file first when file checkpointing is on, as Claude Code does,
//                          so rewind_files can put it back
//   anything else          replies "You said: <prompt>"
// A side question (/btw, the side_question control request) is answered "By the way: <question>",
// and isn't written to the transcript.
// It writes the conversation to a transcript under CLAUDE_CONFIG_DIR, as Claude Code does,
// keeping a prompt's own uuid when the page gave one, and starting a resumed session at
// --resume-session-at (dropping the turn after it from the chain) when asked.

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

const args = process.argv.slice(2);
// The SDK passes flags as --name=value; a person might type --name value.
const flag = (name) => {
  const joined = args.find((a) => a.startsWith(`${name}=`));
  if (joined) return joined.slice(name.length + 1);
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
if (args.includes("--version")) {
  console.log("2.1.0 (Fake Claude Code)");
  process.exit(0);
}

// Claude Code names a project's folder after its real path, except on Linux. On Windows the
// real path can differ from the one it was started in (C:\Users\RUNNER~1\... is a short name
// for C:\Users\runneradmin\...), and the Agent SDK looks sessions up under the real one.
const cwd = process.platform === "linux" ? process.cwd() : fs.realpathSync.native(process.cwd());
const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
const projects = path.join(configDir, "projects");
const resume = flag("--resume");
let mode = flag("--permission-mode") || "default";
let model = flag("--model") || "claude-fake-1";
const sessionId = resume && !args.includes("--fork-session") ? resume : crypto.randomUUID();

function transcriptFile() {
  if (resume) {
    for (const dir of fs.existsSync(projects) ? fs.readdirSync(projects) : []) {
      const file = path.join(projects, dir, `${resume}.jsonl`);
      if (fs.existsSync(file)) return path.join(projects, dir, `${sessionId}.jsonl`);
    }
  }
  const dir = path.join(projects, cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${sessionId}.jsonl`);
}
const file = transcriptFile();
// Carry on the chain of messages, as Claude Code does when it resumes a session.
let lastUuid = null;
if (fs.existsSync(file)) {
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    try {
      const uuid = JSON.parse(line).uuid;
      if (uuid) lastUuid = uuid;
    } catch {
      // a partial last line
    }
  }
}
const resumeAt = flag("--resume-session-at");
if (resumeAt) lastUuid = resumeAt;
let turns = 0;
/** What the SDK asked to add to the end of the system prompt, from initialize. */
let appended = null;
// Resonant's one-off asks (Git drafts) keep no transcript, as with Claude Code's --no-session-persistence.
const persist = !args.includes("--no-session-persistence");
function record(entry, own) {
  const uuid = own || crypto.randomUUID();
  const line = { parentUuid: lastUuid, isSidechain: false, cwd, sessionId, version: "2.1.0", timestamp: new Date().toISOString(), uuid, ...entry };
  lastUuid = uuid;
  if (persist) fs.appendFileSync(file, JSON.stringify(line) + "\n");
  return uuid;
}

const out = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
const pending = new Map();
let counter = 0;
function ask(request) {
  const id = `fake-${++counter}`;
  out({ type: "control_request", request_id: id, request });
  return new Promise((resolve) => pending.set(id, resolve));
}
const reply = (request_id, response = {}) => out({ type: "control_response", response: { subtype: "success", request_id, response } });

function assistant(content) {
  const message = { id: `msg_${crypto.randomUUID()}`, type: "message", role: "assistant", model, content, stop_reason: null, usage: { input_tokens: 10, output_tokens: 5 } };
  const uuid = record({ type: "assistant", message });
  out({ type: "assistant", message, parent_tool_use_id: null, session_id: sessionId, uuid });
}
function toolResult(id, text, isError = false) {
  const message = { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text, is_error: isError }] };
  const uuid = record({ type: "user", message });
  out({ type: "user", message, parent_tool_use_id: null, session_id: sessionId, uuid });
}
/** When the turn now ending began, for the result's times (a "slow" turn takes seconds). */
let turnStarted = Date.now();
function result(text) {
  const took = Math.max(5, Date.now() - turnStarted);
  out({
    type: "result", subtype: "success", is_error: false, duration_ms: took, duration_api_ms: took, num_turns: 1, result: text,
    session_id: sessionId, total_cost_usd: 0, usage: { input_tokens: 10, output_tokens: Math.max(5, Math.round(String(text ?? "").length / 4)) }, modelUsage: {}, permission_denials: [], uuid: crypto.randomUUID(),
  });
}

// Claude Code switches its Artifact tool off under the SDK unless this is set.
const artifactsOn = process.env.CLAUDE_CODE_ARTIFACT === "1";

/** Claude Code's own Artifact tool, as far as Resonant cares: publish a local page, or read one back. */
function claudeArtifact(action, arg) {
  const id = `toolu_${crypto.randomUUID().slice(0, 8)}`;
  if (action === "publish") {
    const input = { file_path: path.resolve(cwd, arg), icon: "page", description: "A page for the test." };
    assistant([{ type: "tool_use", id, name: "Artifact", input }]);
    const key = "Fk" + crypto.createHash("sha1").update(input.file_path).digest("hex").slice(0, 20);
    toolResult(id, `Published "${path.basename(arg)}" to https://claude.ai/artifact/${key}\nPrivate to you. This session now watches it.`);
    return true;
  }
  const input = { action: "read", url: arg };
  assistant([{ type: "tool_use", id, name: "Artifact", input }]);
  const key = /artifact\/([A-Za-z0-9_-]+)/.exec(arg)?.[1] ?? "missing";
  const saved = path.join(path.dirname(file), sessionId, "tool-results", `artifact-${key.toLowerCase()}.html`);
  const html = `<!doctype html><html><head><meta charset=utf8><title>Garden plan</title><style>:root{--bg:#fff;--fg:#222}:root[data-theme="dark"]{--bg:#16130f;--fg:#eee}body{margin:0;padding:24px;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui}h1{font-size:22px}</style></head><body><h1>Garden plan</h1><p>Tomatoes in bed two, beans along the fence.</p></body></html>`;
  fs.mkdirSync(path.dirname(saved), { recursive: true });
  fs.writeFileSync(saved, html);
  toolResult(id, `Artifact ${key} · version 1795689700-0df5 · owned by you (writer) · private · ${html.length} bytes\nSaved file: ${saved}\n<cowritten-artifact-html>${html.slice(0, 80)}`);
  return true;
}

// File checkpoints, as Claude Code keeps them when the SDK turns them on: each of the person's
// messages is a checkpoint, and a file's first change after one keeps a copy of it as it was.
// Kept beside the transcript, so a resumed process can rewind too.
const checkpointing = process.env.CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING === "true";
const historyFile = file.replace(/\.jsonl$/, ".file-history.json");
function readHistory() {
  try {
    return JSON.parse(fs.readFileSync(historyFile, "utf8"));
  } catch {
    return { messages: [], backups: [] };
  }
}
let history = readHistory();
function checkpoint(uuid) {
  if (!checkpointing || !uuid) return;
  history.messages.push(uuid);
  fs.writeFileSync(historyFile, JSON.stringify(history));
}
/** Before a file changes: keep it as it was, once per checkpoint. */
function keepBefore(target) {
  if (!checkpointing || !history.messages.length) return;
  const at = history.messages[history.messages.length - 1];
  if (history.backups.some((b) => b.at === at && b.path === target)) return;
  const existed = fs.existsSync(target);
  history.backups.push({ at, path: target, existed, data: existed ? fs.readFileSync(target, "utf8") : null });
  fs.writeFileSync(historyFile, JSON.stringify(history));
}
/** What rewinding to a checkpoint does: each file goes back to its first copy kept at or after it. */
function rewindFiles(uuid, dryRun) {
  if (!checkpointing) return { canRewind: false, error: "File rewinding is not enabled." };
  const from = history.messages.indexOf(uuid);
  if (from < 0) return { canRewind: false, error: "No file checkpoint found for this message." };
  const later = new Set(history.messages.slice(from));
  const first = new Map();
  for (const b of history.backups) if (later.has(b.at) && !first.has(b.path)) first.set(b.path, b);
  const changed = [];
  let insertions = 0, deletions = 0;
  for (const b of first.values()) {
    const now = fs.existsSync(b.path) ? fs.readFileSync(b.path, "utf8") : null;
    if (now === b.data) continue;
    changed.push(b.path);
    insertions += b.data ? b.data.split("\n").length : 0;
    deletions += now ? now.split("\n").length : 0;
    if (!dryRun) {
      if (b.existed) fs.writeFileSync(b.path, b.data);
      else fs.rmSync(b.path, { force: true });
    }
  }
  return dryRun ? { canRewind: true, filesChanged: changed, insertions, deletions } : { canRewind: true };
}

let initSent = false;
function init() {
  if (initSent) return;
  initSent = true;
  out({
    type: "system", subtype: "init", cwd, session_id: sessionId, tools: ["Bash", "Read", "Edit", ...(artifactsOn ? ["Artifact", "ArtifactComments", "ArtifactData"] : [])], mcp_servers: [], model,
    permissionMode: mode, slash_commands: ["compact", "clear"], apiKeySource: "none", claude_code_version: "2.1.0", output_style: "default",
    agents: [], skills: [], plugins: [], uuid: crypto.randomUUID(),
  });
}

async function turn(text, uuid, content = text, heard = null, keepLine = null, homeLine = null) {
  init();
  turns++;
  // Saved as sent, files included, the way Claude Code keeps a prompt.
  const own = record({ type: "user", message: { role: "user", content } }, uuid);
  checkpoint(own);
  if (/compact/i.test(text)) {
    out({ type: "system", subtype: "status", status: "compacting", session_id: sessionId, uuid: crypto.randomUUID() });
    const boundary = { type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "manual", pre_tokens: 182000, post_tokens: 14000 }, session_id: sessionId };
    out({ ...boundary, uuid: record({ type: "system", subtype: "compact_boundary", compactMetadata: { trigger: "manual", preTokens: 182000 } }) });
    record({ type: "user", isCompactSummary: true, isVisibleInTranscriptOnly: true, message: { role: "user", content: "This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.\n\nSummary: the person and Claude planned tomato beds." } });
    out({ type: "system", subtype: "status", status: null, compact_result: "success", session_id: sessionId, uuid: crypto.randomUUID() });
  }
  if (/\bbusy\b/i.test(text)) {
    for (const attempt of [1, 2]) {
      out({ type: "system", subtype: "api_retry", attempt, max_retries: 10, retry_delay_ms: 1500, error_status: 529, error: "server_error", session_id: sessionId, uuid: crypto.randomUUID() });
      await new Promise((r) => setTimeout(r, Number(process.env.FAKE_RETRY_MS) || 1500));
    }
  }
  if (/\bslow\b/i.test(text) && !/^\s*live work/i.test(text)) await new Promise((r) => setTimeout(r, Number(process.env.FAKE_SLOW_MS) || 2000));
  // Resonant picked a turn up after a restart (server/turns.ts carryOnNote).
  if (/^\s*<resonant-note say="[^"]*">Resonant, the app running this session, restarted while you were working/.test(text)) {
    const said = "Carrying on: the third bed is dug too.";
    assistant([{ type: "text", text: said }]);
    result(said);
    return;
  }
  if (/^what were you told\?$/i.test(text.trim())) {
    const said = appended ? `Resonant told me:\n\n${appended}` : "Resonant added nothing to my system prompt.";
    assistant([{ type: "text", text: said }]);
    result(said);
    return;
  }
  if (/^how is home\?$/i.test(text.trim())) {
    const said = homeLine ? `Home says: ${homeLine}` : "No Home line came with this message.";
    assistant([{ type: "text", text: said }]);
    result(said);
    return;
  }
  if (/^how is the day\?$/i.test(text.trim())) {
    const said = keepLine ? `Keep says: ${keepLine}` : "No Keep line came with this message.";
    assistant([{ type: "text", text: said }]);
    result(said);
    return;
  }
  if (/^how full am i\?$/i.test(text.trim())) {
    const said = heard ? `Resonant says: ${heard}` : "No context note came with this message.";
    assistant([{ type: "text", text: said }]);
    result(said);
    return;
  }
  if (/question/i.test(text)) {
    // AskUserQuestion, as Claude Code asks it: through can_use_tool, answers back in the input.
    const id = `toolu_${crypto.randomUUID().slice(0, 8)}`;
    const input = {
      questions: [
        {
          question: "Which beds should get the tomatoes?",
          header: "Beds",
          multiSelect: false,
          options: [
            { label: "North bed", description: "More sun in the afternoon" },
            { label: "Raised bed", description: "Drains faster after rain" },
          ],
        },
        ...(/two questions/i.test(text)
          ? [{
              question: "What should go in with them?",
              header: "Companions",
              multiSelect: true,
              options: [
                { label: "Basil", description: "Keeps pests off" },
                { label: "Marigolds", description: "Bright, and pests hate them" },
                { label: "Chives", description: "Small, hardy" },
              ],
            }]
          : []),
      ],
    };
    assistant([{ type: "tool_use", id, name: "AskUserQuestion", input }]);
    const answer = await ask({ subtype: "can_use_tool", tool_name: "AskUserQuestion", input, tool_use_id: id, permission_suggestions: [] });
    const answers = answer?.behavior === "allow" ? answer.updatedInput?.answers ?? {} : null;
    if (answers && Object.keys(answers).length) {
      const said = Object.entries(answers).map(([q, a]) => `"${q}"="${a}"`).join(", ");
      toolResult(id, `User has answered your questions: ${said}. You can now continue with the user's answers in mind.`);
      const reply = `You answered: ${Object.values(answers).join(" / ")}`;
      assistant([{ type: "text", text: reply }]);
      result(reply);
    } else {
      toolResult(id, answer?.message || "No answer", true);
      const reply = answer?.behavior === "allow" ? "I got no answers back." : `No answer, so I'll carry on. (${answer?.message || ""})`;
      assistant([{ type: "text", text: reply }]);
      result(reply);
    }
    return;
  }
  if (/permission/i.test(text)) {
    const id = `toolu_${crypto.randomUUID().slice(0, 8)}`;
    const input = { command: "echo hello from the fake", description: "Say hello" };
    // "subagent permission": a subagent asks, as Claude Code reports one (task_started, then agent_id).
    const agentId = /subagent/i.test(text) ? `a${crypto.randomUUID().slice(0, 15).replace(/-/g, "")}` : undefined;
    if (agentId) {
      out({ type: "system", subtype: "task_started", task_id: agentId, task_type: "local_agent", tool_use_id: `toolu_parent`, description: "Check the soil", subagent_type: "Explore", session_id: sessionId, uuid: crypto.randomUUID() });
    }
    assistant([{ type: "tool_use", id, name: "Bash", input }]);
    const suggestions = [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "echo hello:*" }], behavior: "allow", destination: "localSettings" }];
    const answer = mode === "bypassPermissions" || mode === "acceptEdits"
      ? { behavior: "allow" }
      : await ask({ subtype: "can_use_tool", tool_name: "Bash", input, tool_use_id: id, permission_suggestions: suggestions, ...(agentId ? { agent_id: agentId } : {}) });
    if (answer?.behavior === "allow") {
      toolResult(id, "hello from the fake");
      // Saying where an "Allow always" rule went lets a test see the page asked for it.
      // Each case says something of its own, so page tests that look for one reply find one.
      const kept = (answer.updatedPermissions ?? []).filter((u) => u.type === "addRules");
      const said = kept.length
        ? `Ran it, and I won't ask again (kept in ${kept.map((u) => u.destination).join(", ")}).`
        : agentId
          ? "The Explore subagent ran it."
          : "Ran it: hello from the fake.";
      assistant([{ type: "text", text: said }]);
      result("Ran it.");
    } else {
      toolResult(id, answer?.message || "Denied", true);
      const why = /said what to do instead: (.*)$/s.exec(answer?.message || "");
      assistant([{ type: "text", text: why ? `Not running it. You said: ${why[1]}` : "Okay, I didn't run it." }]);
      result("Denied.");
    }
    return;
  }
  // A reply with a diagram, maths and file paths (reading.spec.ts), about a file it writes first.
  if (/^show (?:me )?a rich reply$/i.test(text.trim())) {
    const file = path.join(cwd, "src", "beds.ts");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (!fs.existsSync(file)) fs.writeFileSync(file, Array.from({ length: 40 }, (_, i) => (i === 11 ? "export const spacing = 45; // cm between plants" : `// line ${i + 1}`)).join("\n") + "\n");
    assistant([{ type: "text", text: RICH_REPLY }]);
    result("Rich reply.");
    return;
  }
  const art = /^claude-artifact (publish|read) (\S+)$/.exec(text.trim());
  if (art) {
    if (!artifactsOn) {
      const said = "I don't have the Artifact tool here.";
      assistant([{ type: "text", text: said }]);
      result(said);
      return;
    }
    claudeArtifact(art[1], art[2]);
    const said = art[1] === "publish" ? "Published it on claude.ai." : "Opened it.";
    assistant([{ type: "text", text: said }]);
    result(said);
    return;
  }
  // Not Resonant's Git drafts ("Write a git commit message", "Write a GitHub pull request"), answered below.
  const write = /^Write a (git commit message|GitHub pull request)/.test(text) ? null : /^write (\S+) ([\s\S]+)$/i.exec(text.trim());
  if (write) {
    const id = `toolu_${crypto.randomUUID().slice(0, 8)}`;
    const target = path.resolve(cwd, write[1]);
    const input = { file_path: target, content: write[2] + "\n" };
    assistant([{ type: "tool_use", id, name: "Write", input }]);
    keepBefore(target);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, input.content);
    toolResult(id, `File written: ${target}`);
    const said = `Wrote ${write[1]}.`;
    assistant([{ type: "text", text: said }]);
    result(said);
    return;
  }
  const any = /^resonant-tool (\w+) (\w+) (\{.*\})$/s.exec(text.trim());
  if (any) {
    const id = `toolu_${crypto.randomUUID().slice(0, 8)}`;
    const input = JSON.parse(any[3]);
    assistant([{ type: "tool_use", id, name: `mcp__${any[1]}__${any[2]}`, input }]);
    const res = await callTool(any[2], input, any[1]);
    toolResult(id, res.text, res.isError);
    assistant([{ type: "text", text: res.isError ? "That didn't work." : "Done." }]);
    result("Done.");
    return;
  }
  const send = /send (?:me )?(?:the )?files? (.+)$/i.exec(text.trim());
  if (send) {
    // One call per file, one after another, as Claude does for several pictures.
    let failed = false;
    for (const file of send[1].split(/[\s,]+/).filter((f) => f && f !== "and")) {
      const id = `toolu_${crypto.randomUUID().slice(0, 8)}`;
      const input = { path: file, note: "Here it is, as promised." };
      assistant([{ type: "tool_use", id, name: "mcp__resonant__send_file", input }]);
      const res = await callTool("send_file", input);
      toolResult(id, res.text, res.isError);
      failed ||= res.isError;
    }
    const said = failed ? "I couldn't send it." : "Sent it.";
    assistant([{ type: "text", text: said }]);
    result(said);
    return;
  }
  if (/^Name a git branch/.test(text)) {
    assistant([{ type: "text", text: "plant-labels" }]);
    result("plant-labels");
    return;
  }
  // "plant labels": writes a file in its folder, differently per model, so tries in worktrees differ.
  if (/plant labels/i.test(text)) {
    const big = !/sonnet|haiku/i.test(model);
    const tiny = /haiku/i.test(model);
    const body = big
      ? 'export interface Label {\n  name: string;\n  sown: string;\n}\n\nexport function label(l: Label) {\n  return `${l.name}, sown ${l.sown}`;\n}\n'
      : tiny
        ? "export const label = (name: string) => name.toUpperCase();\n"
        : 'export function label(name: string, sown = new Date()) {\n  return `${name} (${sown.toLocaleDateString()})`;\n}\n';
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "labels.ts"), body);
    if (big) {
      fs.mkdirSync(path.join(cwd, "notes"), { recursive: true });
      fs.writeFileSync(path.join(cwd, "notes", "labels.md"), "# Labels\n\nName and sowing date on every pot.\n");
    }
    const said = big
      ? "Added **plant labels** in `src/labels.ts`: each label has the plant's name and the day it was sown, and `notes/labels.md` says how to use them."
      : tiny
        ? "Added a one-line `label()` in `src/labels.ts` that prints the plant's name in capitals."
        : "Added `label()` in `src/labels.ts`: the plant's name with today's date after it. No notes file; say if you want one.";
    assistant([{ type: "text", text: said }]);
    result(said);
    return;
  }
  const dev = /^please run the dev server on (\d+)$/i.exec(text.trim());
  if (dev) {
    const id = `toolu_${crypto.randomUUID().slice(0, 8)}`;
    assistant([{ type: "tool_use", id, name: "Bash", input: { command: "npm run dev", description: "Start the dev server" } }]);
    toolResult(id, `  VITE v6.0.0  ready in 312 ms\n\n  ➜  Local:   http://localhost:${dev[1]}/\n`);
    assistant([{ type: "text", text: "It's running." }]);
    result("It's running.");
    return;
  }
  if (/^what did i attach\?$/i.test(text.trim())) {
    const blocks = Array.isArray(content) ? content : [];
    const lines = [`${blocks.filter((b) => b.type === "image").length} pictures.`];
    for (const b of blocks.filter((b) => b.type === "document")) {
      lines.push(`Document: ${b.title}`);
      for (const l of String(b.source?.data ?? "").split("\n")) if (/^(selector:|- )/.test(l)) lines.push(`  ${l}`);
    }
    const said = lines.join("\n");
    assistant([{ type: "text", text: said }]);
    result(said);
    return;
  }
  if (/^Write a git commit message/.test(text) || /^Write a GitHub pull request/.test(text)) {
    const pr = /^Write a GitHub pull request/.test(text);
    const said = pr
      ? "Add the seed shop checkout page\n\nAdds a checkout page to the seed shop, with a typed basket and a running total.\n\n- Checkout page with a Pay button\n- Basket items are typed, with a running total\n- Notes on what to stock next"
      : "Type the basket and add a running total\n\nThe basket now holds seed names, and the total updates as items go in.";
    assistant([{ type: "text", text: said }]);
    result(said);
    return;
  }
  // The speed test (streaming.spec.ts): a long saved history, then a long reply streamed in small chunks.
  const seed = /^bench seed (\d+)$/i.exec(text.trim());
  if (seed) {
    seedHistory(Number(seed[1]));
    assistant([{ type: "text", text: "Seeded." }]);
    result("Seeded.");
    return;
  }
  // The speed bench (perf.spec.ts): a turn of N tool calls, one every `ms`, then a short reply.
  const steps = /^bench steps (\d+)(?: (\d+))?$/i.exec(text.trim());
  if (steps) {
    await benchSteps(Number(steps[1]), Number(steps[2] || 150));
    return;
  }
  const livework = /^live work( slow)?$/i.exec(text.trim());
  if (livework) {
    await liveWork(livework[1] ? 4 : 1);
    return;
  }
  if (/^background demo$/i.test(text.trim())) {
    backgroundDemo();
    return;
  }
  if (/^long command$/i.test(text.trim())) {
    await longCommand();
    return;
  }
  const stream = /^stream long(?: (\d+) (\d+))?$/i.exec(text.trim());
  if (stream) {
    await streamReply(benchReply(), Number(stream[1] || 1200), Number(stream[2] || 10000));
    return;
  }
  // "background agent [for N seconds] [to <job>]": an Agent call that runs in the background,
  // as Claude Code 2.1.332 does by default, and reports back on its own later.
  const agentAsk = /background agent(?: for (\d+) seconds?)?(?: to (.+))?$/i.exec(text.trim());
  if (agentAsk) {
    backgroundAgent(Number(agentAsk[1] || 2), agentAsk[2] || "check the soil");
    return;
  }
  const answer = `You said: ${text}`;
  assistant([{ type: "text", text: answer }]);
  result(answer);
}

/** A working turn: `n` reads and commands, each with its result, one every `ms`, then a reply. */
async function benchSteps(n, ms) {
  for (let i = 1; i <= n; i++) {
    const id = `toolu_step_${crypto.randomUUID().slice(0, 8)}`;
    const read = i % 2 === 1;
    assistant([{ type: "tool_use", id, name: read ? "Read" : "Bash", input: read ? { file_path: `${cwd}/src/bed-${i}.ts` } : { command: `npm test -- bed-${i}`, description: "Run the tests" } }]);
    await sleep(ms / 2);
    toolResult(id, read ? `export const bed${i} = { moisture: ${i} };` : `ok ${i} - bed\n# pass 1`);
    await sleep(ms / 2);
  }
  const said = `Went through ${n} steps.`;
  assistant([{ type: "text", text: said }]);
  result(said);
}

/** A reply like a real one: headings, lists, prose and code blocks, about 9 KB. */
function benchReply() {
  const parts = [];
  for (let i = 1; parts.join("").length < 9000; i++) {
    parts.push(
      `## Step ${i}: the ${["watering", "beds", "seedlings", "greenhouse", "compost"][i % 5]} module\n\n` +
        `This part reads the **sensor log**, keeps the last reading per bed, and flags a bed that has been dry for more than \`${i * 2}\` hours. ` +
        `It runs on every tick, so it has to stay cheap; see [the notes](https://example.com/notes/${i}) for why.\n\n` +
        `- Read the log from \`data/sensors-${i}.jsonl\`\n- Group readings by bed\n- Keep the newest one, and *only* that one\n\n` +
        "```ts\n" +
        `export function driest${i}(log: Reading[]): Reading | null {\n  let worst: Reading | null = null;\n  for (const r of log) {\n    if (!worst || r.moisture < worst.moisture) worst = r;\n  }\n  return worst;\n}\n` +
        "```\n\n" +
        `| Bed | Moisture | Last watered |\n| --- | --- | --- |\n| North | ${30 + i}% | 08:00 |\n| South | ${20 + i}% | 07:30 |\n\n`,
    );
  }
  return parts.join("") + "That's the whole plan.";
}

/** Stream `text` as `chunks` text deltas spread over `ms`, then the whole message, as Claude Code does with partial messages on. */
async function streamReply(text, chunks, ms) {
  const id = `msg_${crypto.randomUUID()}`;
  const ev = (event) => out({ type: "stream_event", event, parent_tool_use_id: null, session_id: sessionId, uuid: crypto.randomUUID() });
  ev({ type: "message_start", message: { id, type: "message", role: "assistant", model, content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 1 } } });
  ev({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
  const size = Math.ceil(text.length / chunks);
  const start = Date.now();
  for (let i = 0; i < chunks; i++) {
    const piece = text.slice(i * size, (i + 1) * size);
    if (!piece) break;
    ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: piece } });
    const wait = start + ((i + 1) * ms) / chunks - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  }
  ev({ type: "content_block_stop", index: 0 });
  ev({ type: "message_stop" });
  assistant([{ type: "text", text }]);
  result(text);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const streamEv = (event) => out({ type: "stream_event", event, parent_tool_use_id: null, session_id: sessionId, uuid: crypto.randomUUID() });
const system = (fields) => out({ type: "system", ...fields, session_id: sessionId, uuid: crypto.randomUUID() });

/** Streams one content block in `pieces` deltas over `ms`, then sends it whole as its own assistant message. */
async function streamBlock(block, pieces, ms) {
  const id = `msg_${crypto.randomUUID()}`;
  streamEv({ type: "message_start", message: { id, type: "message", role: "assistant", model, content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 1 } } });
  if (block.type === "thinking") {
    streamEv({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } });
    const size = Math.ceil(block.thinking.length / pieces);
    for (let i = 0; i * size < block.thinking.length; i++) {
      streamEv({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: block.thinking.slice(i * size, (i + 1) * size) } });
      await sleep(ms / pieces);
    }
  } else if (block.type === "tool_use") {
    streamEv({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: block.id, name: block.name, input: {} } });
    const json = JSON.stringify(block.input);
    const size = Math.ceil(json.length / pieces);
    for (let i = 0; i * size < json.length; i++) {
      streamEv({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: json.slice(i * size, (i + 1) * size) } });
      await sleep(ms / pieces);
    }
  } else {
    streamEv({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
    const size = Math.ceil(block.text.length / pieces);
    for (let i = 0; i * size < block.text.length; i++) {
      streamEv({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: block.text.slice(i * size, (i + 1) * size) } });
      await sleep(ms / pieces);
    }
  }
  streamEv({ type: "content_block_stop", index: 0 });
  streamEv({ type: "message_stop" });
  assistant([block]);
}

const WATER_TS = `import type { Bed, Reading } from "./types";

/** The bed that has gone longest without water, or null when every bed is fine. */
export function driestBed(beds: Bed[], log: Reading[], now = Date.now()): Bed | null {
  let worst: Bed | null = null;
  let longest = 0;
  for (const bed of beds) {
    const last = log.filter((r) => r.bed === bed.id && r.watered).at(-1);
    const since = now - (last?.at ?? 0);
    if (since > longest && since > bed.thirstAfterMs) {
      worst = bed;
      longest = since;
    }
  }
  return worst;
}

/** Litres for one watering, from the bed's size and today's heat. */
export function litresFor(bed: Bed, maxTempC: number): number {
  const base = bed.areaM2 * 4;
  return Math.round(base * (maxTempC > 25 ? 1.5 : 1) * 10) / 10;
}
`;

/** "live work": the steps of a turn arriving piece by piece. `slow` stretches it out (for screenshots). */
async function liveWork(slow) {
  const dir = path.join(cwd, "src");
  fs.mkdirSync(dir, { recursive: true });
  // A moment before the first block, as the real one takes: the page subscribes to a new session first.
  await sleep(1200);
  await streamBlock({ type: "thinking", thinking: "The beds dry out unevenly, so one global timer won't do.\nI need the last watering per bed, then compare against each bed's own threshold.\nThe log is append-only, so the newest reading per bed is the last one that says watered.\nI'll put that in water.ts and keep it pure, so it's easy to test.\nThen wire it into the scheduler and run the tests." }, 40, 2500 * slow);
  const write = { type: "tool_use", id: `toolu_${crypto.randomUUID().slice(0, 8)}`, name: "Write", input: { file_path: path.join(dir, "water.ts"), content: WATER_TS } };
  await streamBlock(write, 60, 3000 * slow);
  fs.writeFileSync(write.input.file_path, WATER_TS);
  toolResult(write.id, `File created successfully at: ${write.input.file_path}`);
  const edit = {
    type: "tool_use",
    id: `toolu_${crypto.randomUUID().slice(0, 8)}`,
    name: "Edit",
    input: { file_path: path.join(dir, "scheduler.ts"), old_string: "  const bed = beds[0];\n  water(bed, 2);", new_string: "  const bed = driestBed(beds, log);\n  if (!bed) return;\n  water(bed, litresFor(bed, forecast.maxTempC));" },
  };
  await streamBlock(edit, 30, 2000 * slow);
  toolResult(edit.id, "The file has been updated.");
  const bash = { type: "tool_use", id: `toolu_${crypto.randomUUID().slice(0, 8)}`, name: "Bash", input: { command: "npm test -- water", description: "Run the watering tests" } };
  await streamBlock(bash, 6, 300);
  const runFor = 3000 * slow;
  const started = Date.now();
  while (Date.now() - started < runFor) {
    await sleep(1000);
    out({ type: "tool_progress", tool_use_id: bash.id, tool_name: "Bash", parent_tool_use_id: null, elapsed_time_seconds: (Date.now() - started) / 1000, session_id: sessionId, uuid: crypto.randomUUID() });
  }
  toolResult(bash.id, "PASS src/water.test.ts\n  driestBed\n    ✓ picks the bed dry the longest (3 ms)\n    ✓ is null when all beds are fine (1 ms)\n\nTests: 2 passed, 2 total");
  const reply = "Done. `driestBed` in **src/water.ts** picks the bed that has gone longest without water, and the scheduler now waters that one, with more on hot days. Both new tests pass.";
  await streamBlock({ type: "text", text: reply }, 40, 1500 * slow);
  result(reply);
}

/** Background tasks this process runs: id -> { lines, description, type, toolUseId, timer }. */
const background = new Map();
function backgroundChanged() {
  system({ subtype: "background_tasks_changed", tasks: [...background.entries()].map(([task_id, t]) => ({ task_id, task_type: t.type, description: t.description })) });
}
function startBackground(type, description, toolUseId, lines) {
  const id = `b${crypto.randomUUID().slice(0, 6)}`;
  const task = { type, description, toolUseId, lines: [], timer: null };
  let i = 0;
  task.timer = setInterval(() => task.lines.push(lines[i++ % lines.length]), 400);
  task.lines.push(lines[i++]);
  background.set(id, task);
  backgroundChanged();
  system({ subtype: "task_started", task_id: id, tool_use_id: toolUseId, description, task_type: type, is_backgrounded: true });
  return id;
}
function endBackground(id, status) {
  const task = background.get(id);
  if (!task) return;
  clearInterval(task.timer);
  background.delete(id);
  system({ subtype: "task_updated", task_id: id, patch: { status: status === "stopped" ? "killed" : status, end_time: Date.now() } });
  system({ subtype: "task_notification", task_id: id, tool_use_id: task.toolUseId, status, output_file: "", summary: `${task.description} ${status}` });
  backgroundChanged();
}

const DEV_LINES = ["\x1b[32m  VITE v6.2.0\x1b[0m  ready in 412 ms", "  ➜  Local:   http://localhost:5173/", "  ➜  Network: use --host to expose", "12:04:11 [vite] page reload src/water.ts", "12:04:15 [vite] hmr update /src/App.tsx", "12:04:21 [vite] hmr update /src/beds/Bed.tsx"];
const WATCH_LINES = ["Watching data/sensors.jsonl", "north bed 31% (ok)", "south bed 22% (dry soon)", "east bed 40% (ok)", "south bed 21% (dry soon)"];

/** "background demo": a dev server and a Monitor left running, then a reply. */
function backgroundDemo() {
  const server = { type: "tool_use", id: `toolu_${crypto.randomUUID().slice(0, 8)}`, name: "Bash", input: { command: "npm run dev", description: "Start the dev server", run_in_background: true } };
  assistant([server]);
  const sid = startBackground("local_bash", "Start the dev server", server.id, DEV_LINES);
  toolResult(server.id, `Command running in background with ID: ${sid}. Output is being written to: /tmp/tasks/${sid}.output`);
  const watch = { type: "tool_use", id: `toolu_${crypto.randomUUID().slice(0, 8)}`, name: "Monitor", input: { command: "tail -f data/sensors.jsonl", description: "Watch the soil sensors" } };
  assistant([watch]);
  const wid = startBackground("monitor", "Watch the soil sensors", watch.id, WATCH_LINES);
  toolResult(watch.id, `Monitor started with ID: ${wid}.`);
  const said = "The dev server is up at http://localhost:5173 and I'm watching the soil sensors. Both keep running in the background.";
  assistant([{ type: "text", text: said }]);
  result(said);
}

/** Foreground commands that could move to the background: tool_use_id -> end it now. */
const foreground = new Map();
async function longCommand() {
  const bash = { type: "tool_use", id: `toolu_${crypto.randomUUID().slice(0, 8)}`, name: "Bash", input: { command: "npm run test:e2e", description: "Run the page tests" } };
  assistant([bash]);
  const started = Date.now();
  const moved = await new Promise((resolve) => {
    foreground.set(bash.id, () => resolve(true));
    const tick = setInterval(() => {
      out({ type: "tool_progress", tool_use_id: bash.id, tool_name: "Bash", parent_tool_use_id: null, elapsed_time_seconds: (Date.now() - started) / 1000, session_id: sessionId, uuid: crypto.randomUUID() });
      if (Date.now() - started > 30000) (clearInterval(tick), resolve(false));
    }, 1000);
    foreground.set(bash.id, () => (clearInterval(tick), resolve(true)));
  });
  foreground.delete(bash.id);
  if (moved) {
    const id = startBackground("local_bash", "Run the page tests", bash.id, ["Running 42 tests using 4 workers", "  ✓ home page (1.2s)", "  ✓ settings (0.8s)", "  ✓ session view (2.4s)"]);
    toolResult(bash.id, `Command was manually backgrounded by user with ID: ${id}. Output is being written to: /tmp/tasks/${id}.output`);
    const said = "The tests carry on in the background; I'll look at them when they finish.";
    assistant([{ type: "text", text: said }]);
    result(said);
  } else {
    toolResult(bash.id, "42 passed (30.0s)");
    assistant([{ type: "text", text: "All 42 page tests pass." }]);
    result("All 42 page tests pass.");
  }
}

/** Write `turns` past turns straight to the transcript (six lines each: prompt, reply, a command, an edit, and their results). */
function seedHistory(turns) {
  for (let i = 1; i <= turns; i++) {
    record({ type: "user", message: { role: "user", content: `Turn ${i}: tidy the ${i % 2 ? "watering" : "beds"} code and run the tests` } });
    const bash = `toolu_seed_b${i}`;
    const edit = `toolu_seed_e${i}`;
    const msg = (content) => ({ id: `msg_seed_${i}_${crypto.randomUUID().slice(0, 6)}`, type: "message", role: "assistant", model, content, stop_reason: null, usage: { input_tokens: 10, output_tokens: 5 } });
    record({ type: "assistant", message: msg([{ type: "text", text: `Looking at it. First the tests for turn ${i}.` }, { type: "tool_use", id: bash, name: "Bash", input: { command: `npm test -- beds-${i}`, description: "Run the tests" } }]) });
    record({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: bash, content: `ok ${i} - beds\nok ${i + 1} - watering\n# pass 2`, is_error: false }] } });
    record({ type: "assistant", message: msg([{ type: "tool_use", id: edit, name: "Edit", input: { file_path: `${cwd}/src/beds-${i}.ts`, old_string: `const dry = ${i};\nreturn dry;`, new_string: `const dry = ${i + 1};\nconst wet = false;\nreturn dry;` } }]) });
    record({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: edit, content: "The file has been updated.", is_error: false }] } });
    record({
      type: "assistant",
      message: msg([{ type: "text", text: `Done with turn ${i}. The change:\n\n\`\`\`ts\nexport function dryness${i}(bed: Bed) {\n  return bed.moisture < ${i % 40} ? "dry" : "ok";\n}\n\`\`\`\n\nTests pass, and **nothing else** changed.` }]),
    });
  }
}

/** Background subagents that haven't reported back yet, by task id: stop_task ends one. */
const agentsRunning = new Map();
function backgroundAgent(seconds, job) {
  const toolUseId = `toolu_${crypto.randomUUID().slice(0, 8)}`;
  const agentId = `a${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const description = job[0].toUpperCase() + job.slice(1);
  const prompt = `Please ${job}. Report what you find in two lines.`;
  assistant([{ type: "text", text: "Sending an agent." }, { type: "tool_use", id: toolUseId, name: "Agent", input: { description, prompt, subagent_type: "Explore", run_in_background: true } }]);
  const started = Date.now();
  out({ type: "system", subtype: "task_started", task_id: agentId, tool_use_id: toolUseId, description, subagent_type: "Explore", task_type: "local_agent", is_backgrounded: true, prompt, session_id: sessionId, uuid: crypto.randomUUID() });
  // Its own transcript, beside the session's, with the sidecar that names the call.
  const subDir = path.join(path.dirname(file), sessionId, "subagents");
  fs.mkdirSync(subDir, { recursive: true });
  const subFile = path.join(subDir, `agent-${agentId}.jsonl`);
  fs.writeFileSync(path.join(subDir, `agent-${agentId}.meta.json`), JSON.stringify({ agentType: "Explore", description, toolUseId, requestShape: "background", model: "haiku" }));
  let subParent = null;
  const subLine = (type, content) => {
    const uuid = crypto.randomUUID();
    const line = { parentUuid: subParent, isSidechain: true, agentId, cwd, sessionId, version: "2.1.0", timestamp: new Date().toISOString(), uuid, type, message: type === "assistant" ? { id: `msg_${uuid}`, type: "message", role: "assistant", model: "claude-haiku-5-5", content, usage: { input_tokens: 10, output_tokens: 5 } } : { role: "user", content } };
    subParent = uuid;
    fs.appendFileSync(subFile, JSON.stringify(line) + "\n");
  };
  subLine("user", prompt);
  const launch = `Async agent launched successfully.\nagentId: ${agentId} (internal ID)\nThe agent is working in the background. You will be notified automatically when it completes.`;
  const message = { role: "user", content: [{ type: "tool_result", tool_use_id: toolUseId, content: launch }] };
  const tool_use_result = { isAsync: true, status: "async_launched", agentId, description, prompt, resolvedModel: "claude-haiku-5-5" };
  out({ type: "user", message, parent_tool_use_id: null, session_id: sessionId, uuid: record({ type: "user", message, toolUseResult: tool_use_result }), tool_use_result });
  assistant([{ type: "text", text: "It's working on that in the background. I'll tell you when it reports back." }]);
  result("Sent.");

  let step = 0;
  const finish = (status) => {
    clearInterval(tick);
    agentsRunning.delete(agentId);
    const report = status === "completed" ? `**The soil is fine.** Moist at 5 cm, a little dry on top.` : null;
    if (report) subLine("assistant", [{ type: "text", text: report }]);
    const usage = { total_tokens: 1200 * (step + 1), tool_uses: step, duration_ms: Date.now() - started };
    const note = `<task-notification>\n<task-id>${agentId}</task-id>\n<tool-use-id>${toolUseId}</tool-use-id>\n<status>${status}</status>\n<summary>Agent "${description}" ${status === "completed" ? "finished" : "was stopped"}</summary>\n${report ? `<result>${report}</result>\n` : ""}<usage><subagent_tokens>${usage.total_tokens}</subagent_tokens><tool_uses>${usage.tool_uses}</tool_uses><duration_ms>${usage.duration_ms}</duration_ms></usage>\n</task-notification>`;
    record({ type: "attachment", attachment: { type: "queued_command", prompt: note } });
    out({ type: "system", subtype: "task_updated", task_id: agentId, patch: { status: status === "stopped" ? "killed" : status, end_time: Date.now() }, session_id: sessionId, uuid: crypto.randomUUID() });
    out({ type: "system", subtype: "task_notification", task_id: agentId, tool_use_id: toolUseId, status, output_file: "", summary: `Agent "${description}" finished`, usage, session_id: sessionId, uuid: crypto.randomUUID() });
    // Claude answers the report on its own: a turn nobody typed.
    chain = chain.then(() => {
      const said = status === "completed" ? "The agent reported back: the soil is fine, just a little dry on top." : "The agent was stopped before it finished.";
      assistant([{ type: "text", text: said }]);
      result(said);
    });
  };
  const tick = setInterval(() => {
    step++;
    const id = `toolu_${crypto.randomUUID().slice(0, 8)}`;
    subLine("assistant", [{ type: "tool_use", id, name: "Read", input: { file_path: path.join(cwd, `bed-${step}.txt`) } }]);
    subLine("user", [{ type: "tool_result", tool_use_id: id, content: "moist" }]);
    out({ type: "system", subtype: "task_progress", task_id: agentId, tool_use_id: toolUseId, description, subagent_type: "Explore", usage: { total_tokens: 1200 * step, tool_uses: step, duration_ms: Date.now() - started }, last_tool_name: "Read", session_id: sessionId, uuid: crypto.randomUUID() });
    if (Date.now() - started >= seconds * 1000) finish("completed");
  }, 500);
  agentsRunning.set(agentId, () => finish("stopped"));
}

// Resonant's own tools live in the SDK's process; Claude Code reaches them with mcp_message.
const mcpReady = new Map();
let mcpId = 0;
async function callTool(name, args, server = "resonant") {
  const rpc = (method, params) => ask({ subtype: "mcp_message", server_name: server, message: { jsonrpc: "2.0", id: ++mcpId, method, params } });
  if (!mcpReady.has(server)) mcpReady.set(server, rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake-claude", version: "1.0.0" } }));
  await mcpReady.get(server);
  const r = (await rpc("tools/call", { name, arguments: args }))?.mcp_response;
  const content = r?.result?.content ?? [{ type: "text", text: r?.error?.message ?? "No answer" }];
  return { text: content.map((c) => c.text ?? "").join("\n"), isError: Boolean(r?.result?.isError || r?.error) };
}

const RICH_REPLY = [
  "The beds are laid out in `src/beds.ts:12`, and the watering plan is in [the schedule](src/beds.ts#L30).",
  "",
  "```mermaid",
  "flowchart LR",
  "  Seed[Seed tray] --> Pot[Pot on]",
  "  Pot --> Bed[Plant out]",
  "  Bed --> Harvest",
  "```",
  "",
  "Each bed holds $n = \\lfloor w / s \\rfloor$ plants across, where $w$ is the width and $s$ the spacing:",
  "",
  "$$",
  "A = \\sum_{i=1}^{k} w_i \\cdot l_i",
  "$$",
  "",
  "Prices like $5 or $10 stay as they are.",
].join("\n");

function promptText(content) {
  let text = typeof content === "string" ? content : (content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
  // Resonant's Keep line comes first as a block of its own, then the context line at the front of the
  // person's words; the scripts below match on the words.
  const k = KEEP_LINE.exec(text);
  heardKeep = k ? k[1] : null;
  if (k) text = text.slice(k[0].length);
  // The Home line (now and then) rides in the same block, after the Keep line.
  const h = HOME_LINE.exec(text);
  heardHome = h ? h[1] : null;
  if (h) text = text.slice(h[0].length);
  const m = CONTEXT_LINE.exec(text);
  heardContext = m ? m[1] : null;
  return m ? text.slice(m[0].length) : text;
}
const CONTEXT_LINE = /^\s*<resonant-context\b[^>]*>([\s\S]*?)<\/resonant-context>\s*/;
const KEEP_LINE = /^\s*(<resonant-keep\b[^>]*>[\s\S]*?<\/resonant-keep>)\s*/;
let heardContext = null;
let heardKeep = null;
const HOME_LINE = /^\s*(<resonant-home\b[^>]*>[\s\S]*?<\/resonant-home>)\s*/;
let heardHome = null;

let chain = Promise.resolve();
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.type === "control_response") {
    const resolve = pending.get(msg.response?.request_id);
    pending.delete(msg.response?.request_id);
    resolve?.(msg.response?.response ?? (msg.response?.subtype === "error" ? { behavior: "deny", message: msg.response.error } : {}));
    return;
  }
  if (msg.type === "control_request") {
    const r = msg.request || {};
    switch (r.subtype) {
      case "initialize":
        appended = typeof r.appendSystemPrompt === "string" ? r.appendSystemPrompt : null;
        reply(msg.request_id, {
          commands: [{ name: "compact", description: "Compact the conversation", argumentHint: "" }],
          agents: [
            { name: "general-purpose", description: "General-purpose agent for multi-step tasks." },
            { name: "Explore", description: "Read-only search agent for finding code." },
            { name: "security-reviewer", description: "Reviews sign-in, secrets and anything that touches the network." },
          ],
          output_style: "default", available_output_styles: ["default"],
          models: [
            { value: "default", displayName: "Default", description: "The fake model" },
            { value: "opus", displayName: "Opus", description: "Opus 4.7 · Most capable for complex work", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high", "max"] },
            { value: "sonnet", displayName: "Sonnet", description: "Sonnet 5.5 · Efficient for routine tasks", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high"] },
            { value: "haiku", displayName: "Haiku", description: "Haiku 4.5 · Fastest for quick answers" },
          ],
          account: {}, pid: process.pid,
        });
        return;
      case "set_permission_mode":
        mode = r.mode;
        reply(msg.request_id, { mode });
        return;
      case "get_context_usage": {
        // Shaped like real Claude Code's answer: rows that add up to the window, a compaction
        // reserve, and the Messages row split up. Each turn adds 70k of messages.
        const max = 200000, buffer = 33000;
        const fixed = { system_prompt: 5200, system_tools: 16800, mcp_tools: 3400, memory_files: 2100, skills: 2500 };
        const messages = Math.max(0, 30000 + turns * 70000 - Object.values(fixed).reduce((a, b) => a + b, 0));
        const used = Object.values(fixed).reduce((a, b) => a + b, 0) + messages;
        const names = { system_prompt: "System prompt", system_tools: "System tools", mcp_tools: "MCP tools", memory_files: "Memory files", skills: "Skills" };
        const categories = [
          ...Object.entries(fixed).map(([id, tokens]) => ({ id, name: names[id], tokens, color: "inactive", kind: "used" })),
          { id: "system_tools_deferred", name: "System tools (deferred)", tokens: 21000, color: "inactive", isDeferred: true, kind: "deferred" },
          ...(messages ? [{ id: "messages", name: "Messages", tokens: messages, color: "purple", kind: "used" }] : []),
          { id: "autocompact_buffer", name: "Autocompact buffer", tokens: buffer, color: "inactive", kind: "buffer" },
          { id: "free_space", name: "Free space", tokens: Math.max(0, max - used - buffer), color: "promptBorder", kind: "free" },
        ];
        const share = (f) => Math.round(messages * f);
        reply(msg.request_id, {
          categories, totalTokens: used, maxTokens: max, rawMaxTokens: max, percentage: Math.round((used / max) * 100), gridRows: [], model,
          autoCompactThreshold: max - buffer, isAutoCompactEnabled: true,
          memoryFiles: [{ path: "/home/fake/.claude/CLAUDE.md", type: "User", tokens: 1300 }, { path: `${process.cwd()}/CLAUDE.md`, type: "Project", tokens: 800 }],
          mcpTools: [
            { name: "mcp__resonant__artifact", serverName: "resonant", tokens: 1600, isLoaded: true },
            { name: "mcp__resonant__context", serverName: "resonant", tokens: 300, isLoaded: true },
            { name: "mcp__home__look", serverName: "home", tokens: 1500, isLoaded: true },
            { name: "mcp__routines__add", serverName: "routines", tokens: 900, isLoaded: false },
          ],
          agents: [],
          skills: { totalSkills: 3, includedSkills: 3, tokens: 2500, skillFrontmatter: [{ name: "dataviz", source: "built-in", tokens: 1400 }, { name: "code-review", source: "built-in", tokens: 700 }, { name: "loop", source: "built-in", tokens: 400 }] },
          messageBreakdown: {
            userMessageTokens: share(0.08), assistantMessageTokens: share(0.22), toolCallTokens: share(0.1), toolResultTokens: share(0.55), attachmentTokens: share(0.05),
            redirectedContextTokens: 0, unattributedTokens: 0,
            toolCallsByType: messages ? [{ name: "Read", callTokens: share(0.02), resultTokens: share(0.35) }, { name: "Bash", callTokens: share(0.05), resultTokens: share(0.15) }, { name: "Grep", callTokens: share(0.03), resultTokens: share(0.05) }] : [],
            attachmentsByType: [],
          },
          apiUsage: null,
        });
        return;
      }
      case "rewind_files":
        reply(msg.request_id, rewindFiles(r.user_message_id, Boolean(r.dry_run)));
        return;
      case "set_model":
        model = r.model || "claude-fake-1";
        reply(msg.request_id);
        return;
      case "get_task_output": {
        const task = background.get(r.task_id);
        const output = task ? task.lines.join("\n") + "\n" : "";
        reply(msg.request_id, { output, total_bytes: output.length, truncated: false });
        return;
      }
      case "side_question":
        // /btw: answered from the conversation, never written to the transcript. "unanswerable" gets no answer.
        reply(msg.request_id, { response: /unanswerable/i.test(r.question || "") ? null : `By the way: ${r.question} (after ${turns} turn${turns === 1 ? "" : "s"})` });
        return;
      case "stop_task":
        agentsRunning.get(r.task_id)?.();
        endBackground(r.task_id, "stopped");
        reply(msg.request_id);
        return;
      case "background_tasks": {
        const end = foreground.get(r.tool_use_id);
        end?.();
        reply(msg.request_id, { backgrounded: Boolean(end) });
        return;
      }
      case "interrupt":
        for (const [id, resolve] of pending) {
          pending.delete(id);
          resolve({ behavior: "deny", message: "Interrupted" });
        }
        reply(msg.request_id);
        return;
      default:
        reply(msg.request_id);
        return;
    }
  }
  if (msg.type === "user") {
    if (msg.shouldQuery !== false) turnStarted = Date.now();
    if (msg.shouldQuery === false) {
      record({ type: "user", message: msg.message });
      return;
    }
    const text = promptText(msg.message?.content);
    const heard = heardContext;
    const keepLine = heardKeep;
    const homeLine = heardHome;
    chain = chain.then(() => turn(text, msg.uuid, msg.message?.content ?? text, heard, keepLine, homeLine)).catch((err) => process.stderr.write(String(err?.stack || err) + "\n"));
  }
});
rl.on("close", () => chain.then(() => process.exit(0)));
