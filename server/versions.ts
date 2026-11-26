import fs from "node:fs";
import path from "node:path";
import { execFile, execFileSync, spawn } from "node:child_process";
import { createRequire } from "node:module";
import type { Express } from "express";
import { config, ROOT } from "./config.js";
import { requireAuth } from "./auth.js";
import type { ClaudeUpdateJob, VersionInfo } from "./protocol.js";

// What this machine runs, and updating Claude Code from the page.
//
//   GET  /api/versions                 Clod's version, the Claude Code Clod runs, the terminal's
//                                      `claude`, the newest of each, and any update in progress
//   POST /api/versions/update {target} "cli": run `claude update`. "builtin": install the newest
//                                      Agent SDK into Clod and restart it.
//
// Clod runs Claude Code through the Agent SDK, which carries its own copy ("built in"). Your
// terminal and tmux use the `claude` command, which updates on its own schedule. They're
// separate, so the page shows both.

const require = createRequire(import.meta.url);
const SDK = "@anthropic-ai/claude-agent-sdk";
const isWin = process.platform === "win32";

/** The git commit Clod was built from: machines on the same commit run the same Clod. */
function gitCommit(): string | null {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT, encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
}
const COMMIT = gitCommit();
const CLOD_VERSION = (JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as { version: string }).version;

function sdkPackage(): { version: string; claudeCodeVersion?: string } {
  // Read from disk each time, so an update shows before the restart.
  const file = path.join(path.dirname(require.resolve(SDK)), "package.json");
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

/** `claude --version`, or null if there's no claude command on this machine. */
function cliVersion(): Promise<string | null> {
  return new Promise((resolve) => {
    // On Windows, npm installs `claude.cmd`, which only runs through the shell.
    execFile("claude", ["--version"], { timeout: 15_000, shell: isWin, windowsHide: true }, (err, stdout) => {
      if (err) return resolve(null);
      resolve(/\d+\.\d+\.\d+/.exec(stdout)?.[0] ?? null);
    });
  });
}

// The newest releases, from the npm registry, checked at most once an hour.
let latest: { at: number; cli: string | null; sdk: string | null; builtin: string | null } | null = null;
async function latestVersions() {
  if (latest && Date.now() - latest.at < 60 * 60 * 1000) return latest;
  const get = async (pkg: string) => {
    try {
      const r = await fetch(`https://registry.npmjs.org/${pkg}/latest`, { signal: AbortSignal.timeout(8000) });
      return r.ok ? ((await r.json()) as { version?: string; claudeCodeVersion?: string }) : null;
    } catch {
      return null;
    }
  };
  const [cli, sdk] = await Promise.all([get("@anthropic-ai/claude-code"), get(SDK)]);
  latest = { at: Date.now(), cli: cli?.version ?? null, sdk: sdk?.version ?? null, builtin: sdk?.claudeCodeVersion ?? null };
  return latest;
}

let job: ClaudeUpdateJob | null = null;

function run(target: "cli" | "builtin", command: string, args: string[], after?: () => void) {
  job = { target, state: "running", output: `$ ${command} ${args.join(" ")}\n`, startedAt: Date.now() };
  const current = job;
  const child = spawn(command, args, { cwd: ROOT, shell: isWin, windowsHide: true, env: process.env });
  const add = (data: Buffer) => {
    current.output = (current.output + data.toString()).slice(-20_000);
  };
  child.stdout.on("data", add);
  child.stderr.on("data", add);
  const timer = setTimeout(() => child.kill(), 10 * 60 * 1000);
  child.on("error", (err) => {
    clearTimeout(timer);
    current.state = "failed";
    current.output += `\n${err.message}`;
  });
  child.on("close", (code) => {
    clearTimeout(timer);
    if (current.state !== "running") return;
    current.state = code === 0 ? "done" : "failed";
    if (code !== 0) current.output += `\nExited with code ${code}.`;
    if (code === 0) after?.();
  });
}

export function registerVersions(app: Express, opts: { busy: () => boolean; name: () => string }): void {
  app.get("/api/versions", requireAuth, async (_req, res, next) => {
    try {
      const [cli, newest] = await Promise.all([cliVersion(), latestVersions()]);
      const sdk = sdkPackage();
      const info: VersionInfo = {
        name: opts.name(),
        clod: { version: CLOD_VERSION, commit: COMMIT },
        builtin: { version: sdk.claudeCodeVersion ?? null, sdk: sdk.version, latest: newest.builtin, latestSdk: newest.sdk },
        cli: { version: cli, latest: newest.cli },
        // PM2 sets pm_id; without it, nothing would start Clod again after an update.
        canRestart: process.env.pm_id !== undefined,
        busy: opts.busy(),
        job,
      };
      res.json(info);
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/versions/update", requireAuth, async (req, res) => {
    const target = req.body?.target;
    if (job?.state === "running") {
      res.status(409).json({ error: "An update is already running." });
      return;
    }
    if (target === "cli") {
      if (!(await cliVersion())) {
        res.status(404).json({ error: "There's no claude command on this machine to update." });
        return;
      }
      run("cli", "claude", ["update"]);
      res.json({ job });
      return;
    }
    if (target === "builtin") {
      if (opts.busy()) {
        res.status(409).json({ error: "A session is working. Updating restarts Clod, so wait until it finishes." });
        return;
      }
      const restart = process.env.pm_id !== undefined;
      run("builtin", "npm", ["install", `${SDK}@latest`, "--no-audit", "--no-fund"], () => {
        if (!job) return;
        if (restart) {
          job.output += "\nRestarting Clod…";
          // PM2 starts it again within a few seconds; the page reconnects by itself.
          setTimeout(() => process.exit(0), 1500).unref();
        } else {
          job.output += "\nInstalled. Restart Clod to use it.";
        }
      });
      res.json({ job });
      return;
    }
    res.status(400).json({ error: "target must be cli or builtin" });
  });
}

export const clodCommit = () => COMMIT;
export { config };
