import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { config } from "./config.js";
import type { ContextInfo } from "./protocol.js";

// How full a session's context window is. Claude Code works it out (the same numbers as
// /context) and the runner asks after every turn. The last reading per session is kept in
// data/context.json, so a session that isn't running still shows where it stood.

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SESSIONS = 1000;
const file = () => path.join(config.dataDir, "context.json");

/** Claude Code's getContextUsage answer, cut down to what the gauge shows. */
export function toContextInfo(raw: unknown): ContextInfo | null {
  const r = raw as { totalTokens?: unknown; rawMaxTokens?: unknown; maxTokens?: unknown; percentage?: unknown; model?: unknown } | null;
  const used = Number(r?.totalTokens);
  const max = Number(r?.rawMaxTokens) || Number(r?.maxTokens);
  if (!Number.isFinite(used) || !Number.isFinite(max) || max <= 0) return null;
  const pct = Number(r?.percentage);
  return {
    used: Math.max(0, Math.round(used)),
    max: Math.round(max),
    percent: Number.isFinite(pct) ? Math.max(0, Math.round(pct)) : Math.round((used / max) * 100),
    model: typeof r?.model === "string" ? r.model : null,
    at: Date.now(),
  };
}

let chain: Promise<unknown> = Promise.resolve();

async function readAll(): Promise<Record<string, ContextInfo>> {
  try {
    return JSON.parse(await fs.promises.readFile(file(), "utf8"));
  } catch {
    return {};
  }
}

export function rememberContext(sessionId: string, info: ContextInfo): Promise<void> {
  if (!SESSION_ID.test(sessionId)) return Promise.resolve();
  const step = async () => {
    const all = await readAll();
    delete all[sessionId];
    all[sessionId] = info;
    const keys = Object.keys(all);
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX_SESSIONS))) delete all[k];
    await fs.promises.mkdir(path.dirname(file()), { recursive: true });
    const tmp = `${file()}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    await fs.promises.writeFile(tmp, JSON.stringify(all));
    await fs.promises.rename(tmp, file());
  };
  const next = chain.then(step, step);
  chain = next.catch(() => {});
  return next;
}

export async function storedContext(sessionId: string): Promise<ContextInfo | null> {
  if (!SESSION_ID.test(sessionId)) return null;
  return (await readAll())[sessionId] ?? null;
}
