import { keepSettings } from "./clod-settings.js";
import type { By } from "./home.js";
import { keepBackend } from "./keep-tools.js";

// Keep's part in the person's messages: a door's greeting ticks it as they say it, and, with the
// Ledger on, the agent's HUD says how the day stands (hud.ts; off in Settings › Keep).

const YOU: By = { kind: "you" };

/** Whether the HUD here has the "Today" line. */
export function keepNoteOn(): boolean {
  const k = keepSettings();
  return k.on && k.note && k.shelves.includes("ledger");
}

/**
 * The person's message, against each door's greeting (Settings are per door, off unless set):
 * ticks the doors it opens with, as theirs. Returns the labels it ticked.
 */
export function greetDoors(message: string): string[] {
  const store = keepBackend();
  const k = keepSettings();
  if (!store || !k.on || !k.shelves.includes("ledger") || !message.trim()) return [];
  try {
    return store.greet(message, YOU).map((d) => d.label);
  } catch {
    return [];
  }
}
