// First, so the log in Settings › Diagnostics keeps everything from the start.
import "./start-log.js";
import fs from "node:fs";
import os from "node:os";
import http from "node:http";
import path from "node:path";
import express from "express";
import { WebSocketServer } from "ws";
import { config, ROOT } from "./config.js";
import { v3Leftovers, v3Message } from "./v3-guard.js";
import {
  clearFailures,
  clearSessionCookie,
  deviceIdOf,
  isAuthenticated,
  loginAllowed,
  onSignOutEverywhere,
  passwordMatches,
  recordFailure,
  requireAuth,
  refuseOtherOrigins,
  requirePassword,
  sameOrigin,
  setSessionCookie,
} from "./auth.js";
import { Hub } from "./hub.js";
import { compressText } from "./compress.js";
import { registerExtras } from "./extras.js";
import { listModels } from "./models.js";
import { sessionEnv } from "./runner.js";
import { LOCAL, bridgeSocket, localName, onMachineCard, registerMachines, startWatchers } from "./machines.js";
import { CardSync } from "./card-sync.js";
import { clodCommit, registerVersions } from "./versions.js";
import { confirmSdkStart } from "./sdk.js";
import { registerAgentSpace } from "./agent-space.js";
import { registerHud } from "./hud.js";
import { installCrashHandlers, noteCleanStop, startedAt } from "./diagnostics.js";
import { registerDiagnostics } from "./diagnostics-routes.js";
import { adoptAgentName, agentName, carryOnAfterRestart, onSettingsChange, registerSettings, sessionDefaults, setSpeechStatus, speechModel, tellVoicesApart, updateSettings } from "./clod-settings.js";
import { peerOf } from "./peers.js";
import { onDevicesRevoked } from "./devices.js";
import { registerDevices } from "./device-routes.js";
import { registerWorkbench } from "./workbench.js";
import { registerGit } from "./git-routes.js";
import { registerWorktrees } from "./worktree-routes.js";
import { registerChatAudio, registerSentFiles } from "./sent-files.js";
import { registerChat } from "./chat-routes.js";
import { registerBackdrops } from "./backdrop-routes.js";
import { registerFeed } from "./feed-routes.js";
import { registerPreview, startPreviewServer } from "./preview.js";
import { registerPreviewShot } from "./preview-check.js";
import { registerFolders } from "./folders.js";
import { registerFolderTrust } from "./folder-trust.js";
import { registerExtensions } from "./extensions.js";
import { setPinned } from "./pins.js";
import { Orchestrator } from "./orchestrator.js";
import { registerRoutines } from "./routines-routes.js";
import { setRoutineBackend } from "./routine-tools.js";
import { HomeStore, type Note } from "./home.js";
import { defaultEars, defaultSpeech, Hearing } from "./hearing.js";
import { hearingProcess } from "./listen/process.js";
import { Voices } from "./listen/voices.js";
import { VoiceServerRunner } from "./listen/remote.js";
import { registerVoiceServer, voiceServer } from "./voice-server-routes.js";
import { registerSpeak } from "./speak.js";
import { cloudVoice } from "./cloud-voice.js";
import { registerUsual } from "./usual.js";
import { registerGifs } from "./gifs.js";
import { registerCloudVoice } from "./cloud-voice-routes.js";
import { CloudEars, CloudSpeech } from "./listen/cloud.js";
import { setHomeBackend } from "./home-tools.js";
import { PlanLimits, registerHome } from "./home-routes.js";
import { KeepStore } from "./keep.js";
import { registerKeep } from "./keep-routes.js";
import { setKeepBackend } from "./keep-tools.js";
import { registerPush, sendPush } from "./push.js";
import { hasPasskeys, registerPasskeys } from "./passkeys.js";
import { attachTerminalSocket, closeAllTerminals, registerTerminal, terminalSockets } from "./terminal.js";
import { agentSteps, isSessionId, listAllSessions, sessionHistory, sessionInfo, setArchived, setTitle } from "./sessions.js";
import { agentFacts } from "./agent-facts.js";

// A folder that still holds Resonant 3 stops here, before anything is opened or written.
const v3 = v3Leftovers(ROOT, config.dataDir);
if (v3.length) {
  console.error(v3Message(v3));
  process.exit(1);
}

const hub = new Hub();
// Turns the last Resonant was running when it stopped: picked up once this one is listening.
const cutOff = hub.turns.take();
// An exception nothing caught: write down what was running (so the next start picks it up), then exit for PM2.
installCrashHandlers(() => hub.turns.freeze());
const orchestrator = new Orchestrator({
  startNew: (cwd, text, mode, limits) => hub.startFromServer(cwd, text, mode, limits),
  sendTo: (sessionId, text, mode, limits) => hub.sendFromServer(sessionId, text, mode, limits),
  changed: () => hub.notifyRoutinesChanged(),
});
hub.onPresence = () => orchestrator.notePresence();
hub.onSessionMoved = (from, to) => orchestrator.followSession(from, to);
setRoutineBackend(orchestrator);
const home = new HomeStore(
  undefined,
  () => hub.notifyHomeChanged(),
  { get: agentName, set: (name) => void updateSettings({ agentName: name }) },
  localName,
);
// Your card is the same on every machine: share each change, and take in theirs.
const cardSync = new CardSync(home);
home.onCardChange = () => {
  hub.notifyCardChanged();
  cardSync.changed();
};
onMachineCard((id) => void cardSync.syncWith(id));
// Home kept its own name for the agent before Settings did; carry it over once.
if (home.legacyCompanion) adoptAgentName(home.legacyCompanion);
onSettingsChange((changed) => {
  hub.notifyHomeChanged();
  // The home-session tag on rows comes from Settings too; other settings leave the list alone.
  if (changed.includes("noResume")) hub.notifySessionsChanged();
});
setHomeBackend(home);
// Keep: the Ledger and the shelves after it, on this machine only (data/keep/). Off unless turned on.
const keep = new KeepStore(undefined, () => hub.notifyKeepChanged());
setKeepBackend(keep);
// Claude can't hear audio, so Resonant listens: voice notes on Home and audio sent in chat. Sounds
// are named, and what's said is written down.
// A voice server (Settings › Hearing) hears first when one is connected and on; this machine's
// hearing process stays behind it for every miss.
const hearingRunner = new VoiceServerRunner(hearingProcess, voiceServer);
const voices = new Voices(config.dataDir, tellVoicesApart);
// The cloud (Settings › Hearing › Cloud) hears first when it's switched on, ahead of both.
const hearing = new Hearing(
  new CloudEars(defaultEars(config.dataDir, hearingRunner), cloudVoice),
  new CloudSpeech(defaultSpeech(config.dataDir, speechModel, hearingRunner), cloudVoice),
  voices,
);
cloudVoice.onChange = () => hearing.earsChanged();
hub.hearing = hearing;
setSpeechStatus(() => {
  const w = hearing.known?.words;
  return w ? (w.command ?? w.reason) : null;
});
onSettingsChange((changed) => changed.includes("speechModel") && hearing.speechChanged());
onSettingsChange((changed) => changed.includes("tellVoicesApart") && tellVoicesApart() && void voices.prepare().catch(() => undefined));
hearing.onStatus = () => hub.notifyHomeChanged();
const listenToNote = (note: Note) => {
  const file = note.audio && home.filePath(note.audio.id);
  if (file) void hearing.hearWithPicture(file).then((heard) => home.setHeard(note.id, heard));
};
home.onAudioNote = listenToNote;
void hearing.status().then((st) => {
  hub.notifyHomeChanged();
  if (st.available) for (const note of home.unheard()) listenToNote(note);
});
const planLimits = new PlanLimits();
hub.onSessionMessage = (message) => {
  if (planLimits.observe(message)) hub.notifyHomeChanged();
};
const app = express();
app.disable("x-powered-by");
app.set("trust proxy", "loopback");

app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});
app.use(compressText());
app.use(requirePassword);
app.use("/api", refuseOtherOrigins);
app.use(express.json({ limit: "1mb" }));

app.post("/api/login", (req, res) => {
  const ip = req.ip ?? "unknown";
  if (!loginAllowed(ip)) {
    res.status(429).json({ error: "Too many attempts. Try again in a few minutes." });
    return;
  }
  if (!passwordMatches(req.body?.password)) {
    recordFailure(ip);
    res.status(401).json({ error: "Wrong password" });
    return;
  }
  clearFailures(ip);
  setSessionCookie(req, res);
  res.json({ ok: true });
});

app.post("/api/logout", (_req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.get("/api/me", (req, res) => {
  // passkeys: whether this address has any, so the sign-in page can offer the button.
  res.json({ authenticated: isAuthenticated(req), passkeys: hasPasskeys(req.get("host")) });
});
registerPasskeys(app);

app.get("/api/info", requireAuth, (_req, res) => {
  res.json({ hostname: os.hostname(), name: localName(), platform: process.platform, commit: clodCommit(), agentName: agentName() });
});

app.get("/api/sessions", requireAuth, async (_req, res, next) => {
  try {
    res.json({ sessions: await listAllSessions(hub.registry) });
  } catch (err) {
    next(err);
  }
});

app.get("/api/sessions/:id/messages", requireAuth, async (req, res, next) => {
  try {
    const id = String(req.params.id);
    if (!isSessionId(id)) {
      res.status(404).json({ error: "Unknown session" });
      return;
    }
    const info = await sessionInfo(id);
    // The newest 300 by default; "Show earlier" asks for more with ?limit=, an export for all with ?all=1.
    const asked = Number(req.query.limit);
    const limit = req.query.all === "1" ? Infinity : Number.isInteger(asked) && asked > 0 ? Math.min(asked, 100_000) : undefined;
    const [history, agents] = await Promise.all([sessionHistory(id, info?.cwd, limit), agentFacts(id).catch(() => [])]);
    res.json({ info: info ?? null, ...history, agents });
  } catch (err) {
    next(err);
  }
});

// One subagent's steps so far, and what the transcript knows about it: for an agent row
// opened while the agent works in the background, whose steps don't stream to the page.
app.get("/api/sessions/:id/agents/:toolUseId", requireAuth, async (req, res, next) => {
  try {
    const id = String(req.params.id);
    const toolUseId = String(req.params.toolUseId);
    if (!isSessionId(id) || !/^[\w-]{1,128}$/.test(toolUseId)) {
      res.status(404).json({ error: "Unknown agent" });
      return;
    }
    const facts = (await agentFacts(id)).find((f) => f.toolUseId === toolUseId) ?? null;
    if (!facts?.agentId || !/^[\w-]{1,128}$/.test(facts.agentId)) {
      res.json({ facts, messages: [] });
      return;
    }
    const info = await sessionInfo(id);
    const messages = await agentSteps(id, info?.cwd, facts.agentId, toolUseId).catch(() => []);
    res.json({ facts, messages });
  } catch (err) {
    next(err);
  }
});

app.post("/api/sessions/:id/archive", requireAuth, async (req, res, next) => {
  try {
    const id = String(req.params.id);
    if (!isSessionId(id)) {
      res.status(404).json({ error: "Unknown session" });
      return;
    }
    await setArchived(id, req.body?.archived !== false);
    hub.notifySessionsChanged();
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

app.post("/api/sessions/:id/title", requireAuth, async (req, res, next) => {
  try {
    const id = String(req.params.id);
    const title = req.body?.title;
    if (!isSessionId(id)) {
      res.status(404).json({ error: "Unknown session" });
      return;
    }
    if (typeof title !== "string" || !title.trim()) {
      res.status(400).json({ error: "A title can't be empty" });
      return;
    }
    const saved = await setTitle(id, title);
    hub.notifySessionsChanged();
    res.json({ title: saved });
  } catch (err) {
    if ((err as Error).message === "Session not found") {
      res.status(404).json({ error: "Unknown session" });
      return;
    }
    next(err);
  }
});

app.post("/api/sessions/:id/pin", requireAuth, (req, res) => {
  const id = String(req.params.id);
  if (!isSessionId(id)) {
    res.status(404).json({ error: "Unknown session" });
    return;
  }
  setPinned(id, req.body?.pinned !== false);
  hub.notifySessionsChanged();
  res.json({ ok: true });
});

app.get("/api/models", requireAuth, async (_req, res, next) => {
  try {
    res.json({ models: await listModels(sessionEnv()), defaults: sessionDefaults() });
  } catch (err) {
    next(err);
  }
});

registerExtras(app);
registerMachines(app);
registerDevices(app);
registerSettings(app);
registerVoiceServer(app);
registerSpeak(app);
registerCloudVoice(app);
registerGifs(app);
registerUsual(app);
registerAgentSpace(app);
registerHud(app);
registerVersions(app, { busy: () => hub.registry.all().some((r) => r.status !== "idle"), name: localName });
// Notifications for sessions on paired machines reach your devices through this one.
startWatchers((machine, notice) => void sendPush({ ...notice, machine: machine.id, title: notice.title && `${notice.title} · ${machine.name}` }));
registerRoutines(app, orchestrator);
registerHome(app, home, { runners: () => hub.registry.all(), limits: () => planLimits.list(), hearing: () => hearing.known });
registerKeep(app, keep);
registerWorkbench(app);
registerGit(app);
registerWorktrees(app, { runners: () => hub.registry.all() });
registerSentFiles(app);
registerChatAudio(app);
registerChat(app, hub);
registerBackdrops(app, hub.backdrops);
registerFeed(app, hub);
registerPreview(app);
registerPreviewShot(app);
registerFolders(app);
registerFolderTrust(app);
registerTerminal(app);
registerExtensions(app, { runners: () => hub.registry.all() });
registerDiagnostics(app, { runners: () => hub.registry.all(), running: () => hub.turns.running, carried: () => hub.carried, name: localName });
registerPush(app, {
  resolvePermission: (sessionId, requestId, allow) => hub.registry.get(sessionId)?.resolvePermission(requestId, allow) ?? false,
  needsYou: () => hub.registry.all().filter((r) => r.permissions.size > 0).length,
});

app.use("/api", (_req, res) => {
  res.status(404).json({ error: "Not found" });
});

// The page's own Content-Security-Policy. It can't limit scripts or connections: artifacts and
// mod panes draw in srcdoc frames, which take this page's policy, and they load scripts from
// CDNs and run inline code. What it does stop: plugins (object-src), a <base> tag that would
// point the page's relative addresses elsewhere, forms posting off the site, and framing.
const PAGE_CSP = "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

if (fs.existsSync(path.join(config.webDir, "index.html"))) {
  app.use(
    express.static(config.webDir, {
      index: false,
      // Built files have a content hash in their name, so a phone can keep them for good.
      setHeaders: (res, file) => {
        if (file.includes(`${path.sep}assets${path.sep}`)) res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        // Artifacts run in sandboxed frames with no origin of their own, and load Resonant's fonts.
        if (/\.(woff2?|ttf|otf)$/i.test(file)) res.setHeader("Access-Control-Allow-Origin", "*");
        if (/\.html$/i.test(file)) res.setHeader("Content-Security-Policy", PAGE_CSP);
      },
    }),
  );
  app.get(/.*/, (_req, res) => {
    res.setHeader("Content-Security-Policy", PAGE_CSP);
    res.sendFile(path.join(config.webDir, "index.html"));
  });
} else {
  app.get(/.*/, (_req, res) => {
    res.type("text/plain").send("The web page isn't built yet. Run: npm run build");
  });
}

app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(err);
  res.status(500).json({ error: err instanceof Error ? err.message : "Server error" });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });
// Sockets other machines opened with their peer key. Every other one came in with a cookie.
const peerSockets = new WeakSet<import("ws").WebSocket>();
// A new password signs every device out, so pages' open sockets close too (they reconnect,
// and only the device that changed it still has a cookie that works).
onSignOutEverywhere(() => {
  for (const ws of wss.clients) if (!peerSockets.has(ws)) ws.close(4401, "Signed out");
  // Shells too: whoever had the old password could have been typing in one.
  closeAllTerminals();
  for (const ws of terminalSockets()) ws.close(4401, "Signed out");
});

// A device that slept or lost its network can leave a socket that looks open and isn't. A ping
// every 30 s closes those that don't answer, here and through tailscale serve, and keeps quiet
// sockets from being dropped along the way. Pages answer pings by themselves.
const answered = new WeakMap<import("ws").WebSocket, boolean>();
setInterval(() => {
  for (const ws of wss.clients) {
    if (!answered.has(ws)) ws.on("pong", () => answered.set(ws, true));
    else if (!answered.get(ws)) {
      ws.terminate();
      continue;
    }
    answered.set(ws, false);
    try {
      ws.ping();
    } catch {
      // closing already
    }
  }
}, 30_000).unref();

// Sockets the iPhone app opened (with its key, or a cookie it traded the key for), by device:
// revoking the device cuts them straight away, whether they're here, relayed or a terminal.
const deviceSockets = new Map<string, Set<import("node:stream").Duplex>>();
onDevicesRevoked((ids) => {
  for (const id of ids) {
    for (const socket of deviceSockets.get(id) ?? []) socket.destroy();
    deviceSockets.delete(id);
  }
});

server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const terminal = url.pathname === "/ws/terminal";
  if ((url.pathname !== "/ws" && !terminal) || !config.password || !isAuthenticated(req) || !sameOrigin(req)) {
    socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }
  const device = deviceIdOf(req);
  if (device) {
    const open = deviceSockets.get(device) ?? new Set();
    deviceSockets.set(device, open.add(socket));
    socket.once("close", () => open.delete(socket));
  }
  // /ws?machine=<id> is piped through to another machine. Another machine's own
  // connection can't be piped further, so links never chain. The iPhone app's can, like a page's.
  const machine = url.searchParams.get("machine");
  if (machine && machine !== LOCAL) {
    if (peerOf(req)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const id = url.searchParams.get("id") ?? "";
    bridgeSocket(wss, req, socket, head, machine, terminal ? `/ws/terminal?id=${encodeURIComponent(id)}` : "/ws");
    return;
  }
  if (terminal) {
    attachTerminalSocket(req, socket, head);
    return;
  }
  const byPeer = Boolean(peerOf(req));
  wss.handleUpgrade(req, socket, head, (ws) => {
    if (byPeer) peerSockets.add(ws);
    hub.attach(ws);
  });
});

server.listen(config.port, config.host, () => {
  console.log(`Resonant is listening on http://${config.host}:${config.port}`);
  // An updated Claude Code that keeps Resonant up for a minute counts as working (see claude-code.ts).
  confirmSdkStart();
  // Warm the model list so the composer's picker is ready on the first page load.
  listModels(sessionEnv()).catch(() => {});
  if (!config.password) console.warn("APP_PASSWORD is not set, so every request will be refused. Add it to .env.");
  orchestrator.start();
  // A few seconds in, once the machine has settled. The page tests set 0, so it's done before
  // any test writes to the session it picks up.
  const carryOnDelay = Number(process.env.RESONANT_CARRY_ON_DELAY_MS ?? 5000);
  if (cutOff) setTimeout(() => void carryOnCutOff(cutOff), carryOnDelay).unref();
});

/**
 * Pick up the turns the last Resonant was running. A few seconds in, so a Claude Code the last
 * Resonant left behind has gone (or shows up as another app holding the session, which then stays
 * stopped rather than run twice). Turns that stay stopped tell your devices.
 */
async function carryOnCutOff(saved: NonNullable<typeof cutOff>): Promise<void> {
  try {
    const results = await hub.carryOn(saved, { enabled: carryOnAfterRestart(), startedAt });
    for (const r of results.filter((x) => !x.carried)) {
      const info = await sessionInfo(r.sessionId).catch(() => null);
      const title = info ? info.customTitle || info.summary || info.firstPrompt || "A session" : "A session";
      void sendPush({ kind: "failed", title: `${agentName()} stopped: Resonant restarted`, body: `${title.slice(0, 80)}. ${r.reason ?? ""}`.trim(), sessionId: r.sessionId });
    }
  } catch (err) {
    console.error("Couldn't pick up the turns from before the restart:", err);
  }
}
const previewServer = startPreviewServer();

function shutdown(signal: string) {
  console.log(`${signal}: closing sessions`);
  noteCleanStop(signal);
  orchestrator.stop();
  hub.shutdown();
  closeAllTerminals();
  void previewServer.then((p) => p?.close());
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
