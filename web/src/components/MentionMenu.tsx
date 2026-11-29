import { useEffect, useId, useMemo, useState, type KeyboardEvent } from "react";
import { Bot, FileText, Folder } from "lucide-react";
import { LOCAL, apiFor, type AgentTypeInfo } from "../api";
import { ListSkeleton } from "./ui/Skeleton";

// The "@" menu: typing @ in the message lists files and folders in the session's folder.
// Picking one writes @path, which Claude Code reads in for Claude (as in the terminal).
// A folder writes "@folder/" and keeps the menu open, to go on into it.
// Agents come first when the name fits: picking one writes "@agent-<name>", which Claude Code
// turns into a note asking Claude to use that agent (as in the terminal).

export interface FileMatch {
  path: string;
  dir: boolean;
  /** An agent rather than a file: path is its name. */
  agent?: true;
  description?: string;
}

/** The agents whose name fits what's typed after "@" ("sec", "agent-sec"), best first, at most five. */
export function agentMatches(agents: AgentTypeInfo[], query: string): FileMatch[] {
  const q = query.toLowerCase().replace(/^agent-?/, "");
  if (q.includes("/") || q.includes(".")) return [];
  const scored = agents
    .map((a) => ({ a, at: a.name.toLowerCase().indexOf(q) }))
    .filter((x) => x.at >= 0)
    .sort((x, y) => (x.at === 0 ? 0 : 1) - (y.at === 0 ? 0 : 1) || x.a.name.localeCompare(y.a.name));
  return scored.slice(0, 5).map(({ a }) => ({ path: a.name, dir: false, agent: true, description: a.description }));
}

/** The "@query" the caret is in, and where it starts. */
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const m = /(^|\s)@([^\s@"]*)$/.exec(text.slice(0, caret));
  return m ? { start: m.index + m[1].length, query: m[2] } : null;
}

/** What to write for a picked file: quoted when the path has spaces. */
export function mentionText(path: string, dir: boolean, agent = false): string {
  if (agent) return `@agent-${path} `;
  const p = dir ? `${path}/` : path;
  return /\s/.test(p) ? `@"${p}"${dir ? "" : " "}` : `@${p}${dir ? "" : " "}`;
}

export type MentionPick = (match: FileMatch) => void;

export function useMentionMenu(text: string, caret: number, cwd: string | null, machine: string = LOCAL, agents: AgentTypeInfo[] = []) {
  const listId = useId();
  const token = cwd ? mentionAt(text, caret) : null;
  const query = token?.query ?? null;
  const [files, setItems] = useState<FileMatch[]>([]);
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState<number | null>(null);

  useEffect(() => {
    if (query === null || !cwd) return;
    const ctl = new AbortController();
    setLoading(true);
    // A short pause so fast typing asks once.
    const t = window.setTimeout(() => {
      apiFor(machine)
        .folderFiles(cwd, query, ctl.signal)
        .then((r) => {
          setItems(r.files);
          setLoading(false);
        })
        .catch(() => !ctl.signal.aborted && (setItems([]), setLoading(false)));
    }, 90);
    return () => {
      ctl.abort();
      window.clearTimeout(t);
    };
  }, [query, cwd, machine]);

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    if (query === null) setDismissed(null);
  }, [query]);

  const items = useMemo(() => (query === null ? files : [...agentMatches(agents, query), ...files]), [agents, query, files]);
  const open = token !== null && dismissed !== token.start;
  const current = open && items.length ? Math.min(active, items.length - 1) : -1;
  const optionId = (i: number) => `${listId}-opt-${i}`;

  return {
    open,
    token,
    items,
    loading,
    active: current,
    setActive,
    listId,
    optionId,
    inputProps: open
      ? {
          "aria-expanded": true,
          "aria-controls": listId,
          "aria-activedescendant": current >= 0 ? optionId(current) : undefined,
        }
      : null,
    /** Call first in the textarea's onKeyDown. Returns true when the menu used the key. */
    handleKey(e: KeyboardEvent, onPick: MentionPick): boolean {
      if (!open || e.nativeEvent.isComposing) return false;
      const n = items.length;
      switch (e.key) {
        case "Escape":
          e.preventDefault();
          setDismissed(token!.start);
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
        case "Enter":
          if (!n || e.shiftKey) return false;
          e.preventDefault();
          onPick(items[current]);
          return true;
      }
      return false;
    },
  };
}

export type MentionMenuState = ReturnType<typeof useMentionMenu>;

export function MentionMenu({ menu, onPick }: { menu: MentionMenuState; onPick: MentionPick }) {
  useEffect(() => {
    if (menu.active < 0) return;
    document.getElementById(menu.optionId(menu.active))?.scrollIntoView({ block: "nearest" });
  }, [menu.active, menu.open]);

  if (!menu.open) return null;
  return (
    <div className="slash-menu mention-menu">
      {menu.items.length === 0 ? (
        menu.loading ? (
          <ListSkeleton label="Looking for files" rows={3} />
        ) : (
          <p className="slash-empty">No matching files or agents</p>
        )
      ) : (
        <div id={menu.listId} role="listbox" aria-label="Files and agents" className="slash-list">
          {menu.items.map((f, i) => {
            if (f.agent) {
              return (
                <div
                  key={`agent:${f.path}`}
                  id={menu.optionId(i)}
                  role="option"
                  aria-selected={i === menu.active}
                  className="slash-row mention-row mention-agent"
                  onMouseEnter={() => menu.setActive(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => onPick(f)}
                >
                  <Bot size={16} strokeWidth={1.75} aria-hidden="true" className="slash-ic" />
                  <span className="slash-name">{f.path}</span>
                  <span className="slash-desc">
                    <span className="mention-tag">agent</span>
                    {f.description}
                  </span>
                </div>
              );
            }
            const slash = f.path.lastIndexOf("/");
            const name = f.path.slice(slash + 1);
            const dir = slash > 0 ? f.path.slice(0, slash) : "";
            return (
              <div
                key={f.path}
                id={menu.optionId(i)}
                role="option"
                aria-selected={i === menu.active}
                className="slash-row mention-row"
                onMouseEnter={() => menu.setActive(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onPick(f)}
              >
                {f.dir ? (
                  <Folder size={16} strokeWidth={1.75} aria-hidden="true" className="slash-ic" />
                ) : (
                  <FileText size={16} strokeWidth={1.75} aria-hidden="true" className="slash-ic" />
                )}
                <span className="slash-name">
                  {name}
                  {f.dir ? "/" : ""}
                </span>
                <span className="slash-desc mention-dir">{dir}</span>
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
          <kbd>Enter</kbd> add
        </span>
        <span>
          <kbd>Esc</kbd> close
        </span>
      </div>
    </div>
  );
}
