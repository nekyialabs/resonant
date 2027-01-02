import fs from "node:fs";
import path from "node:path";
import { execFile, execFileSync, spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import type { Express } from "express";
import { config, ROOT } from "./config.js";
import { requireAuth } from "./auth.js";
import {
  compareVersions,
  findClaudeBinary,
  missingStrings,
  packageVersion,
  readState,
  SDK,
  SURFACE_REQUESTS,
  updateDir,
  updatePackageDir,
  writeState,
} from "./claude-code.js";
import { sdkInUse } from "./sdk.js";
import type { ClaudeUpdateJob, VersionInfo } from "./protocol.js";

// What this machine runs, and updating Claude Code from the page.
//
//   GET  /api/versions                 Resonant's version, the Claude Code Resonant runs, the terminal's
//                                      `claude`, the newest of each, and any update in progress
//   POST /api/versions/update {target} "cli": run `claude update`. "builtin": install the newest
//                                      Agent SDK beside Resonant, check it, and restart Resonant on it.
//                                      {force: true} installs it even if mod panes would break.
//                                      "repo": go back to the SDK the repository names.
//
// Resonant runs Claude Code through the Agent SDK, which carries its own copy ("built in"). Your
// terminal and tmux use the `claude` command, which updates on its own schedule. They're
// separate, so the page shows both.
//
// The built-in update never touches package.json or node_modules: see claude-code.ts.

const isWin = process.platform === "win32";

/** The git commit Resonant was built from: machines on the same commit run the same Resonant. */
function gitCommit(): string | null {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT, encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
}
const COMMIT = gitCommit();
const RESONANT_VERSION = (JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as { version: string }).version;

/** "4.0.1 (64791bf)": the Resonant running here, for the space tool. */
export const resonantVersion = (): string => `${RESONANT_VERSION}${COMMIT ? ` (${COMMIT})` : ""}`;

function sdkPackage(): { version: string; claudeCodeVersion?: string } {
  return packageVersion(sdkInUse.dir) ?? { version: "unknown" };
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

function run(target: ClaudeUpdateJob["target"], command: string, args: string[], after?: () => void | Promise<void>, cwd = ROOT) {
  job = { target, state: "running", output: `$ ${command} ${args.join(" ")}\n`, startedAt: Date.now() };
  const current = job;
  const child = spawn(command, args, { cwd, shell: isWin, windowsHide: true, env: process.env });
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
    if (code !== 0) {
      current.state = "failed";
      current.output += `\nExited with code ${code}.`;
      return;
    }
    Promise.resolve(after?.())
      .then(() => {
        if (current.state === "running") current.state = "done";
      })
      .catch((err: Error) => {
        current.state = "failed";
        current.output += `\n${err.message}`;
      });
  });
}

/** Restart under PM2 so the new SDK loads, or say to restart by hand. */
function restartOrSay(current: ClaudeUpdateJob, restart: boolean, done: string): void {
  if (restart) {
    current.output += "\nRestarting Resonant…";
    current.state = "done";
    // PM2 starts it again within a few seconds; the page reconnects by itself.
    setTimeout(() => process.exit(0), 1500).unref();
  } else {
    current.output += `\n${done} Restart Resonant to use it.`;
  }
}

/** A child Node process loads the new SDK and finds the functions Resonant calls. */
function checkLoads(pkgDir: string): Promise<void> {
  const main = (packageVersion(pkgDir) as { main?: string } | null)?.main || "sdk.mjs";
  const url = pathToFileURL(path.join(pkgDir, main)).href;
  const names = ["query", "forkSession", "listSessions", "getSessionMessages", "getSessionInfo", "getSubagentMessages", "listSubagents", "archiveSession", "unarchiveSession", "createSdkMcpServer", "tool"];
  const script = `const m = await import(${JSON.stringify(url)}); const gone = ${JSON.stringify(names)}.filter((n) => typeof m[n] !== "function"); if (gone.length) { console.error("Missing: " + gone.join(", ")); process.exit(1); }`;
  return new Promise((resolve, reject) => {
    execFile(process.execPath, ["--input-type=module", "-e", script], { timeout: 60_000, windowsHide: true }, (err, _out, stderr) =>
      err ? reject(new Error(`The new SDK doesn't load in Resonant: ${stderr.trim() || err.message}`)) : resolve(),
    );
  });
}

/** The new Claude Code program starts and says its version. */
function checkRuns(binary: string): Promise<string> {
  const js = binary.endsWith(".js");
  return new Promise((resolve, reject) => {
    execFile(js ? process.execPath : binary, js ? [binary, "--version"] : ["--version"], { timeout: 60_000, windowsHide: true }, (err, stdout) => {
      const v = /\d+\.\d+\.\d+/.exec(stdout)?.[0];
      if (err || !v) reject(new Error(`The new Claude Code doesn't start: ${err?.message ?? stdout.trim()}`));
      else resolve(v);
    });
  });
}

export function registerVersions(app: Express, opts: { busy: () => boolean; name: () => string }): void {
  app.get("/api/versions", requireAuth, async (_req, res, next) => {
    try {
      const [cli, newest] = await Promise.all([cliVersion(), latestVersions()]);
      const sdk = sdkPackage();
      const info: VersionInfo = {
        name: opts.name(),
        clod: { version: RESONANT_VERSION, commit: COMMIT },
        builtin: {
          version: sdk.claudeCodeVersion ?? null,
          sdk: sdk.version,
          latest: newest.builtin,
          latestSdk: newest.sdk,
          source: sdkInUse.source,
          repo: packageVersion(sdkInUse.repoDir)?.claudeCodeVersion ?? null,
          note: readState().note,
        },
        cli: { version: cli, latest: newest.cli },
        // PM2 sets pm_id; without it, nothing would start Resonant again after an update.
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
    const restart = process.env.pm_id !== undefined;
    if (target === "builtin") {
      if (opts.busy()) {
        res.status(409).json({ error: "A session is working. Updating restarts Resonant, so wait until it finishes." });
        return;
      }
      const newest = (await latestVersions()).sdk;
      if (!newest) {
        res.status(502).json({ error: "Couldn't reach the npm registry to find the newest version." });
        return;
      }
      // It becomes a folder name and an npm argument (through a shell on Windows): only a plain version.
      if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/.test(newest)) {
        res.status(502).json({ error: `The npm registry named a version Resonant won't use (${newest.slice(0, 40)}).` });
        return;
      }
      if (compareVersions(newest, sdkPackage().version) <= 0) {
        res.status(409).json({ error: "Resonant already runs the newest Claude Code." });
        return;
      }
      const force = req.body?.force === true;
      const dir = updateDir(newest);
      // Its own small npm project under data/, so the repository's package files never change.
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "clod-claude-code", private: true }, null, 2) + "\n");
      const version = newest;
      const install = async () => {
        const current = job!;
        const pkg = updatePackageDir(version);
        current.output += "\nChecking the new version…";
        await checkLoads(pkg);
        const binary = findClaudeBinary(pkg);
        if (!binary) throw new Error("The new SDK has no Claude Code for this computer. Kept the current one.");
        const cc = await checkRuns(binary);
        current.output += `\nClaude Code ${cc} starts.`;
        if (config.modPanes) {
          const missing = await missingStrings(binary, SURFACE_REQUESTS);
          if (missing.length && !force) {
            current.modPanesAtRisk = missing;
            throw new Error(
              `Claude Code ${cc} no longer has parts mod panes use (${missing.join(", ")}). Kept the current version. Update anyway to install it, and mod panes may stop working.`,
            );
          }
          current.output += missing.length ? `\nMod panes may not work with it (${missing.join(", ")}).` : "\nMod panes should keep working.";
        }
        writeState({ active: version, starts: 0, healthy: false, note: null });
        restartOrSay(current, restart, "Installed.");
      };
      run(
        "builtin",
        "npm",
        ["install", `${SDK}@${version}`, "--no-audit", "--no-fund", "--no-package-lock"],
        () =>
          install().catch((err) => {
            // Nothing half-installed stays behind; Resonant keeps what it runs.
            fs.rm(dir, { recursive: true, force: true }, () => {});
            throw err;
          }),
        dir,
      );
      res.json({ job });
      return;
    }
    if (target === "repo") {
      const state = readState();
      if (!state.active && sdkInUse.source === "repo") {
        res.status(409).json({ error: "Resonant already runs the repository's version." });
        return;
      }
      if (opts.busy()) {
        res.status(409).json({ error: "A session is working. Going back restarts Resonant, so wait until it finishes." });
        return;
      }
      writeState({ active: null, starts: 0, healthy: false, note: null });
      job = { target: "repo", state: "running", output: "Going back to the repository's version.", startedAt: Date.now() };
      restartOrSay(job, restart, "Done.");
      if (!restart) job.state = "done";
      res.json({ job });
      return;
    }
    res.status(400).json({ error: "target must be cli, builtin or repo" });
  });
}

export const clodCommit = () => COMMIT;
export { config };

/** Resonant's own version and commit, and the Agent SDK it runs Claude Code through (Diagnostics). */
export const runningVersions = () => ({ clod: { version: RESONANT_VERSION, commit: COMMIT }, sdk: sdkPackage() });
