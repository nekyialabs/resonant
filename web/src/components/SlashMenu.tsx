import { useEffect, useId, useMemo, useState, type KeyboardEvent } from "react";
import { Puzzle, SquareSlash } from "lucide-react";
import type { SlashCommandInfo } from "../../../server/protocol";

// The "/" menu above the composer. Typing "/" at the start of the message opens it, filled
// from the session's own command list (Claude Code's, skills, and commands plugins or mods
// registered). Arrows move, Tab completes, Enter runs a command that takes no arguments or
// completes one that does, Escape closes.
//
// Usage:
//   const slash = useSlashMenu(text, commands);
//   <SlashMenu menu={slash} loading={commands === null} onPick={(c, run) => ...} />
//   <textarea {...slash.inputProps} onKeyDown={(e) => { if (slash.handleKey(e, onPick)) return; ... }} />

export type PickHandler = (command: SlashCommandInfo, run: boolean) => void;

export interface SlashMenuState {
  open: boolean;
  /** Matching commands, grouped in display order. */
  items: SlashCommandInfo[];
  active: number;
  setActive: (i: number) => void;
  close: () => void;
  listId: string;
  optionId: (i: number) => string;
  /** Combobox attributes for the textarea. */
  inputProps: {
    role: "combobox";
    "aria-autocomplete": "list";
    "aria-expanded": boolean;
    "aria-controls": string | undefined;
    "aria-activedescendant": string | undefined;
  };
  /** Call first in the textarea's onKeyDown. Returns true when the menu used the key. */
  handleKey: (e: KeyboardEvent, onPick: PickHandler) => boolean;
}

/** The query while the message is still just "/name", with nothing after it. */
function slashQuery(text: string): string | null {
  const m = /^\/(\S*)$/.exec(text);
  return m ? m[1].toLowerCase() : null;
}

function group(c: SlashCommandInfo): number {
  if (c.plugin) return 0; // mods and plugins first: the reason this menu exists
  if (!c.builtin) return 1; // skills, user and project commands
  return 2; // Claude Code's own
}

export const GROUP_LABEL = ["Mods and plugins", "Skills and your commands", "Claude Code"];

function rank(c: SlashCommandInfo, q: string): number {
  if (!q) return 0;
  const name = c.name.toLowerCase();
  if (name === q) return 0;
  if (name.startsWith(q)) return 1;
  if (c.aliases?.some((a) => a.toLowerCase().startsWith(q))) return 2;
  if (name.includes(q)) return 3;
  if (c.description.toLowerCase().includes(q)) return 4;
  return -1;
}

export function useSlashMenu(text: string, commands: SlashCommandInfo[] | null): SlashMenuState {
  const listId = useId();
  const q = slashQuery(text);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [active, setActive] = useState(0);

  const items = useMemo(() => {
    if (q === null || !commands) return [];
    // Rows can share a name; Claude Code runs the builtin one, so show that one only.
    const seen = new Map<string, SlashCommandInfo>();
    for (const c of commands) {
      if (c.name.startsWith("__")) continue; // Claude Code's hidden internal commands
      const prev = seen.get(c.name);
      if (!prev || (c.builtin && !prev.builtin)) seen.set(c.name, c);
    }
    return [...seen.values()]
      .map((c) => ({ c, r: rank(c, q) }))
      .filter((x) => x.r >= 0)
      .sort((a, b) => group(a.c) - group(b.c) || a.r - b.r || a.c.name.localeCompare(b.c.name))
      .map((x) => x.c);
  }, [q, commands]);

  // A new query starts at the top; leaving "/" mode forgets an Escape.
  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    if (q === null) setDismissed(null);
  }, [q]);

  const open = q !== null && dismissed !== text;
  const optionId = (i: number) => `${listId}-opt-${i}`;
  const current = open && items.length ? Math.min(active, items.length - 1) : -1;

  return {
    open,
    items,
    active: current,
    setActive,
    close: () => setDismissed(text),
    listId,
    optionId,
    inputProps: {
      role: "combobox",
      "aria-autocomplete": "list",
      "aria-expanded": open,
      "aria-controls": open ? listId : undefined,
      "aria-activedescendant": current >= 0 ? optionId(current) : undefined,
    },
    handleKey(e, onPick) {
      if (!open || e.nativeEvent.isComposing) return false;
      const n = items.length;
      switch (e.key) {
        case "Escape":
          e.preventDefault();
          setDismissed(text);
          return true;
        case "ArrowDown":
          if (!n) return false;
          e.preventDefault();
          setActive((current + 1) % n);
          return true;
        case "ArrowUp":
          if (!n) return false;
          e.preventDefault();
          setActive((current - 1 + n) % n);
          return true;
        case "Tab":
          if (!n || e.shiftKey) return false;
          e.preventDefault();
          onPick(items[current], false);
          return true;
        case "Enter":
          if (!n || e.shiftKey) return false;
          e.preventDefault();
          onPick(items[current], !items[current].argumentHint);
          return true;
      }
      return false;
    },
  };
}

interface Props {
  menu: SlashMenuState;
  /** The command list hasn't arrived yet. */
  loading: boolean;
  onPick: PickHandler;
}

export function SlashMenu({ menu, loading, onPick }: Props) {
  useEffect(() => {
    if (menu.active < 0) return;
    document.getElementById(menu.optionId(menu.active))?.scrollIntoView({ block: "nearest" });
    // optionId is derived from a stable id, so it isn't a real dependency.
  }, [menu.active, menu.open]);

  if (!menu.open) return null;
  let lastGroup = -1;
  return (
    <div className="slash-menu">
      {menu.items.length === 0 ? (
        <p className="slash-empty">{loading ? "Loading commands…" : "No matching commands"}</p>
      ) : (
        <div id={menu.listId} role="listbox" aria-label="Commands" className="slash-list">
          {menu.items.map((c, i) => {
            const g = group(c);
            const heading = g !== lastGroup ? GROUP_LABEL[g] : null;
            lastGroup = g;
            return (
              <div key={`${c.plugin ?? ""}/${c.name}`} role="presentation">
                {heading && (
                  <div className="slash-group" role="presentation">
                    {heading}
                  </div>
                )}
                <div
                  id={menu.optionId(i)}
                  role="option"
                  aria-selected={i === menu.active}
                  className="slash-row"
                  onMouseEnter={() => menu.setActive(i)}
                  // Keep focus in the composer.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => onPick(c, false)}
                >
                  {c.plugin ? (
                    <Puzzle size={16} strokeWidth={1.75} aria-hidden="true" className="slash-ic mod" />
                  ) : (
                    <SquareSlash size={16} strokeWidth={1.75} aria-hidden="true" className="slash-ic" />
                  )}
                  <span className="slash-name">
                    /{c.name}
                    {c.argumentHint && <span className="slash-hint"> {c.argumentHint}</span>}
                  </span>
                  <span className="slash-desc">{c.description}</span>
                  {c.plugin && <span className="slash-plugin">{c.plugin}</span>}
                </div>
              </div>
            );
          })}
        </div>
      )}
      <div className="slash-foot" aria-hidden="true">
        <span>
          <kbd>↑</kbd>
          <kbd>↓</kbd> move
        </span>
        <span>
          <kbd>Tab</kbd> complete
        </span>
        <span>
          <kbd>Enter</kbd> run
        </span>
        <span>
          <kbd>Esc</kbd> close
        </span>
      </div>
    </div>
  );
}
