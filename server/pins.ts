import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";

// Sessions pinned to the top of the sidebar, kept on this machine so every device agrees.
// data/pins.json: { "<session id>": <when it was pinned, ms> }

const file = () => path.join(config.dataDir, "pins.json");
let cache: Record<string, number> | null = null;

export function pins(): Record<string, number> {
  if (!cache) {
    try {
      const raw = JSON.parse(fs.readFileSync(file(), "utf8")) as unknown;
      cache = {};
      if (raw && typeof raw === "object") {
        for (const [id, at] of Object.entries(raw)) if (typeof at === "number") cache[id] = at;
      }
    } catch {
      cache = {};
    }
  }
  return cache;
}

export function setPinned(sessionId: string, pinned: boolean): void {
  const all = { ...pins() };
  if (pinned) all[sessionId] = all[sessionId] ?? Date.now();
  else delete all[sessionId];
  const tmp = `${file()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(all, null, 2));
  fs.renameSync(tmp, file());
  cache = all;
}
