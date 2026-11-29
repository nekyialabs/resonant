import type { HistoryMessage, SessionSummary } from "./api";
import { idbAll, idbDelete, idbGet, idbPut } from "./idb";

// Copies to read while a machine can't be reached: the conversations opened lately (their last
// 200 messages, up to about 2 MB each, at most 30 of them) and today's Keep. A conversation's copy
// is saved when it opens and again each time a reply settles, never word by word. What's shown
// from a copy says when it's from ("From 14:02, reconnecting"), and gives way to the live
// version as soon as the machine answers.

export interface Copy<T> {
  at: number;
  value: T;
}

export interface SessionCopy {
  machine: string;
  sessionId: string;
  title: string;
  cwd: string | null;
  total: number;
  messages: HistoryMessage[];
  subagents?: HistoryMessage[];
  agents?: unknown[];
  /** What the agent was called on that machine (Settings › General), for reading it offline. */
  agent?: string;
}

const SESSIONS = 30;
const MESSAGES = 200;
const MAX_BYTES = 2_000_000;
const sessionKey = (machine: string, id: string) => `session:${machine}:${id}`;

export async function saveCopy(key: string, value: unknown): Promise<void> {
  await idbPut("copies", key, { at: Date.now(), value } satisfies Copy<unknown>);
}

export async function readCopy<T>(key: string): Promise<Copy<T> | undefined> {
  return idbGet<Copy<T>>("copies", key);
}

/** Keep a conversation's copy: its newest messages, trimmed to fit, and only the newest 30 conversations. */
export async function saveSessionCopy(
  machine: string,
  summary: Pick<SessionSummary, "sessionId" | "title" | "cwd"> | null,
  sessionId: string,
  h: { total: number; messages: HistoryMessage[]; subagents?: HistoryMessage[]; agents?: unknown[] },
  agent?: string,
): Promise<void> {
  let messages = h.messages.slice(-MESSAGES);
  let subagents = h.subagents ?? [];
  const copy = (): SessionCopy => ({
    machine,
    sessionId,
    title: summary?.title ?? "",
    cwd: summary?.cwd ?? null,
    total: h.total,
    messages,
    subagents,
    agents: h.agents,
    agent,
  });
  let size = JSON.stringify(copy()).length;
  // Subagents' own steps go first, then the oldest messages, until it fits.
  if (size > MAX_BYTES) {
    subagents = [];
    size = JSON.stringify(copy()).length;
  }
  while (size > MAX_BYTES && messages.length > 2) {
    messages = messages.slice(Math.ceil(messages.length / 4));
    size = JSON.stringify(copy()).length;
  }
  if (size > MAX_BYTES) return;
  await saveCopy(sessionKey(machine, sessionId), copy());
  const all = (await idbAll<Copy<SessionCopy>>("copies")).filter(([k]) => k.startsWith("session:"));
  if (all.length <= SESSIONS) return;
  all.sort((a, b) => b[1].at - a[1].at);
  for (const [k] of all.slice(SESSIONS)) await idbDelete("copies", k);
}

export function readSessionCopy(machine: string, sessionId: string): Promise<Copy<SessionCopy> | undefined> {
  return readCopy<SessionCopy>(sessionKey(machine, sessionId));
}

/** The conversations there are copies of, newest first (for the Offline screen). */
export async function listSessionCopies(): Promise<{ at: number; machine: string; sessionId: string; title: string; cwd: string | null; agent?: string }[]> {
  const all = (await idbAll<Copy<SessionCopy>>("copies")).filter(([k]) => k.startsWith("session:"));
  return all
    .map(([, c]) => ({ at: c.at, machine: c.value.machine, sessionId: c.value.sessionId, title: c.value.title, cwd: c.value.cwd, agent: c.value.agent }))
    .sort((a, b) => b.at - a.at);
}

/** Machines with a copy of today's Keep, and when it was read. */
export async function listKeepCopies(): Promise<{ machine: string; at: number }[]> {
  const all = await idbAll<Copy<unknown>>("copies");
  return all
    .filter(([k]) => k.startsWith("keep:") && k.endsWith(":/ledger"))
    .map(([k, c]) => ({ machine: k.slice(5, -":/ledger".length), at: c.at }));
}

/** "14:02" today, "yesterday 22:10", or "27 Nov, 09:15". */
export function copyTime(at: number, now = Date.now()): string {
  const d = new Date(at);
  const hm = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const day = (t: number) => new Date(t).toDateString();
  if (day(at) === day(now)) return hm;
  if (day(at) === day(now - 86_400_000)) return `yesterday ${hm}`;
  return `${d.toLocaleDateString([], { day: "numeric", month: "short" })}, ${hm}`;
}
