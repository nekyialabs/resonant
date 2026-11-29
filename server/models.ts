import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ModelInfo, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { query } from "./sdk.js";
import { extraPlugins } from "./mods.js";
import type { Effort, ModelOption, PermissionMode, SessionSettings } from "./protocol.js";

const EFFORTS: Effort[] = ["low", "medium", "high", "xhigh", "max"];
const FRESH_MS = 30 * 60_000;

let cache: { models: ModelOption[]; at: number } | null = null;
let inflight: Promise<ModelOption[]> | null = null;

export function isEffort(value: unknown): value is Effort {
  return typeof value === "string" && (EFFORTS as string[]).includes(value);
}

const MODES: PermissionMode[] = ["default", "acceptEdits", "plan", "bypassPermissions"];
export function isMode(value: unknown): value is PermissionMode {
  return typeof value === "string" && (MODES as string[]).includes(value);
}

/** Keep only a model name, effort level and permission mode the page could have offered. */
export function cleanSettings(raw: unknown): SessionSettings {
  if (!raw || typeof raw !== "object") return {};
  const { model, effort, mode } = raw as { model?: unknown; effort?: unknown; mode?: unknown };
  const out: SessionSettings = {};
  if (typeof model === "string" && /^[\w.:[\]-]{1,80}$/.test(model)) out.model = model;
  if (isEffort(effort)) out.effort = effort;
  if (isMode(mode)) out.mode = mode;
  return out;
}

export function toModelOptions(list: ModelInfo[]): ModelOption[] {
  return list.map((m) => ({
    value: m.value,
    displayName: m.displayName,
    description: m.description,
    resolvedModel: m.resolvedModel,
    efforts: m.supportsEffort === false ? [] : (m.supportedEffortLevels ?? []).filter(isEffort),
  }));
}

/** Remember a list a running session gave, so the picker doesn't need a separate start. */
export function rememberModels(models: ModelOption[]): void {
  if (models.length) cache = { models, at: Date.now() };
}

/**
 * The models this account can pick. Uses a recent list when there is one; otherwise starts
 * Claude Code briefly (no prompt, nothing saved, no model call) and asks it.
 */
export function listModels(env: Record<string, string | undefined>): Promise<ModelOption[]> {
  if (cache && Date.now() - cache.at < FRESH_MS) return Promise.resolve(cache.models);
  if (!inflight) {
    const stale = cache;
    inflight = askClaudeCode(env)
      .then((models) => (rememberModels(models), models))
      .catch((err) => {
        if (stale) return stale.models;
        throw err;
      })
      .finally(() => (inflight = null));
  }
  return inflight;
}

/** What a session uses when Resonant doesn't choose: the model and effort in the user's settings. */
export function defaultSettings(env: Record<string, string | undefined> = process.env): SessionSettings {
  const dir = env.CLAUDE_CONFIG_DIR || path.join(env.HOME || env.USERPROFILE || os.homedir(), ".claude");
  try {
    const settings = JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")) as { model?: unknown; effortLevel?: unknown };
    return cleanSettings({ model: settings.model, effort: settings.effortLevel });
  } catch {
    return {};
  }
}

async function askClaudeCode(env: Record<string, string | undefined>): Promise<ModelOption[]> {
  let release = () => {};
  const idle: AsyncIterable<SDKUserMessage> = {
    [Symbol.asyncIterator]: () => ({
      next: () => new Promise<IteratorResult<SDKUserMessage>>((resolve) => (release = () => resolve({ value: undefined, done: true }))),
    }),
  };
  const q = query({
    prompt: idle,
    options: {
      cwd: os.homedir(),
      env,
      persistSession: false,
      settingSources: ["user"],
      plugins: extraPlugins(),
      stderr: () => {},
    },
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    const list = await Promise.race([
      q.supportedModels(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Claude Code took too long to list its models")), 30_000);
      }),
    ]);
    return toModelOptions(list);
  } finally {
    clearTimeout(timer);
    release();
    try {
      q.close();
    } catch {
      // already closed
    }
  }
}
