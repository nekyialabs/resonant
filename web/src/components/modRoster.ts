import type { ModPane, ModPanes } from "../../../server/protocol";

/** The pane a mod just opened or asked to bring forward, if any. */
export function broughtForward(before: ModPanes, after: ModPanes): string | null {
  if (after.focusId && after.focusId !== before.focusId) return after.focusId;
  if (after.shownId && after.shownId !== before.shownId) return after.shownId;
  return null;
}

/** Where a pane stands: in the side panel's Mods section, as a dialog over the composer, or as a widget card. */
export type PaneShape = "dock" | "inline" | "widget";

/**
 * A pane's place: the person's own move if they made one, else what its open asked for.
 * rows asks to be seated inline, sized to its content; widget asks to start small.
 */
export function shapeOf(pane: ModPane, chosen: Readonly<Record<string, PaneShape>>): PaneShape {
  return chosen[pane.id] ?? (pane.widget ? "widget" : pane.rows ? "inline" : "dock");
}

/** Where a widget goes back to when the person expands it. */
export function expandedShape(pane: ModPane): PaneShape {
  return pane.rows ? "inline" : "dock";
}

/** Rows placed after messages the page doesn't hold are left out; the rest keep their order. */
export function placedShown<T extends { afterUuid: string | null }>(
  rows: T[],
  anchorOf: (uuid: string) => string | undefined,
): (T & { anchor: string | null })[] {
  const out: (T & { anchor: string | null })[] = [];
  for (const r of rows) {
    if (r.afterUuid === null) out.push({ ...r, anchor: null });
    else {
      // "" : the message left nothing on show before it, so the row opens the conversation.
      const anchor = anchorOf(r.afterUuid);
      if (anchor !== undefined) out.push({ ...r, anchor: anchor || null });
    }
  }
  return out;
}
