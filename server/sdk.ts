import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type * as Sdk from "@anthropic-ai/claude-agent-sdk";
import { chooseSdk, HEALTHY_AFTER_MS, pruneUpdates, readState, repoPackageDir, writeState, type UpdateState } from "./claude-code.js";

// The Agent SDK, loaded once for the whole server. Every file takes the SDK's functions from
// here, never from the package itself, so an update installed from Settings (see
// claude-code.ts) is the one that runs. Types still come from the package: they describe the
// repository's version, which an update only adds to.

const repoDir = repoPackageDir();
const saved = readState();
const choice = chooseSdk(repoDir, saved);

async function load(): Promise<{ sdk: typeof Sdk; dir: string; source: "repo" | "update"; note: string | null }> {
  if (choice.source === "update") {
    try {
      const main = (JSON.parse(fs.readFileSync(path.join(choice.dir, "package.json"), "utf8")) as { main?: string }).main || "sdk.mjs";
      const sdk = (await import(pathToFileURL(path.join(choice.dir, main)).href)) as typeof Sdk;
      writeState(choice.state);
      return { sdk, dir: choice.dir, source: "update", note: choice.state.note };
    } catch (err) {
      const note = `The updated SDK wouldn't load (${err instanceof Error ? err.message : String(err)}), so Resonant uses the repository's version.`;
      console.error(`[resonant] ${note}`);
      writeState({ active: null, starts: 0, healthy: false, note });
    }
  } else if (JSON.stringify(choice.state) !== JSON.stringify(saved)) {
    writeState(choice.state);
  }
  const sdk = (await import("@anthropic-ai/claude-agent-sdk")) as typeof Sdk;
  return { sdk, dir: repoDir, source: "repo", note: readState().note };
}

const loaded = await load();
pruneUpdates(loaded.source === "update" ? readState().active : null);

/** The SDK package folder in use, and where it came from. */
export const sdkInUse = { dir: loaded.dir, repoDir, source: loaded.source };

/** Once Resonant has run for a minute on an update, count it as working. Call after listening. */
export function confirmSdkStart(): void {
  if (loaded.source !== "update") return;
  setTimeout(() => {
    const state: UpdateState = readState();
    if (state.active && !state.healthy) writeState({ ...state, healthy: true });
  }, HEALTHY_AFTER_MS).unref();
}

// Advanced and for tests: run this Claude Code program instead of the SDK's own copy.
const executable = process.env.RESONANT_CLAUDE_PATH?.trim() || undefined;

/** query(), pointed at RESONANT_CLAUDE_PATH when it is set. */
export const query: typeof Sdk.query = (params) =>
  loaded.sdk.query(
    executable
      ? { ...params, options: { mcpServersDelivery: "argv", ...params.options, pathToClaudeCodeExecutable: executable } }
      : params,
  );

export const {
  archiveSession,
  createSdkMcpServer,
  forkSession,
  getSessionInfo,
  getSessionMessages,
  getSubagentMessages,
  listSessions,
  listSubagents,
  renameSession,
  tool,
  unarchiveSession,
} = loaded.sdk;
