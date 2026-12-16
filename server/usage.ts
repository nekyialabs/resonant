import fs from "node:fs";
import { findTranscript, listTranscripts, subagentFiles, type TranscriptFile } from "./transcripts.js";
import { transcriptEvents } from "./transcript-events.js";

// Token and cost totals for a session, read from its transcript.
// Every assistant message in a transcript carries the API's `usage` object.
// One message can span several lines (one per content block), all with the same
// message id, so each id is counted once.
//
// The cost is an estimate at Anthropic's published API list prices. On a Claude
// subscription (Pro/Max) nothing is billed per token; the figure then shows what
// the same work would cost on the API.

export interface Price {
  /** US dollars per million tokens. */
  input: number;
  output: number;
  cacheRead: number;
}

// Checked against the pricing in the Claude API reference, November 2026.
// Cache writes are priced from `input`: 1.25x for the 5-minute cache, 2x for 1 hour.
// The first prefix that matches wins, so longer prefixes come first.
const PRICES: [prefix: string, price: Price][] = [
  ["claude-fable-5-2", { input: 8, output: 40, cacheRead: 0.2 }],
  ["claude-mythos-5-2", { input: 8, output: 40, cacheRead: 0.2 }],
  ["claude-fable-5-1", { input: 10, output: 50, cacheRead: 0.25 }],
  ["claude-mythos-5-1", { input: 10, output: 50, cacheRead: 0.25 }],
  ["claude-fable-5", { input: 10, output: 50, cacheRead: 1 }],
  ["claude-mythos-5", { input: 10, output: 50, cacheRead: 1 }],
  ["claude-opus-5-5", { input: 4, output: 20, cacheRead: 0.2 }],
  ["claude-opus-5", { input: 5, output: 25, cacheRead: 0.5 }],
  ["claude-opus-4-8", { input: 5, output: 25, cacheRead: 0.5 }],
  ["claude-opus-4-7", { input: 5, output: 25, cacheRead: 0.5 }],
  ["claude-opus-4-6", { input: 5, output: 25, cacheRead: 0.5 }],
  ["claude-opus-4-5", { input: 5, output: 25, cacheRead: 0.5 }],
  ["claude-opus-4", { input: 15, output: 75, cacheRead: 1.5 }],
  ["claude-sonnet-5-5", { input: 2, output: 10, cacheRead: 0.1 }],
  ["claude-sonnet-5", { input: 2, output: 10, cacheRead: 0.2 }],
  ["claude-sonnet-4", { input: 3, output: 15, cacheRead: 0.3 }],
  ["claude-3-7-sonnet", { input: 3, output: 15, cacheRead: 0.3 }],
  ["claude-haiku-5-5", { input: 0.1, output: 0.5, cacheRead: 0.01 }],
  ["claude-haiku-4-5", { input: 1, output: 5, cacheRead: 0.1 }],
  ["claude-3-5-haiku", { input: 0.8, output: 4, cacheRead: 0.08 }],
];

/** Claude Haiku 5.5 costs more once a prompt passes 100K tokens. */
const HAIKU_5_5_LONG: Price = { input: 0.5, output: 2.5, cacheRead: 0.05 };

export function normalizeModel(model: string): string {
  return model
    .toLowerCase()
    .replace(/\[.*?\]$/, "") // "claude-opus-5-5[1m]"
    .replace(/^(us|eu|apac|global)\.anthropic\./, "") // Bedrock ids
    .replace(/^anthropic\./, "")
    .replace(/@.*$/, "") // Vertex "@20251101"
    .replace(/-v\d+(:\d+)?$/, "");
}

export function priceFor(model: string, promptTokens = 0): Price | null {
  const id = normalizeModel(model);
  if (id.startsWith("claude-haiku-5-5") && promptTokens > 100_000) return HAIKU_5_5_LONG;
  for (const [prefix, price] of PRICES) {
    if (id === prefix || id.startsWith(prefix + "-")) return price;
  }
  return null;
}

export interface TokenCounts {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
}

export interface UsageTotals extends TokenCounts {
  /** Estimated US dollars; leaves out messages from models with no known price. */
  costUsd: number;
  /** Assistant API calls counted. */
  messages: number;
}

export interface UsageSummary extends UsageTotals {
  byModel: Record<string, UsageTotals>;
  /** Models seen with no price in the table, so not in costUsd. */
  unpricedModels: string[];
  /** Totals for subagent transcripts, already included in the session totals. */
  subagents: UsageTotals | null;
  /** Time of the last assistant message counted, ms since epoch. */
  lastAt: number | null;
}

const emptyTotals = (): UsageTotals => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite5m: 0,
  cacheWrite1h: 0,
  costUsd: 0,
  messages: 0,
});

function n(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

/** Reads the token counts from one API `usage` object. */
export function tokensFromUsage(usage: any): TokenCounts {
  const cacheWriteTotal = n(usage?.cache_creation_input_tokens);
  const split = usage?.cache_creation;
  let cacheWrite5m = n(split?.ephemeral_5m_input_tokens);
  const cacheWrite1h = n(split?.ephemeral_1h_input_tokens);
  // Older transcripts have only the total, which was always the 5-minute cache.
  if (cacheWrite5m + cacheWrite1h === 0) cacheWrite5m = cacheWriteTotal;
  return {
    input: n(usage?.input_tokens),
    output: n(usage?.output_tokens),
    cacheRead: n(usage?.cache_read_input_tokens),
    cacheWrite5m,
    cacheWrite1h,
  };
}

/** Dollar cost of one API call. Fast mode doubles the price. Null when the model has no known price. */
export function costOf(model: string, tokens: TokenCounts, speed?: string): number | null {
  const prompt = tokens.input + tokens.cacheRead + tokens.cacheWrite5m + tokens.cacheWrite1h;
  const price = priceFor(model, prompt);
  if (!price) return null;
  const dollars =
    (tokens.input * price.input +
      tokens.output * price.output +
      tokens.cacheRead * price.cacheRead +
      tokens.cacheWrite5m * price.input * 1.25 +
      tokens.cacheWrite1h * price.input * 2) /
    1_000_000;
  return speed === "fast" ? dollars * 2 : dollars;
}

function add(into: UsageTotals, tokens: TokenCounts, cost: number | null): void {
  into.input += tokens.input;
  into.output += tokens.output;
  into.cacheRead += tokens.cacheRead;
  into.cacheWrite5m += tokens.cacheWrite5m;
  into.cacheWrite1h += tokens.cacheWrite1h;
  into.costUsd += cost ?? 0;
  into.messages += 1;
}

/**
 * Collects usage from transcript lines. Feed it every line of a session's files
 * (main transcript and subagents), then call `summary()`.
 */
export class UsageCollector {
  private readonly seen = new Map<string, { model: string; tokens: TokenCounts; speed?: string; at: number; sub: boolean }>();
  private anonymous = 0;

  add(entry: any, fromSubagent = false): void {
    if (entry?.type !== "assistant") return;
    const message = entry.message;
    const usage = message?.usage;
    const model = typeof message?.model === "string" ? message.model : null;
    if (!usage || !model || model === "<synthetic>") return;
    // Lines for the same API call repeat the same usage; the last one is final.
    const key = typeof message.id === "string" ? message.id : `anon-${this.anonymous++}`;
    const at = Date.parse(entry.timestamp ?? "") || 0;
    this.seen.set(key, { model, tokens: tokensFromUsage(usage), speed: usage.speed, at, sub: fromSubagent });
  }

  summary(): UsageSummary {
    const total = emptyTotals();
    const byModel: Record<string, UsageTotals> = {};
    const unpriced = new Set<string>();
    let subagents: UsageTotals | null = null;
    let lastAt = 0;
    for (const { model, tokens, speed, at, sub } of this.seen.values()) {
      const cost = costOf(model, tokens, speed);
      const id = normalizeModel(model);
      if (cost === null) unpriced.add(id);
      add(total, tokens, cost);
      add((byModel[id] ??= emptyTotals()), tokens, cost);
      if (sub) add((subagents ??= emptyTotals()), tokens, cost);
      if (at > lastAt) lastAt = at;
    }
    return { ...total, byModel, unpricedModels: [...unpriced].sort(), subagents, lastAt: lastAt || null };
  }
}

// Each file's API calls, kept with how far the file has been read (transcript-events.ts), so a
// working session's usage costs only its new lines. Only assistant lines carry usage.
type UsageLine = { key: string | null; model: string; usage: any; at: string | undefined };
const usageLines = transcriptEvents<UsageLine>({
  context: () => undefined,
  mayMatch: (line) => line.includes('"usage"') && line.includes('"assistant"'),
  extract: (entry, push) => {
    if (entry?.type !== "assistant") return;
    const message = entry.message;
    const model = typeof message?.model === "string" ? message.model : null;
    if (!message?.usage || !model) return;
    push({ key: typeof message.id === "string" ? message.id : null, model, usage: message.usage, at: entry.timestamp });
  },
  maxFiles: 3000,
});

// Transcripts only grow, so a summary stays good while the files keep their size.
const cache = new Map<string, { stamp: string; summary: UsageSummary }>();

async function summarizeTranscript(transcript: TranscriptFile): Promise<UsageSummary> {
  const subs = await subagentFiles(transcript);
  const sizes = await Promise.all(subs.map((f) => fs.promises.stat(f).then((s) => s.size, () => 0)));
  const stamp = `${transcript.size}:${subs.length}:${sizes.reduce((a, b) => a + b, 0)}`;
  const hit = cache.get(transcript.file);
  if (hit && hit.stamp === stamp) return hit.summary;

  const collector = new UsageCollector();
  const feed = (lines: UsageLine[], sub: boolean) => {
    for (const l of lines) collector.add({ type: "assistant", timestamp: l.at, message: { id: l.key ?? undefined, model: l.model, usage: l.usage } }, sub);
  };
  feed(await usageLines(transcript.file), false);
  for (const file of subs) feed(await usageLines(file), true);
  const summary = collector.summary();
  cache.set(transcript.file, { stamp, summary });
  return summary;
}

export async function sessionUsage(sessionId: string): Promise<UsageSummary | null> {
  const transcript = await findTranscript(sessionId);
  return transcript ? summarizeTranscript(transcript) : null;
}

export interface UsageOverview {
  /** Only sessions changed at or after this time are counted (ms since epoch). */
  since: number;
  total: UsageTotals;
  sessions: { sessionId: string; project: string; usage: UsageTotals }[];
}

/** Totals across every session changed since `since`, biggest cost first. */
export async function usageOverview(since: number): Promise<UsageOverview> {
  const transcripts = (await listTranscripts()).filter((t) => t.mtimeMs >= since);
  const total = emptyTotals();
  const sessions: UsageOverview["sessions"] = [];
  for (const transcript of transcripts) {
    const s = await summarizeTranscript(transcript);
    if (s.messages === 0) continue;
    const { byModel: _m, unpricedModels: _u, subagents: _s, lastAt: _l, ...usage } = s;
    sessions.push({ sessionId: transcript.sessionId, project: transcript.project, usage });
    total.input += usage.input;
    total.output += usage.output;
    total.cacheRead += usage.cacheRead;
    total.cacheWrite5m += usage.cacheWrite5m;
    total.cacheWrite1h += usage.cacheWrite1h;
    total.costUsd += usage.costUsd;
    total.messages += usage.messages;
  }
  sessions.sort((a, b) => b.usage.costUsd - a.usage.costUsd);
  return { since, total, sessions };
}
