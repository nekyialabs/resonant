import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { sessionEnv } from "./runner.js";
import { findClaudeBinary } from "./claude-code.js";
import { sdkInUse } from "./sdk.js";

// Claude Code's own command line, for the jobs it does better than Resonant could by hand:
// `claude mcp add-json/remove` and `claude plugin install/enable/...` write Claude Code's
// config files with its own locking and checks.
//
// Resonant uses the copy built into the Agent SDK (the same Claude Code its sessions run), not
// the terminal's `claude`, so the two never disagree about the file format.

const require = createRequire(import.meta.url);

/** The Claude Code binary the Agent SDK ships for this computer, found the way the SDK finds it. */
export function claudeBinary(): string {
  // The SDK Resonant runs now, which may be an update from Settings › Claude Code.
  const inUse = findClaudeBinary(sdkInUse.dir);
  if (inUse && !inUse.endsWith(".js")) return inUse;
  const exe = process.platform === "win32" ? ".exe" : "";
  const arch = process.arch;
  const names =
    process.platform === "linux"
      ? [`linux-${arch}`, `linux-${arch}-musl`]
      : process.platform === "android"
        ? [`linux-${arch}-android`]
        : [`${process.platform}-${arch}`];
  for (const n of names) {
    try {
      const file = require.resolve(`@anthropic-ai/claude-agent-sdk-${n}/claude${exe}`);
      if (fs.existsSync(file)) return file;
    } catch {
      // not installed for this platform
    }
  }
  throw new Error("Couldn't find the Claude Code that comes with the Agent SDK. Run npm install in Resonant's folder.");
}

export interface CliResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Run Claude Code's command line and wait for it. Never through a shell: arguments go as they are. */
export function runClaude(args: string[], opts: { cwd?: string; input?: string; timeoutMs?: number } = {}): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    let bin: string;
    try {
      bin = claudeBinary();
    } catch (err) {
      return reject(err);
    }
    const child = spawn(bin, args, {
      cwd: opts.cwd ?? os.homedir(),
      env: sessionEnv() as NodeJS.ProcessEnv,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout = (stdout + d.toString()).slice(-30_000_000)));
    child.stderr.on("data", (d: Buffer) => (stderr = (stderr + d.toString()).slice(-20_000)));
    const timer = setTimeout(() => child.kill(), opts.timeoutMs ?? 120_000);
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    child.stdin.end(opts.input ?? "");
  });
}

/** The last JSON object a `--json` command printed, or null. */
export function lastJson(stdout: string): Record<string, unknown> | null {
  const lines = stdout.trim().split(/\r?\n/).reverse();
  for (const line of lines) {
    const t = line.trim();
    if (!t.startsWith("{")) continue;
    try {
      return JSON.parse(t) as Record<string, unknown>;
    } catch {
      // not this line
    }
  }
  return null;
}

/** A whole-output JSON value (`plugin list --json` prints an array over many lines). */
export function wholeJson<T>(stdout: string): T | null {
  const start = stdout.search(/[[{]/);
  if (start < 0) return null;
  try {
    return JSON.parse(stdout.slice(start)) as T;
  } catch {
    return null;
  }
}

/** What went wrong, in Claude Code's words, without its ANSI colours. */
export function cliError(r: CliResult, fallback: string): string {
  const json = lastJson(r.stdout);
  const fromJson = json && typeof json.message === "string" ? json.message : json && typeof json.error === "string" ? json.error : "";
  const text = (fromJson || r.stderr || r.stdout).replace(/\x1b\[[0-9;]*m/g, "").trim();
  return text.split(/\r?\n/).filter(Boolean).slice(-4).join(" ") || fallback;
}

/** Claude Code's config folder: CLAUDE_CONFIG_DIR, else ~/.claude. */
export function claudeDir(): string {
  return process.env.CLAUDE_CONFIG_DIR ? path.resolve(process.env.CLAUDE_CONFIG_DIR) : path.join(os.homedir(), ".claude");
}
