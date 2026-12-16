import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable, type Duplex } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { IncomingMessage } from "node:http";
import type { Express, Request, Response } from "express";
import { WebSocket, type WebSocketServer } from "ws";
import { config } from "./config.js";
import { loginAllowed, recordFailure, clearFailures, requireOwner } from "./auth.js";
import { peerKeys, redeemPairingCode, revokePeerKey, peerOf } from "./peers.js";
import { clodCommit } from "./versions.js";
import type { MachineInfo, Notice } from "./protocol.js";
import { agentName } from "./clod-settings.js";

// Other machines this Resonant reaches. Each runs its own Resonant; this one keeps a peer key
// for each and passes requests through, so a page signed in here sees every machine.
//
//   GET    /api/machines          this machine and the paired ones, with whether each is up
//   POST   /api/machines          { link } pair with another machine using its pairing link
//   PATCH  /api/machines/:id      { name } rename it
//   DELETE /api/machines/:id      forget it (and revoke this machine's key over there)
//   *      /api/m/:id/...         the same request, sent on to that machine's /api/...
//   WS     /ws?machine=:id        a WebSocket piped through to that machine's /ws
//
// And for the other direction, on the machine being paired with:
//   POST   /api/pair              { code, name } trade a pairing code for a peer key
//   POST   /api/peer/forget       the calling machine gives its own key back
//   GET    /api/peers             machines holding a key to this one
//   DELETE /api/peers/:id         revoke one

export const LOCAL = "local";

interface Machine {
  id: string;
  name: string;
  url: string;
  key: string;
  addedAt: number;
}

const machinesFile = () => path.join(config.dataDir, "machines.json");
const nameFile = () => path.join(config.dataDir, "machine-name.json");

/** What this machine is called in Resonant: a name you gave it, or its hostname. */
export function localName(): string {
  try {
    const name = (JSON.parse(fs.readFileSync(nameFile(), "utf8")) as { name?: string }).name;
    if (typeof name === "string" && name.trim()) return name.trim();
  } catch {
    // never renamed
  }
  return os.hostname();
}

function load(): Machine[] {
  try {
    const data = JSON.parse(fs.readFileSync(machinesFile(), "utf8")) as { machines?: Machine[] };
    return Array.isArray(data.machines) ? data.machines : [];
  } catch {
    return [];
  }
}

function save(machines: Machine[]): void {
  const tmp = `${machinesFile()}.${process.pid}.tmp`;
  // The file holds keys to the other machines, so only this user may read it.
  fs.writeFileSync(tmp, JSON.stringify({ machines }, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, machinesFile());
}

export function findMachine(id: string): Machine | undefined {
  return load().find((m) => m.id === id);
}

/** The machines this one holds a key to, for things it shares with them (your Home card). */
export function pairedMachines(): Pick<Machine, "id" | "name" | "url" | "key">[] {
  return load().map(({ id, name, url, key }) => ({ id, name, url, key }));
}

/**
 * A pairing link is "<address>#pair=<code>", as npm run pair prints it.
 * An address and code separated by a space work too.
 */
export function parsePairingLink(link: string): { url: string; code: string } | null {
  const text = link.trim();
  const match = /^(\S+?)\/?(?:#pair=|\s+)([A-Za-z0-9-]{8,12})$/.exec(text);
  if (!match) return null;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(match[1]!) ? match[1]! : `https://${match[1]}`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  return { url: url.origin, code: match[2]! };
}

const TIMEOUT_MS = 60_000;
/** A file download (the viewer, a voice note), which may be big. */
const FILE_TIMEOUT_MS = 10 * 60_000;
/** Speaking a reply aloud: a long one takes a voice server minutes to make (about 8 characters
 * a second on a 16 GB card), and the other machine has its own limit for it (speak.ts). */
const SPEAK_TIMEOUT_MS = 20 * 60_000;

/** How long a relayed request may take: most answer in seconds, some take minutes. */
export function relayTimeout(rest: string[], method: string): number {
  if (rest[0] === "sent" || rest[0] === "chat-audio") return FILE_TIMEOUT_MS;
  if (rest[0] === "speak" && rest.length === 1 && method === "POST") return SPEAK_TIMEOUT_MS;
  return TIMEOUT_MS;
}

export async function call(machine: Pick<Machine, "url" | "key">, pathname: string, init: RequestInit = {}, timeoutMs = TIMEOUT_MS) {
  return fetch(machine.url + pathname, {
    ...init,
    headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${machine.key}` },
    signal: AbortSignal.timeout(timeoutMs),
    redirect: "error",
  });
}

function reason(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === "TimeoutError") return "No answer in time";
    const cause = (err as { cause?: { code?: string; message?: string } }).cause;
    if (cause?.code === "ECONNREFUSED") return "Resonant isn't running there";
    if (cause?.code === "ENOTFOUND") return "Address not found. Is Tailscale on?";
    return cause?.message || err.message;
  }
  return String(err);
}

/**
 * The page's words for a machine that didn't answer a relayed request. Restarting (an update,
 * a PM2 restart) is by far the most common reason, so that's what the page hears.
 */
export function unansweredText(name: string, err?: unknown): string {
  if (err instanceof Error) {
    if (err.name === "TimeoutError") return `${name} didn't answer in time. It may be busy or restarting.`;
    const code = (err as { cause?: { code?: string } }).cause?.code;
    if (code === "ENOTFOUND" || code === "EAI_AGAIN") return `Can't find ${name}. Is Tailscale on?`;
  }
  return `${name} isn't answering right now. It may be restarting.`;
}

/** Ask a paired machine whether it's up, and what it is. */
export async function probe(machine: Pick<Machine, "id" | "name" | "url" | "key">): Promise<MachineInfo> {
  const base = { id: machine.id, name: machine.name, url: machine.url, local: false };
  try {
    const res = await call(machine, "/api/info", {}, 4000);
    if (res.status === 401) return { ...base, online: false, error: "Its key was revoked. Pair it again." };
    if (!res.ok) return { ...base, online: false, error: `It answered ${res.status}` };
    const info = (await res.json()) as { hostname?: string; platform?: string; commit?: string | null; agentName?: string };
    return { ...base, online: true, hostname: info.hostname, platform: info.platform, commit: info.commit ?? null, agentName: info.agentName };
  } catch (err) {
    return { ...base, online: false, error: reason(err) };
  }
}

export function registerMachines(app: Express): void {
  // ---- This machine as the one others pair with ----

  app.post("/api/pair", async (req, res) => {
    const ip = req.ip ?? "unknown";
    if (!loginAllowed(ip)) {
      res.status(429).json({ error: "Too many attempts. Try again in a few minutes." });
      return;
    }
    const issued = redeemPairingCode(req.body?.code, req.body?.name);
    if (!issued) {
      recordFailure(ip);
      res.status(401).json({ error: "That pairing code is wrong, used or expired. Run npm run pair again." });
      return;
    }
    clearFailures(ip);
    res.setHeader("Cache-Control", "no-store");
    res.json({ ...issued, hostname: os.hostname(), name: localName(), platform: process.platform });
  });

  app.post("/api/peer/forget", (req, res) => {
    const peer = peerOf(req);
    if (!peer) {
      res.status(401).json({ error: "Not signed in" });
      return;
    }
    revokePeerKey(peer.id);
    res.json({ ok: true });
  });

  app.get("/api/peers", requireOwner, (_req, res) => {
    res.json({ peers: peerKeys().map(({ hash: _hash, ...rest }) => rest) });
  });

  app.delete("/api/peers/:id", requireOwner, (req, res) => {
    if (!revokePeerKey(String(req.params.id))) {
      res.status(404).json({ error: "No such key" });
      return;
    }
    res.json({ ok: true });
  });

  // ---- This machine reaching the others ----

  app.get("/api/machines", requireOwner, async (_req, res) => {
    const local: MachineInfo = {
      id: LOCAL,
      name: localName(),
      local: true,
      online: true,
      hostname: os.hostname(),
      platform: process.platform,
      commit: clodCommit(),
      agentName: agentName(),
    };
    res.json({ machines: [local, ...(await Promise.all(load().map(probe)))] });
  });

  app.post("/api/machines", requireOwner, async (req, res) => {
    const parsed = typeof req.body?.link === "string" ? parsePairingLink(req.body.link) : null;
    if (!parsed) {
      res.status(400).json({ error: "Paste the whole pairing link, like https://vps.example.ts.net/#pair=K7QX-M2PD" });
      return;
    }
    let answer: { id?: string; key?: string; hostname?: string; name?: string; error?: string };
    try {
      const r = await fetch(`${parsed.url}/api/pair`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: parsed.code, name: localName() }),
        signal: AbortSignal.timeout(15_000),
        redirect: "error",
      });
      answer = await r.json().catch(() => ({ error: `It answered ${r.status}` }));
      if (!r.ok) throw new Error(answer.error || `It answered ${r.status}`);
    } catch (err) {
      res.status(502).json({ error: `Couldn't pair: ${reason(err)}` });
      return;
    }
    if (typeof answer.key !== "string") {
      res.status(502).json({ error: "Couldn't pair: that machine sent no key" });
      return;
    }
    const machines = load();
    // Pairing again with the same address replaces the old key.
    const existing = machines.find((m) => m.url === parsed.url);
    const machine: Machine = {
      id: existing?.id ?? `m${crypto.randomBytes(4).toString("hex")}`,
      name: existing?.name ?? (answer.name || answer.hostname || new URL(parsed.url).hostname.split(".")[0]!),
      url: parsed.url,
      key: answer.key,
      addedAt: Date.now(),
    };
    save([...machines.filter((m) => m !== existing), machine]);
    syncWatchers();
    res.json({ machine: await probe(machine) });
  });

  app.patch("/api/machines/:id", requireOwner, (req, res) => {
    const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 40) : "";
    if (req.params.id === LOCAL) {
      // This machine's own name, which paired machines see too the next time they pair.
      fs.writeFileSync(nameFile(), JSON.stringify({ name }), { mode: 0o600 });
      res.json({ ok: true });
      return;
    }
    const machines = load();
    const machine = machines.find((m) => m.id === req.params.id);
    if (!machine || !name) {
      res.status(machine ? 400 : 404).json({ error: machine ? "Give it a name" : "No such machine" });
      return;
    }
    machine.name = name;
    save(machines);
    res.json({ ok: true });
  });

  app.delete("/api/machines/:id", requireOwner, async (req, res) => {
    const machines = load();
    const machine = machines.find((m) => m.id === req.params.id);
    if (!machine) {
      res.status(404).json({ error: "No such machine" });
      return;
    }
    // Give the key back so it stops working there too. If the machine is off, it
    // stays valid until revoked there (npm run pair -- revoke).
    const revoked = await call(machine, "/api/peer/forget", { method: "POST" }, 5000)
      .then((r) => r.ok)
      .catch(() => false);
    save(machines.filter((m) => m !== machine));
    syncWatchers();
    res.json({ ok: true, revoked });
  });

  // Express 5 path syntax: {*rest} matches the remainder, split on "/".
  app.all("/api/m/:id/{*rest}", requireOwner, (req, res) => relay(req, res));
}

/** The sandbox for anything relayed: pictures, audio and video still show, nothing runs. */
const RELAYED_CSP = "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox";

async function relay(req: Request, res: Response): Promise<void> {
  const machine = findMachine(String(req.params.id));
  if (!machine) {
    res.status(404).json({ error: "No such machine" });
    return;
  }
  const rest = ([] as string[]).concat((req.params as { rest?: string | string[] }).rest ?? []);
  const query = req.originalUrl.includes("?") ? req.originalUrl.slice(req.originalUrl.indexOf("?")) : "";
  const pathname = "/api/" + rest.map(encodeURIComponent).join("/") + query;
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  // JSON is re-sent as parsed; anything else (a voice note, a selfie) goes through as bytes.
  const reqType = String(req.headers["content-type"] ?? "");
  const json = !reqType || /json/i.test(reqType);
  try {
    const body = !hasBody ? undefined : json ? JSON.stringify(req.body ?? {}) : new Uint8Array(await rawBody(req, 11 * 1024 * 1024));
    // A file Claude sent: let a big one take its time, and let audio and video seek (Safari
    // asks for byte ranges and won't play without them).
    const sent = rest[0] === "sent" || rest[0] === "chat-audio";
    const headers: Record<string, string> = hasBody ? { "content-type": json ? "application/json" : reqType } : {};
    if (sent && typeof req.headers.range === "string") headers.range = req.headers.range;
    // Its length and byte ranges are passed on as they are, so it must come unpacked.
    if (sent) headers["accept-encoding"] = "identity";
    const upstream = await call(machine, pathname, { method: req.method, headers, body }, relayTimeout(rest, req.method));
    // Tailscale in front of that machine answers 502 (or 503/504) with a page of its own while
    // Resonant there is down: say that in words, instead of passing on a bare status.
    if ([502, 503, 504].includes(upstream.status) && !/json/i.test(upstream.headers.get("content-type") ?? "")) {
      await upstream.body?.cancel().catch(() => {});
      res.status(upstream.status).json({ error: unansweredText(machine.name), unreachable: true });
      return;
    }
    res.status(upstream.status);
    const type = upstream.headers.get("content-type");
    if (type) res.type(type);
    res.setHeader("Cache-Control", "no-store");
    // What another machine answers is shown under this machine's address, so it never runs as
    // this page: a machine that was broken into can't reach past itself to this one.
    res.setHeader("Content-Security-Policy", RELAYED_CSP);
    if (sent) {
      for (const h of ["content-length", "content-range", "accept-ranges", "content-disposition", "x-content-type-options", "x-frame-options", "etag", "last-modified"]) {
        const v = upstream.headers.get(h);
        if (v) res.setHeader(h, v);
      }
      // A PDF is the one kind sent-files.ts serves unsandboxed (Chrome's viewer needs it), and
      // a PDF can't script this page. Anything else keeps the sandbox, whatever the machine said.
      if (/^application\/pdf\b/i.test(type ?? "")) res.removeHeader("Content-Security-Policy");
      if (!upstream.body) res.end();
      // pipeline, not pipe: when the page lets go (the viewer closes, audio seeks), the download
      // from the other machine stops too, instead of running on until its timeout.
      else pipeline(Readable.fromWeb(upstream.body as import("node:stream/web").ReadableStream), res).catch(() => {});
      return;
    }
    res.send(Buffer.from(await upstream.arrayBuffer()));
  } catch (err) {
    console.error(`[machine ${machine.name}] ${reason(err)}`);
    res.status(502).json({ error: unansweredText(machine.name, err), unreachable: true });
  }
}

/** A request's body as bytes, refusing anything past limit. */
function rawBody(req: Request, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("The file is too big"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

/**
 * Pipe a page's WebSocket to the same /ws on another machine. The page's messages
 * don't change: each machine's Resonant still speaks for its own sessions. A terminal's
 * socket goes to that machine's /ws/terminal (remotePath).
 */
export function bridgeSocket(wss: WebSocketServer, req: IncomingMessage, socket: Duplex, head: Buffer, id: string, remotePath = "/ws"): void {
  const machine = findMachine(id);
  if (!machine) {
    socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }
  // Reach the machine first, and only then let the page's socket open. A page whose socket
  // opens believes the machine is back and reads the conversation again; while the machine
  // is still restarting, that read fails. Refused instead, the page keeps waiting and retries.
  const target = machine.url.replace(/^http/, "ws") + remotePath;
  const remote = new WebSocket(target, { headers: { authorization: `Bearer ${machine.key}` }, handshakeTimeout: 8000, maxPayload: 32 * 1024 * 1024 });
  const early: string[] = [];
  const keepEarly = (data: unknown) => void (early.length < 100 && early.push(String(data)));
  let settled = false;
  const giveUp = (err?: Error) => {
    if (settled) return;
    settled = true;
    if (err) console.error(`[machine ${machine.name}] ${reason(err)}`);
    remote.terminate();
    if (!socket.destroyed) {
      socket.write("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
      socket.destroy();
    }
  };
  // The page gave up while this waited.
  const pageGone = () => {
    if (settled) return;
    settled = true;
    remote.terminate();
  };
  socket.on("error", pageGone);
  socket.on("close", pageGone);
  remote.on("message", keepEarly);
  remote.once("error", giveUp);
  remote.once("close", () => giveUp());
  remote.once("open", () => {
    if (settled) return;
    settled = true;
    socket.off("error", pageGone);
    socket.off("close", pageGone);
    remote.removeAllListeners("error");
    remote.removeAllListeners("close");
    wss.handleUpgrade(req, socket, head, (page) => {
      remote.off("message", keepEarly);
      for (const text of early.splice(0)) page.send(text);
      page.on("message", (data) => {
        if (remote.readyState === WebSocket.OPEN) remote.send(String(data));
      });
      remote.on("message", (data) => {
        if (page.readyState === WebSocket.OPEN) page.send(String(data));
      });
      // Either side closing closes the other; the page reconnects with backoff.
      const closeBoth = () => {
        if (page.readyState === WebSocket.OPEN) page.close(1013, "Machine unreachable");
        if (remote.readyState === WebSocket.OPEN || remote.readyState === WebSocket.CONNECTING) remote.terminate();
      };
      remote.on("close", closeBoth);
      remote.on("error", (err) => {
        console.error(`[machine ${machine.name}] ${reason(err)}`);
        closeBoth();
      });
      page.on("close", () => remote.terminate());
      page.on("error", () => remote.terminate());
      // It went while the page's socket opened.
      if (remote.readyState !== WebSocket.OPEN) closeBoth();
    });
  });
}

// ---- Notifications from paired machines ----
//
// This machine keeps one quiet WebSocket open to each paired machine and asks it to "watch".
// That machine then sends a notice whenever one of its sessions would send a notification,
// and this one passes it on to your devices as if it were its own, marked with the machine.

type NoticeHandler = (machine: { id: string; name: string }, notice: Notice) => void;

/** Called when a paired machine's copy of your Home card may differ: it changed, or we (re)connected. */
let onCard: ((machineId: string) => void) | null = null;
export function onMachineCard(fn: (machineId: string) => void): void {
  onCard = fn;
}

const watching = new Map<string, { url: string; key: string; ws: WebSocket | null; retry: number; timer: NodeJS.Timeout | null; stopped: boolean }>();
let onNotice: NoticeHandler | null = null;

export function startWatchers(handler: NoticeHandler): void {
  onNotice = handler;
  syncWatchers();
  setInterval(syncWatchers, 60_000).unref();
}

function syncWatchers(): void {
  if (!onNotice) return;
  const machines = load();
  for (const [id, w] of watching) {
    const m = machines.find((x) => x.id === id);
    if (m && m.url === w.url && m.key === w.key) continue;
    w.stopped = true;
    if (w.timer) clearTimeout(w.timer);
    w.ws?.terminate();
    watching.delete(id);
  }
  for (const m of machines) if (!watching.has(m.id)) watch(m);
}

function watch(machine: Machine): void {
  const w = { url: machine.url, key: machine.key, ws: null as WebSocket | null, retry: 0, timer: null as NodeJS.Timeout | null, stopped: false };
  watching.set(machine.id, w);
  const connect = () => {
    if (w.stopped) return;
    const ws = new WebSocket(machine.url.replace(/^http/, "ws") + "/ws", { headers: { authorization: `Bearer ${machine.key}` }, handshakeTimeout: 8000 });
    w.ws = ws;
    ws.on("open", () => {
      w.retry = 0;
      ws.send(JSON.stringify({ type: "watch" }));
      // Either side may have changed your card while they couldn't reach each other.
      onCard?.(machine.id);
    });
    ws.on("message", (data) => {
      let msg: { type?: string; notice?: Parameters<NoticeHandler>[1] };
      try {
        msg = JSON.parse(String(data));
      } catch {
        return;
      }
      if (msg.type === "home_card") return onCard?.(machine.id);
      if (msg.type !== "notice" || !msg.notice || typeof msg.notice.sessionId !== "string") return;
      // Names can change; read the current one.
      const name = findMachine(machine.id)?.name ?? machine.name;
      onNotice?.({ id: machine.id, name }, msg.notice);
    });
    ws.on("error", () => {});
    ws.on("close", () => {
      if (w.stopped) return;
      // A machine that's off is retried calmly: up to every 5 minutes.
      const delay = Math.min(5 * 60_000, 2000 * 2 ** w.retry++);
      w.timer = setTimeout(connect, delay);
      w.timer.unref();
    });
  };
  connect();
}
