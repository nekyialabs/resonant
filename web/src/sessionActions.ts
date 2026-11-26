import { useEffect } from "react";
import type { PaletteAction } from "./components/CommandPalette";

// Palette actions only the open session knows how to do (its pickers, its Mods section).
// The session registers them here and the palette reads them when it opens.

let current: PaletteAction[] = [];

export const sessionActions = () => current;

/** Registers `actions` while the calling session is on screen. */
export function useSessionActions(actions: PaletteAction[]) {
  current = actions;
  useEffect(
    () => () => {
      if (current === actions) current = [];
    },
    [actions],
  );
}
