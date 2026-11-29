import fs from "node:fs";
import path from "node:path";

// Resonant 4 is a different app from Resonant 3, not an upgrade in place. Someone who pulls 4
// into a folder that ran 3 still has 3's settings and database there (git ignores them, so they
// stay). Starting 4 on top would look like the old companion lost everything, so it stops instead.

/** The Resonant 3 files in this install, if any: its settings file and its database. */
export function v3Leftovers(root: string, dataDir: string): string[] {
  const candidates = [path.join(root, "resonant.yaml"), path.join(root, "config", "resonant.yaml"), path.join(dataDir, "resonant.db")];
  return candidates.filter((f) => fs.existsSync(f));
}

export function v3Message(found: string[]): string {
  return [
    "This folder holds a Resonant 3 install:",
    ...found.map((f) => `  ${f}`),
    "Resonant 4 is a new app, not an upgrade in place (see the README, \"Resonant 4 is a new system\").",
    "To keep using Resonant 3: git checkout v3, then npm install and npm run build.",
    "To start Resonant 4 here, first move those files somewhere else (they are your Resonant 3 data: keep a copy).",
  ].join("\n");
}
