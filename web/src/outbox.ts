import { useMemo, useSyncExternalStore } from "react";
import { newId, type ClientMessage, type Socket } from "./api";
import { idbAll, idbDelete, idbPut } from "./idb";
import { forgetUpload, noteUpload, stillUploading } from "./upload";
import { plainStatus } from "./httpError";

// The outbox: a message you send is saved on this device until its machine says it has it
// (server/once.ts), so a reload, a phone going to sleep or a connection that only looked open
// can't lose it. Each one has an id of its own (cid); when no answer comes it's sent again with
// the same id, and the machine takes it only once. A message written while the machine can't be
// reached waits here and goes when it's back.
//
// Each message moves through a few states, and only step() moves it:
//
//   waiting ──sending──▶ sending ──taken──▶ (gone)
//      ▲                    │ │ └──refused──▶ failed ──retry──▶ waiting
//      │                    │ hearing                 └──remove──▶ (gone, back in the box)
//      │                    ▼ │
//      ├───────lost──── hearing ──taken──▶ (gone)    (and refused, as from sending)
//      └───────lost─────────┘
//
// "hearing": the machine has it whole and is hearing its audio first (a voice message through
// Whisper can take minutes), so the page shows that and stops waiting on the socket.
//
// Keep's taps have an outbox of their own at the end of this file (keep-api.ts uses it).

export type SendMessage = Extract<ClientMessage, { type: "send" }>;
export type OutState = "waiting" | "sending" | "hearing" | "failed";
export interface Outgoing {
  cid: string;
  machine: string;
  sessionId: string;
  msg: SendMessage;
  /** When it was written. */
  at: number;
  state: OutState;
  /** Why the machine turned it down (failed). */
  error?: string;
  /** It went out at least once, so the machine may have it: only the same id may go again. */
  tried?: boolean;
  /** A voice message's waveform, 0 to 1, from the recording: drawn while it's on its way. Never sent. */
  peaks?: number[];
}

export type OutEvent =
  | { type: "add"; item: Outgoing }
  | { type: "sending"; cid: string }
  /** The machine has it, and hears its audio before it goes in. */
  | { type: "hearing"; cid: string }
  | { type: "taken"; cid: string }
  | { type: "refused"; cid: string; error: string }
  /** The machine's socket dropped: what was on its way waits again. */
  | { type: "lost"; machine: string }
  | { type: "retry"; cid: string }
  | { type: "remove"; cid: string };

/** The one place a message changes state. Unknown ids and moves that make no sense change nothing. */
export function step(items: readonly Outgoing[], e: OutEvent): readonly Outgoing[] {
  const set = (cid: string, from: OutState[], patch: Partial<Outgoing>) => {
    const i = items.findIndex((x) => x.cid === cid);
    if (i < 0 || !from.includes(items[i]!.state)) return items;
    const next = [...items];
    next[i] = { ...items[i]!, ...patch };
    return next;
  };
  switch (e.type) {
    case "add":
      return items.some((x) => x.cid === e.item.cid) ? items : [...items, e.item];
    case "sending":
      return set(e.cid, ["waiting"], { state: "sending", error: undefined, tried: true });
    case "hearing":
      return set(e.cid, ["sending"], { state: "hearing" });
    case "refused":
      return set(e.cid, ["waiting", "sending", "hearing"], { state: "failed", error: e.error });
    case "retry":
      return set(e.cid, ["failed"], { state: "waiting", error: undefined });
    case "lost": {
      const away = (x: Outgoing) => x.machine === e.machine && (x.state === "sending" || x.state === "hearing");
      return items.some(away) ? items.map((x) => (away(x) ? { ...x, state: "waiting" as const } : x)) : items;
    }
    case "taken":
    case "remove":
      return items.some((x) => x.cid === e.cid) ? items.filter((x) => x.cid !== e.cid) : items;
  }
}

// ---- The store: in memory for the page, mirrored to IndexedDB ----

const KEY = (cid: string) => `chat:${cid}`;
let items: readonly Outgoing[] = [];
const listeners = new Set<() => void>();

function dispatch(e: OutEvent): void {
  const before = items;
  items = step(items, e);
  if (items === before) return;
  const now = new Map(items.map((x) => [x.cid, x]));
  for (const x of before) if (x.state === "sending" && now.get(x.cid)?.state !== "sending") forgetUpload(x.cid);
  for (const x of before) if (!now.has(x.cid)) void idbDelete("outbox", KEY(x.cid));
  const was = new Map(before.map((x) => [x.cid, x]));
  for (const x of items) if (was.get(x.cid) !== x) void idbPut("outbox", KEY(x.cid), x);
  for (const l of listeners) l();
}

/** What earlier visits left unsent: it goes when its machine says hello. */
const loaded: Promise<void> = idbAll<Outgoing>("outbox").then((rows) => {
  const old = rows
    .filter(([k]) => k.startsWith("chat:"))
    .map(([, v]) => ({ ...v, state: v.state === "failed" ? v.state : ("waiting" as const) }))
    .filter((v) => !items.some((x) => x.cid === v.cid))
    .sort((a, b) => a.at - b.at);
  if (!old.length) return;
  items = [...old, ...items];
  for (const l of listeners) l();
});

// ---- Sockets ----

interface Link {
  socket: Socket;
  /** The machine said hello on this connection. */
  ready: boolean;
  /** ...and that it answers cids (an older Resonant doesn't: a message goes once, as before). */
  durable: boolean;
}
const links = new Map<string, Link>();
const timers = new Map<string, number>();

/** How long a message waits for "sent" before the socket is taken to be dead and opened again. */
const answerWithin = (m: SendMessage) => (m.attachments?.length ? 60_000 : 10_000);
/**
 * Once the machine says it's hearing the audio: as long as hearing may take there (10 minutes
 * for the words, 2 for the picture, server/hearing.ts), with room to spare.
 */
const HEARING_MS = 15 * 60_000;

/** Wait this long for the answer, then take the socket to be dead and open it again (the message goes again). */
function awaitAnswer(item: Outgoing, link: Link, ms: number): void {
  window.clearTimeout(timers.get(item.cid));
  timers.set(
    item.cid,
    window.setTimeout(() => {
      timers.delete(item.cid);
      const now = items.find((x) => x.cid === item.cid);
      if ((now?.state !== "sending" && now?.state !== "hearing") || links.get(item.machine) !== link) return;
      // Pictures still going up a slow connection: that's not silence, so wait on.
      if (now.state === "sending" && stillUploading(item.cid)) return awaitAnswer(item, link, ms);
      link.socket.restart();
    }, ms),
  );
}

function transmit(item: Outgoing): void {
  const link = links.get(item.machine);
  if (!link?.ready || item.state !== "waiting") return;
  // One at a time per session, so two messages written offline arrive in the order written.
  if (items.some((x) => x.sessionId === item.sessionId && (x.state === "sending" || x.state === "hearing"))) return;
  const first = items.find((x) => x.sessionId === item.sessionId && x.state === "waiting");
  if (first && first.cid !== item.cid) return;
  if (!link.durable) {
    const { cid: _cid, ...plain } = item.msg;
    if (link.socket.transmit(plain)) dispatch({ type: "taken", cid: item.cid });
    return;
  }
  if (!link.socket.transmit(item.msg)) return;
  noteUpload(item.cid, link.socket, item.msg);
  dispatch({ type: "sending", cid: item.cid });
  awaitAnswer(item, link, answerWithin(item.msg));
}

function flush(machine: string): void {
  for (const x of items) if (x.machine === machine && x.state === "waiting") transmit(x);
}

/** Wire a machine's socket to the outbox (machines.ts does it for each one it opens). */
export function attachOutbox(socket: Socket): () => void {
  const link: Link = { socket, ready: false, durable: false };
  links.set(socket.machine, link);
  const offMsg = socket.on((msg) => {
    if (msg.type === "hello") {
      link.ready = true;
      link.durable = msg.outbox === 1;
      void loaded.then(() => flush(socket.machine));
      void flushKeep(socket.machine);
    } else if (msg.type === "hearing") {
      const item = items.find((x) => x.cid === msg.cid);
      if (!item) return;
      dispatch({ type: "hearing", cid: msg.cid });
      awaitAnswer(item, link, HEARING_MS);
    } else if (msg.type === "sent") {
      window.clearTimeout(timers.get(msg.cid));
      timers.delete(msg.cid);
      dispatch(msg.error ? { type: "refused", cid: msg.cid, error: msg.error } : { type: "taken", cid: msg.cid });
      flush(socket.machine);
    }
  });
  const offState = socket.onState((up) => {
    if (up) return;
    link.ready = false;
    dispatch({ type: "lost", machine: socket.machine });
  });
  return () => {
    offMsg();
    offState();
    if (links.get(socket.machine) === link) links.delete(socket.machine);
  };
}

/** Send a message through the outbox: saved first, then sent, now or once the machine is back. */
export function sendDurable(machine: string, msg: Omit<SendMessage, "cid">, extra: { peaks?: number[] } = {}): Outgoing {
  const cid = newId();
  const item: Outgoing = { cid, machine, sessionId: msg.sessionId, msg: { ...msg, cid }, at: Date.now(), state: "waiting", ...(extra.peaks?.length ? { peaks: extra.peaks } : {}) };
  dispatch({ type: "add", item });
  void loaded.then(() => transmit(item));
  return item;
}

export function retryOutgoing(cid: string): void {
  dispatch({ type: "retry", cid });
  const item = items.find((x) => x.cid === cid);
  if (item) transmit(item);
}

/** Take a message out of the outbox (it goes back in the box to edit). */
export function removeOutgoing(cid: string): void {
  window.clearTimeout(timers.get(cid));
  dispatch({ type: "remove", cid });
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** The messages one session still has on their way, oldest first. */
export function useOutgoing(machine: string, sessionId: string): Outgoing[] {
  const all = useSyncExternalStore(subscribe, () => items);
  return useMemo(() => all.filter((x) => x.machine === machine && x.sessionId === sessionId), [all, machine, sessionId]);
}

// ---- Keep's taps ----
//
// A Keep write carries ?once=<id> (server/keep-routes.ts). When it can't reach the machine, and
// that machine is known to take each id once, it's saved here and sent again later with the
// same id, so a glass of water is logged once however many times it's tried.

export interface KeepWrite {
  id: string;
  machine: string;
  method: string;
  /** The address, with ?once=<id> already on it. */
  url: string;
  body?: unknown;
  at: number;
}

const KEEP_KEY = (id: string) => `keep:${id}`;
let keepItems: readonly KeepWrite[] = [];
const keepListeners = new Set<() => void>();
const emitKeep = () => keepListeners.forEach((l) => l());

const keepLoaded: Promise<void> = idbAll<KeepWrite>("outbox").then((rows) => {
  const old = rows.filter(([k]) => k.startsWith("keep:")).map(([, v]) => v);
  if (!old.length) return;
  keepItems = [...old, ...keepItems.filter((x) => !old.some((o) => o.id === x.id))].sort((a, b) => a.at - b.at);
  emitKeep();
  scheduleKeep();
});

export async function queueKeep(w: KeepWrite): Promise<void> {
  keepItems = [...keepItems, w];
  emitKeep();
  await idbPut("outbox", KEEP_KEY(w.id), w);
  scheduleKeep();
}

const isLost = (err: unknown) => err instanceof TypeError;
// 502 or 504: the relay or Tailscale saying the machine didn't answer (Keep's own 503 means a file it couldn't read).
const unreachable = (status: number) => status === 502 || status === 504;
let flushing = false;
let keepTimer = 0;
/** Told when a saved tap couldn't be taken after all (its machine turned it down). */
export let onKeepRefused: (error: string) => void = () => {};
export const setOnKeepRefused = (fn: (error: string) => void) => void (onKeepRefused = fn);

function scheduleKeep(): void {
  window.clearTimeout(keepTimer);
  if (keepItems.length) keepTimer = window.setTimeout(() => void flushKeep(), 20_000);
}

/** Send the saved taps (one machine's, or all), oldest first; stops at the first that can't get through. */
export async function flushKeep(machine?: string): Promise<void> {
  await keepLoaded;
  if (flushing) return;
  flushing = true;
  try {
    for (const w of [...keepItems]) {
      if (machine && w.machine !== machine) continue;
      let res: Response;
      try {
        res = await fetch(w.url, {
          method: w.method,
          headers: w.body !== undefined ? { "Content-Type": "application/json" } : undefined,
          body: w.body !== undefined ? JSON.stringify(w.body) : undefined,
        });
      } catch (err) {
        if (isLost(err)) break;
        throw err;
      }
      if (unreachable(res.status)) break;
      keepItems = keepItems.filter((x) => x.id !== w.id);
      await idbDelete("outbox", KEEP_KEY(w.id));
      emitKeep();
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        onKeepRefused(body.error || plainStatus(res.status));
      }
    }
  } finally {
    flushing = false;
    scheduleKeep();
  }
}

if (typeof window !== "undefined") window.addEventListener("online", () => void flushKeep());

/** How many taps for one machine's Keep are waiting to go. */
export function useKeepWaiting(machine: string): number {
  const all = useSyncExternalStore(
    (l) => {
      keepListeners.add(l);
      return () => void keepListeners.delete(l);
    },
    () => keepItems,
  );
  return useMemo(() => all.filter((x) => x.machine === machine).length, [all, machine]);
}
