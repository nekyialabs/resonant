import fs from "node:fs";
import type { WebSocket } from "ws";
import { forkSession } from "@anthropic-ai/claude-agent-sdk";
import { cleanSettings } from "./models.js";
import { commandsForFolder } from "./mods.js";
import { RunnerRegistry, sessionEnv, type Runner } from "./runner.js";
import { isSessionId, sessionInfo } from "./sessions.js";
import { observeForPush } from "./push.js";
import type { ClientMessage, ServerMessage } from "./protocol.js";

/** Routes WebSocket traffic between pages and the sessions loaded in this server. */
export class Hub {
  private readonly sockets = new Set<WebSocket>();
  private readonly subscriptions = new Map<string, Set<WebSocket>>();
  /** Who started a new session, so they can be told its id or its failure. */
  private readonly starters = new Map<Runner, { socket: WebSocket; clientRef: string }>();

  readonly registry = new RunnerRegistry({
    emit: (sessionId, message) => {
      this.publish(sessionId, message);
      observeForPush(sessionId, message);
    },
    onSessionId: (runner, sessionId) => {
      const starter = this.starters.get(runner);
      if (starter) {
        this.starters.delete(runner);
        this.subscribe(starter.socket, sessionId);
        this.send(starter.socket, { type: "session_started", sessionId, clientRef: starter.clientRef });
      }
      this.broadcast({ type: "sessions_changed" });
    },
    onExit: (runner, error) => {
      const starter = this.starters.get(runner);
      this.starters.delete(runner);
      if (error) {
        const message = `Claude Code stopped: ${error.message}`;
        console.error(`[session ${runner.sessionId ?? "new"}]`, error);
        if (runner.sessionId) this.publish(runner.sessionId, { type: "error", sessionId: runner.sessionId, message });
        else if (starter) this.send(starter.socket, { type: "error", clientRef: starter.clientRef, message });
      }
      this.broadcast({ type: "sessions_changed" });
    },
  });

  attach(socket: WebSocket): void {
    this.sockets.add(socket);
    this.send(socket, { type: "hello" });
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
      for (const subs of this.subscriptions.values()) subs.delete(socket);
    });
  }

  notifySessionsChanged(): void {
    this.broadcast({ type: "sessions_changed" });
  }

  shutdown(): void {
    this.registry.closeAll();
  }

  private async handle(socket: WebSocket, msg: ClientMessage): Promise<void> {
    switch (msg.type) {
      case "subscribe": {
        if (!isSessionId(msg.sessionId)) throw new Error("Unknown session");
        this.subscribe(socket, msg.sessionId);
        const runner = this.registry.get(msg.sessionId);
        if (runner) {
          this.send(socket, {
            type: "snapshot",
            sessionId: msg.sessionId,
            status: runner.status,
            messages: runner.turnMessages,
            permissions: [...runner.permissions.values()].map((p) => p.request),
            modStatus: [...runner.modStatus].map(([plugin, text]) => ({ plugin, text })),
          });
        }
        return;
      }
      case "unsubscribe":
        this.subscriptions.get(msg.sessionId)?.delete(socket);
        return;
      case "send": {
        if (!isSessionId(msg.sessionId)) throw new Error("Unknown session");
        const text = cleanText(msg.text);
        const settings = cleanSettings(msg.settings);
        let runner = this.registry.get(msg.sessionId);
        if (runner && msg.fork) throw new Error("This session is already open here, so there is nothing to fork from.");
        if (!runner) {
          const info = await sessionInfo(msg.sessionId);
          if (!info) throw new Error("Session not found");
          const cwd = checkDir(info.cwd);
          if (msg.fork) {
            const forked = await forkSession(msg.sessionId, { dir: cwd });
            runner = this.registry.create(cwd, forked.sessionId, settings);
            this.subscribe(socket, forked.sessionId);
            this.send(socket, { type: "session_started", sessionId: forked.sessionId, forkedFrom: msg.sessionId });
          } else {
            runner = this.registry.create(cwd, msg.sessionId, settings);
          }
          this.broadcast({ type: "sessions_changed" });
        }
        if (runner.status !== "idle") throw new Error("Claude is still working. Stop it first, or wait for the turn to finish.");
        await runner.send(text, settings);
        return;
      }
      case "start": {
        const cwd = checkDir(msg.cwd);
        const text = cleanText(msg.text);
        const settings = cleanSettings(msg.settings);
        const runner = this.registry.create(cwd, null, settings);
        this.starters.set(runner, { socket, clientRef: String(msg.clientRef) });
        await runner.send(text, settings);
        return;
      }
      case "interrupt": {
        await this.registry.get(msg.sessionId)?.interrupt();
        return;
      }
      case "permission": {
        const runner = this.registry.get(msg.sessionId);
        if (!runner?.resolvePermission(msg.requestId, Boolean(msg.allow))) {
          throw new Error("That request is no longer waiting.");
        }
        return;
      }
      case "commands": {
        if (!isSessionId(msg.sessionId)) throw new Error("Unknown session");
        const runner = this.registry.get(msg.sessionId);
        if (runner?.commands) {
          return this.send(socket, { type: "commands", sessionId: msg.sessionId, commands: runner.commands, live: true });
        }
        // A running session answers by itself once Claude Code has listed its commands.
        if (runner) return;
        const info = await sessionInfo(msg.sessionId);
        if (!info) throw new Error("Session not found");
        // A failed listing leaves the menu empty rather than showing an error banner.
        const commands = await commandsForFolder(checkDir(info.cwd), sessionEnv()).catch((err) => {
          console.error(`[commands ${msg.sessionId}]`, err);
          return [];
        });
        this.send(socket, { type: "commands", sessionId: msg.sessionId, commands, live: false });
        return;
      }
      default:
        throw new Error("Unknown message type");
    }
  }

  private subscribe(socket: WebSocket, sessionId: string): void {
    let subs = this.subscriptions.get(sessionId);
    if (!subs) this.subscriptions.set(sessionId, (subs = new Set()));
    subs.add(socket);
  }

  private publish(sessionId: string, message: ServerMessage): void {
    for (const socket of this.subscriptions.get(sessionId) ?? []) this.send(socket, message);
    if (message.type === "status") this.broadcast({ type: "sessions_changed" });
  }

  private broadcast(message: ServerMessage): void {
    for (const socket of this.sockets) this.send(socket, message);
  }

  private send(socket: WebSocket, message: ServerMessage): void {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  }
}

function cleanText(text: unknown): string {
  if (typeof text !== "string" || !text.trim()) throw new Error("Write a message first.");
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
