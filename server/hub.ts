import fs from "node:fs";
import path from "node:path";
import type { WebSocket } from "ws";
import { forkSession } from "./sdk.js";
import { cleanSettings, isMode } from "./models.js";
import { cleanAttachments, cleanReplyTo } from "./prompt.js";
import { REWIND_REFUSED, lastTurn } from "./regenerate.js";
import { config } from "./config.js";
import { agentsForFolder, commandsForFolder } from "./mods.js";
import { needsTrust, untrustedMessage } from "./folder-trust.js";
import { readAct, readAddress, readClientEvent } from "./surface.js";
import { RunnerRegistry, sessionEnv, type Runner } from "./runner.js";
import { isSessionId, sessionInfo, setArchived } from "./sessions.js";
import { askSaved, cleanQuestion } from "./aside.js";
import { agentName, clodDefaults, isNoResume, NO_RESUME_MESSAGE, voiceListening } from "./clod-settings.js";
import { ChangedError, outsideProcesses, takeOver } from "./live-processes.js";
import { observeForPush } from "./push.js";
import { usual } from "./usual.js";
import { hearAttachments, type Hearing } from "./hearing.js";
import { queueNote } from "./library.js";
import { carryOnNote, spell, stoppedNote, TurnStore, type SavedTurns } from "./turns.js";
import { SessionModes } from "./session-modes.js";
import { GifSearch } from "./gif-search.js";
import { backdrops, type Backdrops } from "./backdrops.js";
import { readExtras } from "./answers.js";
import { MESSAGE_ID, absolutePaths, backupFiles, clearRewind, pendingRewind, restoreBackup, rewindPoint, saveRewind, shownPath, toState, type StoredRewind } from "./rewind.js";
import { DEVICE_KINDS, type Attachment, type ClientMessage, type DeviceKind, type ModNode, type OutsideProcess, type PermissionMode, type RewindPreview, type ServerMessage, type SessionSettings } from "./protocol.js";
import { setHudSources } from "./hud.js";
import { createWorktree, newTryGroup, slugify } from "./worktrees.js";
import { suggestName } from "./worktree-routes.js";
import { once, onceId } from "./once.js";
import type { RunLimits } from "./orchestrator.js";
import { forPage } from "./hidden-notes.js";
import { FeedHub, type LiveState } from "./feed-live.js";

/** What became of one turn a restart cut off. */
export interface CarriedTurn {
  sessionId: string;
  /** Picked up again. Otherwise reason says why not. */
  carried: boolean;
  reason?: string;
  /** Messages that were queued behind it and went back in the queue. */
  queued: number;
  at: number;
}

/** How long Resonant may be gone and still pick turns up by itself. */
const CARRY_ON_WITHIN_MS = 60 * 60_000;

/** Routes WebSocket traffic between pages and the sessions loaded in this server. */
export class Hub {
  private readonly sockets = new Set<WebSocket>();
  /** Other machines' Clods that want a notice for every notification this one would send. */
  private readonly watchers = new Set<WebSocket>();
  private readonly subscriptions = new Map<string, Set<WebSocket>>();
  /** Claude's GIF searches, done by an open page. */
  private readonly gifs = new GifSearch<WebSocket>((page, message) => this.send(page, message));
  /** Who started a new session, so they can be told its id or its failure. */
  private readonly starters = new Map<Runner, { socket: WebSocket; clientRef: string; tryGroup?: string }>();
  /** New sessions started by the server itself (routines), waiting for their id. */
  private readonly serverStarts = new Map<Runner, { resolve: (id: string) => void; reject: (err: Error) => void }>();
  /** Runners started by Regenerate, until their turn ends: a failure there gets its own words. */
  private readonly rewinding = new Set<Runner>();
  /** Regenerates Claude Code turned down, already reported. */
  private readonly refused = new WeakSet<Runner>();
  /** Called when a page says you're there. */
  onPresence: () => void = () => {};
  /** Called when a session carries on under a new id (after /clear), for what is aimed at it to follow. */
  onSessionMoved: (from: string, to: string) => void = () => {};
  /** Turns running now, kept on disk so a restart can pick them up (turns.ts). */
  readonly turns: TurnStore;
  /** Turns the last restart couldn't pick up, until the session runs again: pages that open them say so. */
  private readonly stopped = new Map<string, { at: number; reason: string }>();
  /** What happened to the turns the last restart cut off (Settings › Diagnostics). */
  carried: CarriedTurn[] = [];

  /** Each session's permission mode, so every page and every resume gets it back (session-modes.ts). */
  readonly modes: SessionModes;

  /** Each session's background picture (backdrops.ts): every page on a session shows it. */
  readonly backdrops: Backdrops;

  /** Sockets that asked for the ready-made message feed (an app) instead of raw SDK messages. */
  private readonly feedSockets = new WeakSet<WebSocket>();
  /** The live message feed of each session such a socket follows (feed-live.ts). */
  readonly feeds = new FeedHub();

  constructor(turns?: TurnStore, modes?: SessionModes) {
    this.turns = turns ?? new TurnStore();
    this.modes = modes ?? new SessionModes();
    this.backdrops = backdrops();
    setHudSources({ gifs: () => this.gifs.anyReady, passedOn: () => this.watchers.size > 0 });
    this.backdrops.onChange((sessionId, backdrop) => this.publish(sessionId, { type: "backdrop", sessionId, backdrop }));
  }

  /**
   * The mode a session goes on in when the page doesn't say: the one it had last. During a
   * routine's run that's the mode the session goes back to, not the run's own.
   */
  private ownMode(sessionId: string): PermissionMode | undefined {
    const runner = this.registry.get(sessionId);
    return runner ? (runner.modeAfter ?? runner.mode) : this.modes.get(sessionId);
  }

  /** Settings for opening a session again: these, with the session's own mode if they have none. */
  private withOwnMode(sessionId: string, settings: SessionSettings): SessionSettings {
    if (settings.mode) return settings;
    const mode = this.ownMode(sessionId);
    return mode ? { ...settings, mode } : settings;
  }

  readonly registry = new RunnerRegistry({
    emit: (sessionId, message) => {
      if (message.type === "status" || message.type === "queue") this.turns.note(sessionId, this.registry.get(sessionId));
      if (message.type === "status" && message.status !== "idle") this.stopped.delete(sessionId);
      if (message.type === "sdk") this.onSessionMessage(message.message);
      // A routine's run switches the mode for that run only: what's kept is the one it goes back to.
      if (message.type === "mode") this.modes.set(sessionId, this.registry.get(sessionId)?.modeAfter ?? message.mode);
      // What Command shows changed: an approval, a question, or an MCP server's state.
      if (["permission_request", "permission_resolved", "elicitation", "elicitation_resolved", "mcp_status"].includes(message.type)) this.notifyHomeChanged();
      // The hidden lines on the person's messages are for the agent, not the page (hidden-notes.ts).
      this.publish(sessionId, message.type === "sdk" ? { ...message, message: forPage(message.message) } : message);
      if (message.type === "sdk" && this.rewinding.size) this.noteRewound(sessionId, message.message);
      // Worked out once for this machine's devices and for paired machines watching it.
      observeForPush(
        sessionId,
        message,
        this.watchers.size
          ? (p) => {
              const notice = { kind: p.kind, title: p.title, body: p.body, sessionId: p.sessionId, requestId: p.requestId };
              for (const w of this.watchers) this.send(w, { type: "notice", notice });
            }
          : undefined,
      );
    },
    onSessionId: (runner, sessionId) => {
      // A new session's turn started before it had an id to be written down under.
      this.turns.note(sessionId, runner);
      // A new session (or a copy) starts out in the mode it was opened with.
      if (!this.modes.has(sessionId)) this.modes.set(sessionId, runner.modeAfter ?? runner.mode);
      this.serverStarts.get(runner)?.resolve(sessionId);
      this.serverStarts.delete(runner);
      const starter = this.starters.get(runner);
      if (starter) {
        this.starters.delete(runner);
        this.subscribe(starter.socket, sessionId);
        this.send(starter.socket, { type: "session_started", sessionId, clientRef: starter.clientRef, ...(starter.tryGroup ? { tryGroup: starter.tryGroup } : {}) });
      }
      this.broadcast({ type: "sessions_changed" });
    },
    onSessionSwitch: (runner, from, to) => {
      this.turns.forget(from);
      this.turns.note(to, runner);
      // The conversation goes on under a new id: its mode goes with it.
      this.modes.set(to, runner.modeAfter ?? runner.mode);
      this.backdrops.carry(from, to);
      // Pages on the old conversation follow it to the new one, as they do after a fork.
      for (const socket of this.subscriptions.get(from) ?? []) {
        this.subscribe(socket, to);
        this.send(socket, { type: "session_started", sessionId: to, forkedFrom: from });
      }
      this.subscriptions.delete(from);
      // Routines, timers and watchers aimed at it go on to the new id too.
      this.onSessionMoved(from, to);
      this.broadcast({ type: "sessions_changed" });
    },
    onGifSearch: (sessionId, q) => this.gifs.search(q, (sessionId && this.subscriptions.get(sessionId)) || []),
    onReaction: (sessionId, uuid, reactions) => this.publish(sessionId, { type: "reactions", sessionId, uuid, reactions }),
    onExit: (runner, error) => {
      this.serverStarts.get(runner)?.reject(error ?? new Error("Claude Code stopped before the session started."));
      this.serverStarts.delete(runner);
      const starter = this.starters.get(runner);
      this.starters.delete(runner);
      const rewinding = this.rewinding.has(runner);
      this.rewinding.delete(runner);
      if (error && !this.refused.has(runner)) {
        const message = rewinding
          ? REWIND_REFUSED.test(error.message)
            ? REFUSED()
            : `Couldn't regenerate: ${error.message}`
          : `Claude Code stopped: ${error.message}`;
        console.error(`[session ${runner.sessionId ?? "new"}]`, error);
        if (runner.sessionId) this.publish(runner.sessionId, { type: "error", sessionId: runner.sessionId, message });
        else if (starter) this.send(starter.socket, { type: "error", clientRef: starter.clientRef, message });
      }
      this.broadcast({ type: "sessions_changed" });
    },
  });

  /**
   * The worktrees a "start" asks for: one on a branch the page named or Claude suggests, or one
   * per try (up to three), named <name>-1, <name>-2... and sharing a try group for the compare view.
   */
  private async makeWorktrees(
    cwd: string,
    text: string,
    settings: SessionSettings,
    ask: { branch?: unknown; tries?: unknown },
  ): Promise<{ cwd: string; settings: SessionSettings; tryGroup?: string }[]> {
    const typed = typeof ask.branch === "string" ? ask.branch.trim().slice(0, 80) : "";
    const tries = Array.isArray(ask.tries) ? ask.tries.slice(0, 3) : [];
    const name = typed ? slugify(typed) : (await suggestName(text, cwd)).name;
    if (tries.length < 2) {
      const rec = await createWorktree(cwd, { name, prompt: text });
      return [{ cwd: rec.path, settings }];
    }
    const group = newTryGroup();
    const out: { cwd: string; settings: SessionSettings; tryGroup?: string }[] = [];
    for (const [i, t] of tries.entries()) {
      const own = { ...settings, ...cleanSettings(t) };
      const label = t && typeof (t as { label?: unknown }).label === "string" ? String((t as { label: string }).label).slice(0, 60) : `Try ${i + 1}`;
      const rec = await createWorktree(cwd, { name: `${name}-${i + 1}`, prompt: text, try: { group, index: i + 1, of: tries.length, label } });
      out.push({ cwd: rec.path, settings: own, tryGroup: group });
    }
    return out;
  }

  attach(socket: WebSocket): void {
    this.sockets.add(socket);
    this.send(socket, { type: "hello", outbox: 1 });
    socket.on("message", (raw) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return this.send(socket, { type: "error", message: "Bad message" });
      }
      this.handle(socket, msg).catch((err) => {
        const sessionId = "sessionId" in msg ? msg.sessionId : undefined;
        const clientRef = "clientRef" in msg ? msg.clientRef : undefined;
        this.send(socket, { type: "error", sessionId, clientRef, message: err instanceof Error ? err.message : String(err) });
      });
    });
    socket.on("close", () => {
      this.sockets.delete(socket);
      this.watchers.delete(socket);
      this.gifs.drop(socket);
      for (const subs of this.subscriptions.values()) subs.delete(socket);
    });
  }

  /** A regenerated turn ended: it's an ordinary session again, or Claude Code turned the resume down. */
  private noteRewound(sessionId: string, message: unknown): void {
    const m = message as { type?: string; subtype?: string; result?: string; errors?: string[] };
    if (m?.type !== "result") return;
    for (const r of this.rewinding) {
      if (r.sessionId !== sessionId) continue;
      if (m.subtype !== "success" && REWIND_REFUSED.test([m.result, ...(m.errors ?? [])].join(" "))) {
        this.publish(sessionId, { type: "error", sessionId, message: REFUSED() });
        this.refused.add(r);
      }
      this.rewinding.delete(r);
    }
  }

  /** Tell the pages watching a session about a change made outside a running session. */
  publishTo(sessionId: string, message: ServerMessage): void {
    this.publish(sessionId, message);
  }

  notifySessionsChanged(): void {
    this.broadcast({ type: "sessions_changed" });
  }

  notifyRoutinesChanged(): void {
    this.broadcast({ type: "routines_changed" });
  }

  /** Machines watching this one fetch your Home card again: it changed here. */
  notifyCardChanged(): void {
    for (const w of this.watchers) this.send(w, { type: "home_card" });
  }

  notifyHomeChanged(): void {
    this.broadcast({ type: "home_changed" });
  }

  /** Something in Keep changed (a keep tool, or another page). */
  notifyKeepChanged(): void {
    this.broadcast({ type: "keep_changed" });
  }

  /** Sees every message from every session first (plan limits on Command). */
  onSessionMessage: (message: unknown) => void = () => {};
  /** Listens to audio sent in chat (index.ts sets it). */
  hearing: Hearing | null = null;
  /** Messages with a cid going in right now (a voice message is heard first), and who waits for the answer. */
  private going = new Map<string, { sockets: Set<WebSocket>; hearing: boolean }>();

  /** Audio in a message becomes what Resonant heard in it, as text Claude reads. */
  private listen(files: Attachment[]): Promise<Attachment[]> {
    if (!files.some((f) => f.kind === "audio")) return Promise.resolve(files);
    if (!this.hearing) return Promise.resolve(files.filter((f) => f.kind !== "audio"));
    return hearAttachments(files, this.hearing, path.join(config.dataDir, "chat-audio"), voiceListening(), usual);
  }

  /** Start a new session in a folder from the server side. Resolves with its id. */
  async startFromServer(cwd: string, text: string, mode?: PermissionMode, limits?: RunLimits): Promise<string> {
    // A folder with its own setup that nobody trusted yet: a routine doesn't open it either.
    const untrusted = await needsTrust(checkDir(cwd));
    if (untrusted) throw new Error(untrustedMessage(untrusted));
    // A routine's own mode wins over Resonant's default one.
    const settings = { ...clodDefaults(), ...(mode ? { mode } : {}) };
    // A routine Claude set up never takes Full access from the defaults.
    if (!mode && limits?.noFullAccess && settings.mode === "bypassPermissions") settings.mode = "default";
    const runner = this.registry.create(checkDir(cwd), null, settings);
    const started = new Promise<string>((resolve, reject) => this.serverStarts.set(runner, { resolve, reject }));
    runner.send(text, undefined, { routine: true });
    return started;
  }

  /**
   * Send a prompt to a session from the server side, resuming it here if needed.
   * With a mode, that run uses it and the session goes back to its own mode afterwards.
   * Resolves with a reason to wait when it can't take a prompt now.
   */
  async sendFromServer(sessionId: string, text: string, mode?: PermissionMode, limits?: RunLimits): Promise<{ wait: string; never?: boolean } | null> {
    const busy = { wait: `${agentName()} is busy in that session.` };
    // A routine never opens a home session, and never takes one over. Waiting won't change that.
    if (isNoResume(sessionId)) return { wait: NO_RESUME_MESSAGE, never: true };
    // The person went back in it and hasn't sent yet: a run now would land on the old branch.
    if (await pendingRewind(sessionId)) return { wait: "You went back in that session and haven't sent yet." };
    let runner = this.registry.get(sessionId);
    if (runner && runner.status !== "idle") return busy;
    // The mode to go back to after this run: the session's own, open here or not.
    const back: PermissionMode = this.ownMode(sessionId) ?? "default";
    // A routine Claude set up never takes Full access from the session: that run asks instead.
    if (!mode && limits?.noFullAccess && back === "bypassPermissions") mode = "default";
    // Full access needs Claude Code started in it: reopen an idle session that wasn't.
    if (runner && mode === "bypassPermissions" && !runner.canBypass) {
      const { cwd, settings } = runner;
      runner.close();
      await runner.closed;
      // Opened again while it closed (a message from the page): that run goes first.
      if (this.registry.get(sessionId)) return busy;
      runner = this.registry.create(cwd, sessionId, { ...settings, mode });
    }
    if (!runner) {
      const info = await sessionInfo(sessionId);
      if (!info) throw new Error("That session no longer exists.");
      // Running in another app now: two of it would split the conversation.
      const outside = await outsideProcesses(sessionId);
      if (outside.length) return { wait: openElsewhere(outside) };
      const closedHere = this.registry.closedAt.get(sessionId) ?? 0;
      const recent = Date.now() - config.liveWindowMinutes * 60_000;
      // Written to lately by something else: maybe open in a terminal, and two writers would clash.
      if (info.lastModified > recent && info.lastModified > closedHere + 5_000) {
        return { wait: "The session may be open in a terminal." };
      }
      // Opened here while this looked (a message from the page): that run goes first, and
      // this one tries again in a minute. One Claude Code per session.
      if (this.registry.get(sessionId)) return busy;
      // In the routine's mode, else the session's own. Full access is never picked up from
      // memory by a run nobody watches: a routine that should have it says so itself.
      mode ??= back === "bypassPermissions" ? "default" : back;
      runner = this.registry.create(checkDir(info.cwd), sessionId, { mode });
      this.broadcast({ type: "sessions_changed" });
    }
    // Back to Full access needs Claude Code started in it: the session keeps it for the
    // person's next message (it's still remembered), and this run just ends.
    if (mode && mode !== back && !(back === "bypassPermissions" && !runner.canBypass)) runner.sendForRun(text, mode, back);
    else runner.send(text, undefined, { routine: true });
    return null;
  }

  /** Resonant is stopping: what runs now is written down first, for the next start to pick up. */
  shutdown(): void {
    this.turns.freeze();
    this.registry.closeAll();
    this.modes.flush();
    this.backdrops.flush();
  }

  /**
   * Turns a restart cut off: start each one's session again with a note telling Claude to
   * carry on, and put back what was queued behind it. Where that isn't safe (a home session,
   * another app has it, the folder's gone, Resonant was off too long, or it's switched off), the
   * turn stays stopped: pages that open the session say so, and Claude hears it with the next
   * message. Never opens a session that's open here already.
   */
  async carryOn(saved: SavedTurns, opts: { enabled: boolean; withinMs?: number; now?: number; startedAt?: number }): Promise<CarriedTurn[]> {
    const now = opts.now ?? Date.now();
    const gap = now - saved.aliveAt;
    const results: CarriedTurn[] = [];
    for (const turn of saved.turns) {
      const id = turn.sessionId;
      if (this.registry.get(id)) continue;
      const info = await sessionInfo(id).catch(() => null);
      if (!info) continue;
      let reason: string | null = null;
      let queued = 0;
      if (!opts.enabled) reason = "Picking turns up after a restart is off in Settings › Diagnostics.";
      else if (gap > (opts.withinMs ?? CARRY_ON_WITHIN_MS)) reason = `Resonant was off for ${spell(gap)}, too long to pick it up by itself.`;
      else if (isNoResume(id)) reason = "It's a home session, which Resonant doesn't open.";
      // Written to since this Resonant started: a Claude Code the last one left may still be going.
      else if (opts.startedAt && info.lastModified > opts.startedAt) reason = "Something else wrote to it after the restart, so it may still be running somewhere.";
      else {
        try {
          const cwd = checkDir(turn.cwd || info.cwd);
          // Another app has it now (or a Claude Code the last Resonant left behind): two would split it.
          const outside = await outsideProcesses(id, { fresh: true });
          if (outside.length) throw new Error(openElsewhere(outside));
          // Opened here meanwhile (a page sent a message): that's the turn now.
          if (this.registry.get(id)) continue;
          const runner = this.registry.create(cwd, id, turn.settings);
          await runner.carryOn(carryOnNote(agentName()), turn.modeAfter);
          for (const q of turn.queue) {
            if (!q.text.trim()) continue;
            await runner.send(q.text, turn.settings, { when: "queue" });
            queued++;
          }
        } catch (err) {
          reason = err instanceof Error ? err.message : String(err);
        }
      }
      if (reason) {
        this.stopped.set(id, { at: now, reason });
        const note = stoppedNote(reason);
        await queueNote(id, note.say, note.text, "restart").catch(() => {});
        console.log(`[restart] Turn in ${id} stopped: ${reason}`);
      } else {
        console.log(`[restart] Picked up the turn in ${id}${queued ? `, with ${queued} queued` : ""}.`);
      }
      results.push({ sessionId: id, carried: !reason, ...(reason ? { reason } : {}), queued, at: now });
    }
    this.carried = results;
    if (results.length) this.broadcast({ type: "sessions_changed" });
    return results;
  }

  /** A prompt for an existing session (a "send"). */
  private async sendMessage(socket: WebSocket, msg: Extract<ClientMessage, { type: "send" }>, onHearing?: () => void): Promise<void> {
    if (!isSessionId(msg.sessionId)) throw new Error("Unknown session");
    if (isNoResume(msg.sessionId)) throw new Error(NO_RESUME_MESSAGE);
    const files = cleanAttachments(msg.attachments);
    // Hearing a voice message can take minutes (Whisper): the page shows it's here and being heard.
    if (this.hearing && files.some((f) => f.kind === "audio")) onHearing?.();
    const attachments = await this.listen(files);
    const text = cleanText(msg.text, attachments.length > 0);
    // Model and effort the page leaves out mean Resonant's defaults (Settings › Defaults).
    const { model, effort } = clodDefaults();
    // A page that doesn't say which mode (an older page) gets the one the session had.
    const settings = this.withOwnMode(msg.sessionId, { model, effort, ...cleanSettings(msg.settings) });
    const device = cleanDevice(msg.device);
    // The mode the person sent in is the session's now (a copy gets its own as it starts).
    if (settings.mode && !msg.fork) this.modes.set(msg.sessionId, settings.mode);
    const waiting = await pendingRewind(msg.sessionId);
    if (waiting) return this.carryOnFrom(socket, waiting, text, settings, attachments, cleanReplyTo(msg.replyTo), device);
    let runner = this.registry.get(msg.sessionId);
    if (runner && msg.fork) throw new Error("This session is already open here, so there is nothing to fork from.");
    // Full access needs Claude Code started in it: reopen an idle session that wasn't.
    if (runner && settings.mode === "bypassPermissions" && !runner.canBypass && runner.status === "idle") {
      runner.close();
      await runner.closed;
      runner = undefined;
    }
    if (!runner) {
      const info = await sessionInfo(msg.sessionId);
      if (!info) throw new Error("Session not found");
      const cwd = checkDir(info.cwd);
      // Another app runs it now: resuming would make two of it. A fork is a copy, so it's fine.
      if (!msg.fork) {
        const outside = await outsideProcesses(msg.sessionId);
        if (outside.length) {
          this.send(socket, { type: "elsewhere", sessionId: msg.sessionId, processes: outside, text });
          return;
        }
      }
      if (msg.fork) {
        const forked = await forkSession(msg.sessionId, { dir: cwd });
        runner = this.registry.create(cwd, forked.sessionId, settings);
        this.backdrops.carry(msg.sessionId, forked.sessionId);
        this.subscribe(socket, forked.sessionId);
        this.send(socket, { type: "session_started", sessionId: forked.sessionId, forkedFrom: msg.sessionId });
      } else {
        // Opened here while this looked (a second message, another page, a routine):
        // use that one, since two Claude Codes on one session would split it.
        runner = this.registry.get(msg.sessionId) ?? this.registry.create(cwd, msg.sessionId, settings);
      }
      this.broadcast({ type: "sessions_changed" });
    }
    await runner.send(text, settings, { attachments, when: msg.when, id: msg.id, replyTo: cleanReplyTo(msg.replyTo), person: true, device });
    return;
  }

  private async handle(socket: WebSocket, msg: ClientMessage): Promise<void> {
    switch (msg.type) {
      case "subscribe": {
        if (!isSessionId(msg.sessionId)) throw new Error("Unknown session");
        const feed = msg.feed === 1;
        if (feed) this.feedSockets.add(socket);
        this.subscribe(socket, msg.sessionId);
        const runner = this.registry.get(msg.sessionId);
        if (runner) {
          this.send(socket, {
            type: "snapshot",
            sessionId: msg.sessionId,
            status: runner.status,
            // A feed socket gets this turn as rows, just after.
            messages: feed ? [] : runner.turnMessages.map(forPage),
            permissions: [...runner.permissions.values()].map((p) => p.request),
            modStatus: [...runner.modStatus].map(([plugin, text]) => ({ plugin, text })),
            modPanes: runner.surface.state,
            modTheme: runner.surface.theme,
            modPlaced: runner.surface.placed,
            mode: runner.mode,
            queue: runner.queue,
            mcp: runner.mcp,
            elicitations: runner.openElicitations,
            context: runner.context,
            background: runner.background.list,
            agents: runner.agents.list(),
          });
        }
        if (feed) this.send(socket, { type: "feed", sessionId: msg.sessionId, ...this.feeds.open(msg.sessionId, this.liveState(msg.sessionId)) });
        if (!runner && !isNoResume(msg.sessionId)) {
          // Not open here: the mode it goes on in, and whether another app has it, before anyone types.
          const mode = this.modes.get(msg.sessionId);
          if (mode) this.send(socket, { type: "mode", sessionId: msg.sessionId, mode });
          void this.checkElsewhere(socket, msg.sessionId);
        }
        const backdrop = this.backdrops.get(msg.sessionId);
        if (backdrop) this.send(socket, { type: "backdrop", sessionId: msg.sessionId, backdrop });
        const stopped = !runner && this.stopped.get(msg.sessionId);
        if (stopped) this.send(socket, { type: "restart_note", sessionId: msg.sessionId, at: stopped.at, reason: stopped.reason });
        const waiting = await pendingRewind(msg.sessionId);
        if (waiting) this.send(socket, { type: "rewind_state", sessionId: msg.sessionId, rewind: toState(waiting) });
        return;
      }
      case "check_elsewhere": {
        if (!isSessionId(msg.sessionId)) throw new Error("Unknown session");
        if (this.registry.get(msg.sessionId) || isNoResume(msg.sessionId)) {
          return this.send(socket, { type: "elsewhere", sessionId: msg.sessionId, processes: [] });
        }
        await this.checkElsewhere(socket, msg.sessionId, true);
        return;
      }
      case "take_over": {
        if (!isSessionId(msg.sessionId)) throw new Error("Unknown session");
        // Home sessions stay with their app: there's no taking them over from here.
        if (isNoResume(msg.sessionId)) throw new Error(NO_RESUME_MESSAGE);
        const pids = Array.isArray(msg.pids) ? msg.pids.filter((p): p is number => Number.isInteger(p) && p > 0) : [];
        if (!pids.length) throw new Error("Nothing to take over from.");
        if (this.registry.get(msg.sessionId)) throw new Error("This session is already open here.");
        const info = await sessionInfo(msg.sessionId);
        if (!info) throw new Error("Session not found");
        const cwd = checkDir(info.cwd);
        let closed: OutsideProcess[];
        try {
          closed = await takeOver(msg.sessionId, pids);
        } catch (err) {
          if (err instanceof ChangedError) {
            this.send(socket, { type: "elsewhere", sessionId: msg.sessionId, processes: err.processes, error: err.message });
            return;
          }
          throw err;
        }
        if (this.registry.get(msg.sessionId)) throw new Error("This session is already open here.");
        const { model, effort } = clodDefaults();
        this.registry.create(cwd, msg.sessionId, this.withOwnMode(msg.sessionId, { model, effort, ...cleanSettings(msg.settings) }));
        this.publish(msg.sessionId, { type: "elsewhere", sessionId: msg.sessionId, processes: [] });
        this.broadcast({ type: "sessions_changed" });
        const what = closed.map((p) => `${p.name || "the process"} (PID ${p.pid})`).join(", ");
        this.send(socket, {
          type: "tools_note",
          sessionId: msg.sessionId,
          text: closed.length ? `Closed ${what} in the other app. The session is open here now.` : "Nothing else had it open. The session is open here now.",
          ok: true,
        });
        return;
      }
      case "unsubscribe":
        this.subscriptions.get(msg.sessionId)?.delete(socket);
        return;
      case "send": {
        // A message the page may send again (its outbox): each cid is taken once, and answered.
        const cid = onceId(msg.cid);
        if (!cid) return this.sendMessage(socket, msg);
        // Still going in here (a voice message being heard): this copy waits for the same answer,
        // and hears that it's being heard, so the page stops waiting on the socket.
        const going = this.going.get(cid);
        if (going) {
          going.sockets.add(socket);
          if (going.hearing) this.send(socket, { type: "hearing", cid, sessionId: msg.sessionId });
          return;
        }
        const seen = once.seen(cid);
        if (seen) {
          // Taken by another Resonant process just now, or before a restart: its answer comes then,
          // and the page asks again. A minute on, it was taken before a restart.
          if (seen.status === undefined && Date.now() - seen.at < 60_000) return;
          return this.send(socket, { type: "sent", cid, sessionId: msg.sessionId, again: true });
        }
        once.take(cid);
        const run = { sockets: new Set([socket]), hearing: false };
        this.going.set(cid, run);
        const answer = (m: ServerMessage) => {
          for (const s of run.sockets) this.send(s, m);
        };
        try {
          await this.sendMessage(socket, msg, () => {
            run.hearing = true;
            answer({ type: "hearing", cid, sessionId: msg.sessionId });
          });
        } catch (err) {
          // Nothing was sent, so trying again may work: the page shows why under the message,
          // with Try again (instead of the usual error line).
          once.forget(cid);
          const error = err instanceof Error ? err.message : String(err);
          answer({ type: "sent", cid, sessionId: msg.sessionId, error });
          return;
        } finally {
          this.going.delete(cid);
        }
        once.answered(cid, 200, { ok: true });
        answer({ type: "sent", cid, sessionId: msg.sessionId });
        return;
      }
      case "regenerate": {
        if (!isSessionId(msg.sessionId)) throw new Error("Unknown session");
        if (isNoResume(msg.sessionId)) throw new Error(NO_RESUME_MESSAGE);
        const old = this.registry.get(msg.sessionId);
        if (old && old.status !== "idle") throw new Error(`${agentName()} is working. Regenerate once this turn ends.`);
        if (await pendingRewind(msg.sessionId)) throw new Error("You went back in this conversation. Send a message, or Undo, first.");
        const info = await sessionInfo(msg.sessionId);
        if (!info) throw new Error("Session not found");
        const cwd = checkDir(info.cwd);
        if (!old) {
          // The process check first: an app can hold a session for hours without writing to it.
          const outside = await outsideProcesses(msg.sessionId);
          if (outside.length) {
            this.send(socket, { type: "elsewhere", sessionId: msg.sessionId, processes: outside });
            return;
          }
          const closedHere = this.registry.closedAt.get(msg.sessionId) ?? 0;
          const recent = Date.now() - config.liveWindowMinutes * 60_000;
          if (info.lastModified > recent && info.lastModified > closedHere + 5_000) {
            throw new Error("This session changed in the last few minutes, so it may be open in a terminal. Regenerate there, or send a message here first.");
          }
        }
        const turn = await lastTurn(msg.sessionId, cwd);
        if (!turn) throw new Error("There's no reply to regenerate here.");
        const { model, effort } = clodDefaults();
        const settings = this.withOwnMode(msg.sessionId, { model, effort, ...(old?.settings ?? {}), ...cleanSettings(msg.settings) });
        if (old) {
          old.close();
          await old.closed;
          this.registry.closedAt.set(msg.sessionId, Date.now());
        }
        if (!turn.parent) {
          // The first reply: there's nothing before it to go back to, so start the same
          // prompt in a new session and settle the old one.
          const runner = this.registry.create(cwd, null, settings);
          const from = msg.sessionId;
          const started = new Promise<string>((resolve, reject) => this.serverStarts.set(runner, { resolve, reject }));
          await runner.begin(turn.content, settings);
          const id = await started;
          this.backdrops.carry(from, id);
          for (const s of this.subscriptions.get(from) ?? []) {
            this.subscribe(s, id);
            this.send(s, { type: "session_started", sessionId: id, forkedFrom: from });
          }
          await setArchived(from, true).catch(() => {});
          this.broadcast({ type: "sessions_changed" });
          return;
        }
        // Opened here meanwhile (a message sent while this looked): that turn goes first.
        if (this.registry.get(msg.sessionId)) throw new Error(`${agentName()} is working. Regenerate once this turn ends.`);
        const runner = this.registry.create(cwd, msg.sessionId, settings, { at: turn.parent, drops: turn.prompt });
        this.rewinding.add(runner);
        this.publish(msg.sessionId, { type: "rewound", sessionId: msg.sessionId });
        this.broadcast({ type: "sessions_changed" });
        await runner.begin(turn.content, settings);
        return;
      }
      case "rewind_preview": {
        if (!isSessionId(msg.sessionId) || !MESSAGE_ID.test(String(msg.uuid))) throw new Error("Unknown message");
        if (isNoResume(msg.sessionId)) throw new Error(NO_RESUME_MESSAGE);
        const preview = await this.rewindPreview(msg.sessionId, msg.uuid);
        this.send(socket, { type: "rewind_preview", sessionId: msg.sessionId, uuid: msg.uuid, preview });
        return;
      }
      case "rewind": {
        if (!isSessionId(msg.sessionId) || !MESSAGE_ID.test(String(msg.uuid))) throw new Error("Unknown message");
        if (isNoResume(msg.sessionId)) throw new Error(NO_RESUME_MESSAGE);
        await this.rewind(socket, msg.sessionId, msg.uuid, Boolean(msg.files), Boolean(msg.keep));
        return;
      }
      case "rewind_undo": {
        if (!isSessionId(msg.sessionId)) throw new Error("Unknown session");
        const r = await clearRewind(msg.sessionId, true);
        if (!r) return this.publish(msg.sessionId, { type: "rewind_state", sessionId: msg.sessionId, rewind: null });
        let restored = 0;
        let failed = "";
        if (r.backup) {
          try {
            restored = await restoreBackup(r.backup);
          } catch (err) {
            failed = err instanceof Error ? err.message : String(err);
          }
          await fs.promises.rm(r.backup, { force: true }).catch(() => {});
        }
        // The copy made of the conversation isn't needed now that it's back as it was.
        if (r.keptAs && r.keptAs.id !== msg.sessionId) await setArchived(r.keptAs.id, true).catch(() => {});
        this.publish(msg.sessionId, { type: "rewind_state", sessionId: msg.sessionId, rewind: null });
        this.broadcast({ type: "sessions_changed" });
        const text = failed
          ? `The conversation is back, but the files couldn't all go back: ${failed}`
          : restored
            ? `Undone. The conversation is back, and ${restored} ${restored === 1 ? "file is" : "files are"} as ${restored === 1 ? "it was" : "they were"}.`
            : "Undone. The conversation is back.";
        this.send(socket, { type: "tools_note", sessionId: msg.sessionId, text, ok: !failed });
        return;
      }
      case "fork_at": {
        if (!isSessionId(msg.sessionId) || !MESSAGE_ID.test(String(msg.uuid))) throw new Error("Unknown message");
        // A home session stays whole and in its own app: no copies of it from here either.
        if (isNoResume(msg.sessionId)) throw new Error(NO_RESUME_MESSAGE);
        const info = await sessionInfo(msg.sessionId);
        if (!info) throw new Error("Session not found");
        const cwd = checkDir(info.cwd);
        // A copy, so another app holding the session doesn't matter.
        const forked = await forkSession(msg.sessionId, { dir: cwd, upToMessageId: msg.uuid });
        this.backdrops.carry(msg.sessionId, forked.sessionId);
        this.subscribe(socket, forked.sessionId);
        this.send(socket, { type: "session_started", sessionId: forked.sessionId, forkedFrom: msg.sessionId });
        this.broadcast({ type: "sessions_changed" });
        return;
      }
      case "start": {
        const cwd = checkDir(msg.cwd);
        // The page asks first (folder-trust.ts); this is the backstop.
        const untrusted = await needsTrust(cwd);
        if (untrusted) throw new Error(untrustedMessage(untrusted));
        const attachments = await this.listen(cleanAttachments(msg.attachments));
        const text = cleanText(msg.text, attachments.length > 0);
        // A new session takes Resonant's defaults for whatever the page leaves out, the mode too.
        const settings = { ...clodDefaults(), ...cleanSettings(msg.settings) };
        const device = cleanDevice(msg.device);
        if (msg.worktree && typeof msg.worktree === "object") {
          // In new worktrees: one, or one per try, each on its own branch (worktrees.ts).
          const starts = await this.makeWorktrees(cwd, text, settings, msg.worktree);
          for (const s of starts) {
            const runner = this.registry.create(s.cwd, null, s.settings);
            this.starters.set(runner, { socket, clientRef: String(msg.clientRef), tryGroup: s.tryGroup });
            await runner.send(text, s.settings, { attachments, person: true, device });
          }
          return;
        }
        const runner = this.registry.create(cwd, null, settings);
        this.starters.set(runner, { socket, clientRef: String(msg.clientRef) });
        await runner.send(text, settings, { attachments, person: true, device });
        return;
      }
      case "mode": {
        if (!isSessionId(msg.sessionId)) throw new Error("Unknown session");
        if (!isMode(msg.mode)) throw new Error("Unknown permission mode");
        const runner = this.registry.get(msg.sessionId);
        if (runner && !(msg.mode === "bypassPermissions" && !runner.canBypass)) {
          await runner.setMode(msg.mode);
          return;
        }
        // Claude Code takes Full access only at start: it reopens with the next message.
        if (runner && runner.status !== "idle") throw new Error("Full access starts after this turn ends.");
        // Not open here (or waiting to reopen in Full access): kept for its next message, and
        // every page on it shows the pick.
        this.modes.set(msg.sessionId, msg.mode);
        this.publish(msg.sessionId, { type: "mode", sessionId: msg.sessionId, mode: msg.mode });
        return;
      }
      case "unqueue": {
        this.registry.get(msg.sessionId)?.unqueue(String(msg.id));
        return;
      }
      case "interrupt": {
        await this.registry.get(msg.sessionId)?.interrupt();
        return;
      }
      case "task_output": {
        const runner = this.registry.get(msg.sessionId);
        const taskId = String(msg.taskId);
        const answer = { type: "task_output" as const, sessionId: msg.sessionId, taskId };
        if (!runner) return this.send(socket, { ...answer, output: "", truncated: false, totalBytes: 0, error: "The session isn't running here any more." });
        try {
          this.send(socket, { ...answer, ...(await runner.taskOutput(taskId)) });
        } catch (err) {
          this.send(socket, { ...answer, output: "", truncated: false, totalBytes: 0, error: err instanceof Error ? err.message : String(err) });
        }
        return;
      }
      case "aside": {
        const answer = { type: "aside" as const, sessionId: msg.sessionId, id: String(msg.id) };
        try {
          if (!isSessionId(msg.sessionId)) throw new Error("Unknown session");
          const question = cleanQuestion(msg.question);
          const runner = this.registry.get(msg.sessionId);
          let text: string;
          if (runner?.sessionId) text = await runner.aside(question);
          else {
            const info = await sessionInfo(msg.sessionId);
            if (!info) throw new Error("That session can't be found.");
            text = await askSaved(msg.sessionId, checkDir(info.cwd), question);
          }
          this.send(socket, { ...answer, answer: text });
        } catch (err) {
          this.send(socket, { ...answer, error: err instanceof Error ? err.message : String(err) });
        }
        return;
      }
      case "stop_task": {
        await this.registry.get(msg.sessionId)?.stopTask(String(msg.taskId));
        return;
      }
      case "to_background": {
        const runner = this.registry.get(msg.sessionId);
        if (runner && !(await runner.toBackground(String(msg.toolUseId)))) throw new Error("That command has already finished.");
        return;
      }
      case "stop_agent": {
        const runner = this.registry.get(msg.sessionId);
        if (!runner || typeof msg.taskId !== "string") throw new Error("That agent isn't running here.");
        await runner.stopAgent(msg.taskId);
        return;
      }
      case "permission": {
        const runner = this.registry.get(msg.sessionId);
        if (!runner?.permissions.has(msg.requestId)) throw new Error("That request is no longer waiting.");
        if (!runner.resolvePermission(msg.requestId, Boolean(msg.allow), isMode(msg.mode) ? msg.mode : undefined, readExtras(msg))) {
          throw new Error("Pick an answer first.");
        }
        return;
      }
      case "gif_ready":
        this.gifs.setReady(socket, msg.ready === true);
        return;
      case "gif_results":
        this.gifs.answer(socket, msg.id, msg.gifs, msg.error);
        return;
      case "presence":
        this.onPresence();
        return;
      case "watch":
        this.watchers.add(socket);
        return;
      case "commands": {
        if (!isSessionId(msg.sessionId)) throw new Error("Unknown session");
        const runner = this.registry.get(msg.sessionId);
        if (runner?.commands) {
          return this.send(socket, { type: "commands", sessionId: msg.sessionId, commands: runner.commands, live: true, ...(runner.agentTypes ? { agents: runner.agentTypes } : {}) });
        }
        // A running session answers by itself once Claude Code has listed its commands.
        if (runner) return;
        const info = await sessionInfo(msg.sessionId);
        if (!info) throw new Error("Session not found");
        // A failed listing leaves the menu empty rather than showing an error banner.
        const dir = checkDir(info.cwd);
        const commands = await commandsForFolder(dir, sessionEnv()).catch((err) => {
          console.error(`[commands ${msg.sessionId}]`, err);
          return [];
        });
        this.send(socket, { type: "commands", sessionId: msg.sessionId, commands, live: false, agents: agentsForFolder(dir) });
        return;
      }
      case "mod_render": {
        const runner = this.registry.get(msg.sessionId);
        const { component } = msg;
        const instanceId = String(msg.instanceId ?? "");
        const seq = Number(msg.seq) || 0;
        const reply = (fields: { tree: ModNode | null; hooked: boolean; error?: string }) =>
          this.send(socket, { type: "mod_tree", sessionId: msg.sessionId, component, instanceId, seq, ...fields });
        if (!runner) return reply({ tree: null, hooked: false, error: "The session isn't running here." });
        const props = msg.props && typeof msg.props === "object" && !Array.isArray(msg.props) ? msg.props : {};
        try {
          reply(await runner.surface.draw(component, instanceId, props, msg.columns, msg.rows));
        } catch (err) {
          reply({ tree: null, hooked: true, error: err instanceof Error ? err.message : String(err) });
        }
        return;
      }
      case "client_module": {
        const runner = this.registry.get(msg.sessionId);
        const plugin = String(msg.plugin ?? "");
        try {
          if (!runner) throw new Error("The session isn't running here.");
          this.send(socket, { type: "client_module", sessionId: msg.sessionId, plugin, module: await runner.surface.clientModule(plugin) });
        } catch (err) {
          this.send(socket, { type: "client_module", sessionId: msg.sessionId, plugin, module: null, error: err instanceof Error ? err.message : String(err) });
        }
        return;
      }
      case "client_press": {
        const runner = this.registry.get(msg.sessionId);
        const ref = Number(msg.ref) || 0;
        const element = typeof msg.element === "string" ? msg.element.slice(0, 10_000) : "";
        const reached = runner ? await runner.surface.clientPress(readAddress(msg.address), element, readClientEvent(msg.event)).catch(() => null) : null;
        this.send(socket, { type: "client_reached", sessionId: msg.sessionId, ref, reached });
        return;
      }
      case "client_post": {
        const text = JSON.stringify(msg.data ?? null);
        if (text.length > 100_000) throw new Error("A widget posted more than Resonant passes on.");
        await this.registry.get(msg.sessionId)?.surface.clientPost(readAddress(msg.address), JSON.parse(text));
        return;
      }
      case "client_fault": {
        const phase = msg.phase === "load" || msg.phase === "render" ? msg.phase : "run";
        await this.registry
          .get(msg.sessionId)
          ?.surface.clientFault(readAddress(msg.address), phase, String(msg.reason ?? ""))
          .catch(() => {});
        return;
      }
      case "pane_show": {
        // Only tells Claude Code which tab is in front; nothing to report if it fails.
        await this.registry.get(msg.sessionId)?.surface.show(String(msg.paneId ?? "")).catch(() => {});
        return;
      }
      case "pane_focus": {
        const id = typeof msg.paneId === "string" ? msg.paneId : null;
        await this.registry.get(msg.sessionId)?.surface.focus(id).catch(() => {});
        return;
      }
      case "pane_close": {
        const runner = this.registry.get(msg.sessionId);
        if (!runner) throw new Error("The session isn't running here.");
        await runner.surface.close(String(msg.paneId ?? ""));
        return;
      }
      case "pane_act": {
        const runner = this.registry.get(msg.sessionId);
        if (!runner) throw new Error("The session isn't running here.");
        const handled = await runner.surface.act(readAct(msg as unknown as Record<string, unknown>));
        // A handle from an older drawing: redraw so the page has fresh ones.
        if (!handled) this.send(socket, { type: "mod_redraw", sessionId: msg.sessionId });
        return;
      }
      case "mcp_status": {
        const runner = this.registry.get(msg.sessionId);
        this.send(socket, { type: "mcp_status", sessionId: msg.sessionId, servers: runner ? await runner.refreshMcp(0) : [] });
        return;
      }
      case "mcp": {
        const runner = this.registry.get(msg.sessionId);
        if (!runner) throw new Error("The session isn't running here. Its servers connect when it starts.");
        const name = String(msg.name ?? "");
        if (!runner.mcp.some((s) => s.name === name)) throw new Error(`This session has no MCP server called ${name}.`);
        const note = (text: string, ok: boolean) => this.send(socket, { type: "tools_note", sessionId: msg.sessionId, text, ok });
        try {
          if (msg.action === "reconnect") await runner.reconnectMcp(name);
          else await runner.toggleMcp(name, msg.action === "enable");
          const now = runner.mcp.find((s) => s.name === name);
          if (msg.action === "reconnect") note(now?.status === "connected" ? `${name} reconnected, with ${now.tools.length} ${now.tools.length === 1 ? "tool" : "tools"}.` : `${name}: ${now?.error ?? now?.status ?? "not connected"}`, now?.status === "connected");
          else note(msg.action === "enable" ? `${name} is on in this folder.` : `${name} is off in this folder.`, true);
        } catch (err) {
          note(`${name}: ${err instanceof Error ? err.message : String(err)}`, false);
        }
        return;
      }
      case "reload_tools": {
        const runner = this.registry.get(msg.sessionId);
        if (!runner) throw new Error("The session isn't running here. It reads everything afresh when it starts.");
        const when = await runner.reloadTools();
        this.send(socket, {
          type: "tools_note",
          sessionId: msg.sessionId,
          text: when === "later" ? "Reloads when this turn ends." : "Reloaded plugins, skills and MCP servers.",
          ok: true,
        });
        return;
      }
      case "restart": {
        if (isNoResume(msg.sessionId)) throw new Error(NO_RESUME_MESSAGE);
        await this.registry.restart(msg.sessionId);
        this.broadcast({ type: "sessions_changed" });
        this.send(socket, { type: "tools_note", sessionId: msg.sessionId, text: "Claude Code restarted. The conversation carries on.", ok: true });
        return;
      }
      case "elicitation": {
        const runner = this.registry.get(msg.sessionId);
        const action = msg.action === "accept" || msg.action === "decline" ? msg.action : "cancel";
        const content = msg.content && typeof msg.content === "object" ? (msg.content as Record<string, unknown>) : undefined;
        if (!runner?.answerElicitation(String(msg.id), action, content)) throw new Error("That question is no longer waiting.");
        return;
      }
      default:
        throw new Error("Unknown message type");
    }
  }

  // ---- Edit from here (rewind.ts) ----

  /**
   * The session open here, idle, to ask Claude Code about its files. Opens it when it isn't,
   * with the same checks as sending: never alongside another app. Returns why not otherwise.
   */
  private async openForFiles(sessionId: string, cwd: string): Promise<Runner | string> {
    const open = this.registry.get(sessionId);
    if (open) return open.status === "idle" ? open : `${agentName()} is working. Go back once this turn ends.`;
    const outside = await outsideProcesses(sessionId);
    if (outside.length) return `${openElsewhere(outside)} Files can only go back from the app that has it open.`;
    const info = await sessionInfo(sessionId);
    const closedHere = this.registry.closedAt.get(sessionId) ?? 0;
    const recent = Date.now() - config.liveWindowMinutes * 60_000;
    if (info && info.lastModified > recent && info.lastModified > closedHere + 5_000) {
      return "This session changed in the last few minutes, so it may be open in a terminal. Files can go back once it's closed there, or after you send a message here.";
    }
    // Opened here while this looked: use that one.
    const runner = this.registry.get(sessionId) ?? this.registry.create(cwd, sessionId, { ...clodDefaults(), ...this.withOwnMode(sessionId, {}) });
    this.broadcast({ type: "sessions_changed" });
    return runner;
  }

  private async rewindPreview(sessionId: string, uuid: string): Promise<RewindPreview> {
    const info = await sessionInfo(sessionId);
    if (!info) throw new Error("Session not found");
    const cwd = checkDir(info.cwd);
    const point = await rewindPoint(sessionId, uuid, cwd);
    const preview: RewindPreview = { conversation: point.compactedAfter ? COMPACTED : true, files: [], insertions: 0, deletions: 0 };
    const runner = await this.openForFiles(sessionId, cwd);
    if (typeof runner === "string") return { ...preview, filesNote: runner };
    try {
      const dry = await runner.rewindFiles(uuid, true);
      if (!dry.canRewind) return { ...preview, filesNote: filesError(dry.error) };
      return { ...preview, files: absolutePaths(dry.filesChanged, cwd).map((f) => shownPath(f, cwd)), insertions: dry.insertions ?? 0, deletions: dry.deletions ?? 0 };
    } catch (err) {
      return { ...preview, filesNote: filesError(err instanceof Error ? err.message : String(err)) };
    }
  }

  private async rewind(socket: WebSocket, sessionId: string, uuid: string, files: boolean, keep: boolean): Promise<void> {
    const open = this.registry.get(sessionId);
    if (open && open.status !== "idle") throw new Error(`${agentName()} is working. Go back once this turn ends.`);
    const info = await sessionInfo(sessionId);
    if (!info) throw new Error("Session not found");
    const cwd = checkDir(info.cwd);
    const point = await rewindPoint(sessionId, uuid, cwd);
    if (point.compactedAfter) throw new Error(COMPACTED);
    const title = info.customTitle || info.summary || info.firstPrompt || "Untitled session";
    let restored: string[] = [];
    let backup: string | null = null;
    if (files) {
      const runner = await this.openForFiles(sessionId, cwd);
      if (typeof runner === "string") throw new Error(runner);
      const dry = await runner.rewindFiles(uuid, true);
      if (!dry.canRewind) throw new Error(filesError(dry.error));
      const changing = absolutePaths(dry.filesChanged, cwd);
      // A copy of the files as they are now, so Undo can put them back.
      if (changing.length) backup = await backupFiles(sessionId, changing, cwd);
      const done = await runner.rewindFiles(uuid, false).catch((err: unknown) => ({ canRewind: false, error: err instanceof Error ? err.message : String(err) }));
      if (!done.canRewind) {
        if (backup) await fs.promises.rm(backup, { force: true }).catch(() => {});
        throw new Error(filesError(done.error));
      }
      restored = changing.map((f) => shownPath(f, cwd));
    }
    let keptAs: StoredRewind["keptAs"];
    if (keep) {
      // Going back to the first message starts a new conversation, so this one stays as it is.
      keptAs = point.parent === null ? { id: sessionId, title } : { id: (await forkSession(sessionId, { dir: cwd, title: `${title} (before going back)` })).sessionId, title: `${title} (before going back)` };
    }
    const r: StoredRewind = { sessionId, uuid, text: point.text, at: Date.now(), files: restored, undoFiles: Boolean(backup), parent: point.parent, ...(backup ? { backup } : {}), ...(keptAs ? { keptAs } : {}) };
    await saveRewind(r);
    // Every page on it sees the band; the one that asked also gets the message's files back.
    this.subscribe(socket, sessionId);
    for (const s of this.subscriptions.get(sessionId) ?? []) {
      this.send(s, { type: "rewind_state", sessionId, rewind: toState(r), ...(s === socket && point.attachments.length ? { attachments: point.attachments } : {}) });
    }
    this.broadcast({ type: "sessions_changed" });
  }

  /** The first message after going back: Claude Code resumes at the point before that message. */
  private async carryOnFrom(socket: WebSocket, r: StoredRewind, text: string, settings: SessionSettings, attachments: Attachment[], replyTo: ReturnType<typeof cleanReplyTo>, device?: DeviceKind): Promise<void> {
    const id = r.sessionId;
    const old = this.registry.get(id);
    if (old && old.status !== "idle") throw new Error(`${agentName()} is working. Send once this turn ends.`);
    const info = await sessionInfo(id);
    if (!info) throw new Error("Session not found");
    const cwd = checkDir(info.cwd);
    if (!old) {
      const outside = await outsideProcesses(id);
      if (outside.length) {
        this.send(socket, { type: "elsewhere", sessionId: id, processes: outside, text });
        return;
      }
    } else {
      old.close();
      await old.closed;
      this.registry.closedAt.set(id, Date.now());
    }
    if (this.registry.get(id)) throw new Error(`${agentName()} is working. Send once this turn ends.`);
    await clearRewind(id);
    this.publish(id, { type: "rewind_state", sessionId: id, rewind: null, carriedOn: true });
    if (r.parent === null) {
      // Back before the first message: the new one starts a new conversation in the same folder.
      const runner = this.registry.create(cwd, null, settings);
      const started = new Promise<string>((resolve, reject) => this.serverStarts.set(runner, { resolve, reject }));
      await runner.send(text, settings, { attachments, replyTo, person: true, device });
      const next = await started;
      this.backdrops.carry(id, next);
      for (const s of this.subscriptions.get(id) ?? []) {
        this.subscribe(s, next);
        this.send(s, { type: "session_started", sessionId: next, forkedFrom: id });
      }
      // Kept: the old conversation stays in the sidebar as it was. Otherwise it's put away.
      if (!r.keptAs) await setArchived(id, true).catch(() => {});
      this.broadcast({ type: "sessions_changed" });
      return;
    }
    const runner = this.registry.create(cwd, id, settings, { at: r.parent });
    this.broadcast({ type: "sessions_changed" });
    await runner.send(text, settings, { attachments, replyTo, person: true, device });
  }

  /** Tell a page which other apps run a session now. */
  private async checkElsewhere(socket: WebSocket, sessionId: string, fresh = false): Promise<void> {
    const processes = await outsideProcesses(sessionId, { fresh });
    // Opened here meanwhile (a message sent while the lookup ran): it's ours now.
    if (this.registry.get(sessionId)) return;
    this.send(socket, { type: "elsewhere", sessionId, processes });
  }

  private subscribe(socket: WebSocket, sessionId: string): void {
    let subs = this.subscriptions.get(sessionId);
    if (!subs) this.subscriptions.set(sessionId, (subs = new Set()));
    subs.add(socket);
  }

  private publish(sessionId: string, message: ServerMessage): void {
    const subs = this.subscriptions.get(sessionId) ?? new Set<WebSocket>();
    // Sockets on the message feed get what an event changes in it, in place of raw SDK messages.
    let feed: ServerMessage | null | undefined;
    const feeding = [...subs].some((s) => this.feedSockets.has(s));
    if (feeding) {
      const update = this.feeds.take(sessionId, message, () => this.liveState(sessionId));
      feed = update && { type: "feed", sessionId, ...update };
    } else if (this.feeds.has(sessionId)) this.feeds.close(sessionId);
    for (const socket of subs) {
      if (this.feedSockets.has(socket)) {
        if (feed) this.send(socket, feed);
        if (message.type === "sdk") continue;
      }
      this.send(socket, message);
    }
    if (message.type === "status") this.broadcast({ type: "sessions_changed" });
  }

  /** A running session as a new live feed starts from: this turn so far, and what waits on the person. */
  private liveState(sessionId: string): LiveState | undefined {
    const runner = this.registry.get(sessionId);
    if (!runner) return undefined;
    return {
      turnMessages: runner.turnMessages.map(forPage),
      status: runner.status,
      permissions: [...runner.permissions.values()].map((p) => p.request),
      agents: runner.agents.list(),
    };
  }

  private broadcast(message: ServerMessage): void {
    for (const socket of this.sockets) this.send(socket, message);
  }

  private send(socket: WebSocket, message: ServerMessage): void {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  }
}

const COMPACTED = "The conversation was compacted after this message, so it can't go back that far. Files can still go back from the Diff tab.";

/** Claude Code's reasons files can't go back, in the page's words. */
function filesError(error: string | undefined): string {
  if (!error) return "Claude Code couldn't put the files back.";
  if (/no file checkpoint/i.test(error)) return "There's no copy of the files from when this message was sent. Messages sent before Resonant switched file restore on, or after a compaction, don't have one.";
  if (/not enabled/i.test(error)) return "File restore is switched off for this session, so files can't go back.";
  return error.replace(/^Failed to rewind:\s*/i, "Couldn't put the files back: ");
}

const REFUSED = () => `Couldn't regenerate: something else went into that turn (a message sent while ${agentName()} worked), and it would be lost too. The conversation is as it was.`;

/** What a routine hears when another app runs the session. */
function openElsewhere(processes: OutsideProcess[]): string {
  const p = processes[0];
  return `The session is open in another app (${p.name || "Claude Code"}, PID ${p.pid}), so Resonant won't open it too.`;
}

/** What a page says it's held in; an older page doesn't say. */
const cleanDevice = (raw: unknown): DeviceKind | undefined => DEVICE_KINDS.find((d) => d === raw);

function cleanText(text: unknown, hasFiles = false): string {
  if (typeof text !== "string") throw new Error("Write a message first.");
  if (!text.trim() && !hasFiles) throw new Error("Write a message first.");
  return text;
}

function checkDir(dir: unknown): string {
  if (typeof dir !== "string" || !dir.trim()) throw new Error("This session has no working folder recorded.");
  let stat: fs.Stats;
  try {
    stat = fs.statSync(dir);
  } catch {
    throw new Error(`Folder not found: ${dir}`);
  }
  if (!stat.isDirectory()) throw new Error(`Not a folder: ${dir}`);
  return dir;
}
