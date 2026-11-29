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

// Before v4, Resonant was called Clod and its settings were CLOD_*. A CLOD_ setting still works
// wherever the RESONANT_ one isn't set, from .env or the shell.
for (const [key, value] of Object.entries(process.env)) {
  if (!key.startsWith("CLOD_") || value === undefined) continue;
  const now = `RESONANT_${key.slice("CLOD_".length)}`;
  if (process.env[now] === undefined) process.env[now] = value;
}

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
  pluginDirs: (process.env.RESONANT_PLUGIN_DIRS || "")
    .split(path.delimiter)
    .map((d) => d.trim())
    .filter(Boolean)
    .map((d) => path.resolve(d)),
  // Draw mods' panes in the side panel. This uses an internal part of the Agent SDK (Claude
  // Code's remote-surface protocol), so it can be switched off: RESONANT_MOD_PANES=off.
  modPanes: !/^(0|off|false|no)$/i.test(process.env.RESONANT_MOD_PANES?.trim() ?? ""),
  // The Preview tab's own address: a second port that serves dev servers and session folders,
  // kept apart from Resonant's so a previewed page can't reach Resonant's page. See server/preview.ts.
  preview: {
    enabled: !/^(0|off|false|no)$/i.test(process.env.RESONANT_PREVIEW?.trim() ?? ""),
    port: num(process.env.RESONANT_PREVIEW_PORT, 3198),
    // The https port tailscale serve gives the preview port.
    httpsPort: num(process.env.RESONANT_PREVIEW_HTTPS_PORT, 8443),
    // Optional: the preview address in full, when it isn't this host on one of those ports.
    publicUrl: (process.env.RESONANT_PREVIEW_URL || "").trim().replace(/\/+$/, ""),
    // Hosts besides this computer that Preview may show, like a LAN address.
    hosts: (process.env.RESONANT_PREVIEW_HOSTS || "")
      .split(/[,\s]+/)
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
    // Ports Preview may show: "1024-65535" by default, or a list like "3000-3999,5173,8080".
    ports: process.env.RESONANT_PREVIEW_PORTS || "1024-65535",
  },
};

fs.mkdirSync(config.dataDir, { recursive: true });
