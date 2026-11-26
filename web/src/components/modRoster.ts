import type { ModPanes } from "../../../server/protocol";

/** The pane a mod just opened or asked to bring forward, if any. */
export function broughtForward(before: ModPanes, after: ModPanes): string | null {
  if (after.focusId && after.focusId !== before.focusId) return after.focusId;
  if (after.shownId && after.shownId !== before.shownId) return after.shownId;
  return null;
}
