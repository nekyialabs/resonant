import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The project root is two levels up from dist/server (built) or one up from server/ (tsx).
const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = fs.existsSync(path.join(here, "..", "package.json"))
  ? path.resolve(here, "..")
  : path.resolve(here, "..", "..");

const envFile = path.join(ROOT, ".env");
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

function num(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export const config = {
  host: process.env.HOST || "127.0.0.1",
  port: num(process.env.PORT, 3199),
  password: process.env.APP_PASSWORD || "",
  dataDir: path.resolve(ROOT, process.env.DATA_DIR || "data"),
  webDir: path.join(ROOT, "dist", "web"),
  // A session file written to within this many minutes, by something other than
  // this server, is treated as possibly still open in a terminal.
  liveWindowMinutes: num(process.env.LIVE_WINDOW_MINUTES, 5),
  // Close a resumed session's Claude Code process after this long with no activity.
  idleCloseMinutes: num(process.env.IDLE_CLOSE_MINUTES, 30),
  sessionDays: 7,
  // Extra plugin or mod folders for every session (Claude Code's installed ones load anyway).
  pluginDirs: (process.env.CLOD_PLUGIN_DIRS || "")
    .split(path.delimiter)
    .map((d) => d.trim())
    .filter(Boolean)
    .map((d) => path.resolve(d)),
  // Draw mods' panes in the side panel. This uses an internal part of the Agent SDK (Claude
  // Code's remote-surface protocol), so it can be switched off: CLOD_MOD_PANES=off.
  modPanes: !/^(0|off|false|no)$/i.test(process.env.CLOD_MOD_PANES?.trim() ?? ""),
};

fs.mkdirSync(config.dataDir, { recursive: true });
