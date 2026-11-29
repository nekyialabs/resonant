import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FolderIcon } from "./FolderIcon";
import { Search, type LucideIcon } from "lucide-react";
import type { SessionSummary } from "../api";
import { StatusLabel, stateOf } from "./Status";
import { OTHER_KEYS, SHORTCUTS, comboKeys } from "../shortcuts";
import "../palette.css";

// The command palette (Ctrl K or ⌘K): jump to any session, start one in a folder, or run an
// action. With nothing typed it shows what needs you, recent sessions, then every action.

export interface PaletteAction {
  id: string;
  label: string;
  Icon: LucideIcon;
  /** Extra words to match, such as "dark mode" for a theme action. */
  keywords?: string;
  /** Keys as printed, from comboKeys(). */
  keys?: string[];
  run: () => void;
}

interface Props {
  sessions: SessionSummary[];
  currentId: string | null;
  actions: PaletteAction[];
  onOpenSession: (id: string) => void;
  onNewInFolder: (cwd: string) => void;
  onClose: () => void;
  folderName: (cwd: string | null) => string;
  ago: (ms: number) => string;
}

interface Item {
  key: string;
  render: ReactNode;
  run: () => void;
  label: string;
}

interface Group {
  label: string;
  items: Item[];
  best: number;
}

/** Lower is better; -1 means no match. Every word typed has to appear somewhere. */
function score(haystack: string, q: string): number {
  if (!q) return 0;
  const text = haystack.toLowerCase();
  let total = 0;
  for (const word of q.split(/\s+/).filter(Boolean)) {
    const at = text.indexOf(word);
    if (at < 0) return -1;
    total += at === 0 ? 0 : /[\s/\\._-]/.test(text[at - 1]) ? 1 : 2;
  }
  return total;
}

export function CommandPalette(props: Props) {
  const { sessions, currentId, actions, onOpenSession, onNewInFolder, onClose, folderName, ago } = props;
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const q = query.trim().toLowerCase();

  const groups = useMemo<Group[]>(() => {
    const close = (fn: () => void) => () => {
      onClose();
      fn();
    };
    const sessionItem = (s: SessionSummary): Item => {
      const state = stateOf(s.status, s.live);
      return {
        key: `s-${s.sessionId}`,
        label: s.title,
        run: close(() => onOpenSession(s.sessionId)),
        render: (
          <>
            <FolderIcon cwd={s.cwd} machine={(s as { machine?: string }).machine} size={14} />
            <span className="cp-label">{s.title}</span>
            <span className="cp-meta">
              <span className="cp-folder">{folderName(s.cwd)}</span>
              {state ? <StatusLabel state={state} /> : <span className="cp-time">{s.archived ? "Settled" : ago(s.lastModified)}</span>}
            </span>
          </>
        ),
      };
    };
    const actionItem = (a: PaletteAction): Item => ({
      key: `a-${a.id}`,
      label: a.label,
      run: close(a.run),
      render: (
        <>
          <a.Icon className="cp-ic" size={16} strokeWidth={1.75} aria-hidden="true" />
          <span className="cp-label">{a.label}</span>
          {a.keys && <Keys keys={a.keys} />}
        </>
      ),
    });

    if (!q) {
      const needs = sessions.filter((s) => s.status === "waiting");
      const recent = sessions
        .filter((s) => !s.archived && s.status !== "waiting" && s.sessionId !== currentId)
        .sort((a, b) => b.lastModified - a.lastModified)
        .slice(0, 6);
      return [
        { label: "Needs you", items: needs.map(sessionItem), best: 0 },
        { label: "Recent sessions", items: recent.map(sessionItem), best: 0 },
        { label: "Actions", items: actions.map(actionItem), best: 0 },
      ].filter((g) => g.items.length);
    }

    const ranked = <T,>(list: T[], text: (x: T) => string, limit: number) =>
      list
        .map((x) => ({ x, s: score(text(x), q) }))
        .filter((r) => r.s >= 0)
        .sort((a, b) => a.s - b.s)
        .slice(0, limit);

    const foundSessions = ranked(sessions, (s) => `${s.title} ${folderName(s.cwd)} ${s.gitBranch ?? ""}`, 12);
    const foundActions = ranked(actions, (a) => `${a.label} ${a.keywords ?? ""}`, 20);
    const folders = [...new Set(sessions.map((s) => s.cwd).filter(Boolean) as string[])];
    const foundFolders = ranked(folders, (cwd) => `${folderName(cwd)} ${cwd}`, 4);

    const out: Group[] = [
      { label: "Sessions", items: foundSessions.map((r) => sessionItem(r.x)), best: foundSessions[0]?.s ?? 99 },
      { label: "Actions", items: foundActions.map((r) => actionItem(r.x)), best: foundActions[0]?.s ?? 99 },
      {
        label: "New session in",
        // Opening a session is the likelier wish, so folders come after sessions that match as well.
        best: (foundFolders[0]?.s ?? 99) + 1.5,
        items: foundFolders.map(({ x: cwd }) => ({
          key: `f-${cwd}`,
          label: `New session in ${folderName(cwd)}`,
          run: close(() => onNewInFolder(cwd)),
          render: (
            <>
              <FolderIcon cwd={cwd} size={14} />
              <span className="cp-label">{folderName(cwd)}</span>
              <span className="cp-meta">
                <span className="cp-path">{cwd}</span>
              </span>
            </>
          ),
        })),
      },
    ];
    return out.filter((g) => g.items.length).sort((a, b) => a.best - b.best);
  }, [q, sessions, currentId, actions, onOpenSession, onNewInFolder, onClose, folderName, ago]);

  const flat = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  useEffect(() => setActive(0), [q]);
  const current = Math.min(active, Math.max(0, flat.length - 1));
  const optionId = (i: number) => `${listId}-o${i}`;

  // Keep the highlighted row in view.
  useLayoutEffect(() => {
    list.current?.querySelector(`#${CSS.escape(optionId(current))}`)?.scrollIntoView({ block: "nearest" });
  });

  // Put focus back where it was when the palette closes, unless what it ran has moved it
  // since (Find focuses its own box).
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    input.current?.focus();
    return () => restoreFocus(before);
  }, []);

  let n = -1;
  return (
    <Dialog label="Command palette" onClose={onClose}>
      <div className="cp-input">
        <Search size={16} strokeWidth={1.75} aria-hidden="true" />
        <input
          ref={input}
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={flat.length ? optionId(current) : undefined}
          aria-autocomplete="list"
          aria-label="Search sessions and actions"
          placeholder="Search sessions and actions"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "ArrowDown" || (e.key === "n" && e.ctrlKey)) {
              e.preventDefault();
              setActive((current + 1) % Math.max(1, flat.length));
            } else if (e.key === "ArrowUp" || (e.key === "p" && e.ctrlKey)) {
              e.preventDefault();
              setActive((current - 1 + flat.length) % Math.max(1, flat.length));
            } else if (e.key === "Home" && flat.length) {
              e.preventDefault();
              setActive(0);
            } else if (e.key === "End" && flat.length) {
              e.preventDefault();
              setActive(flat.length - 1);
            } else if (e.key === "Enter") {
              e.preventDefault();
              flat[current]?.run();
            } else if (e.key === "Tab") {
              // The input is the only stop inside the palette.
              e.preventDefault();
            }
          }}
        />
        <kbd className="kbd cp-esc">Esc</kbd>
      </div>
      <div className="cp-list" id={listId} role="listbox" aria-label="Results" ref={list}>
        {groups.map((g) => (
          <div role="group" aria-label={g.label} key={g.label}>
            <div className="cp-group" aria-hidden="true">
              {g.label}
            </div>
            {g.items.map((item) => {
              const i = ++n;
              return (
                <div
                  key={item.key}
                  id={optionId(i)}
                  role="option"
                  aria-selected={i === current}
                  className="cp-row"
                  onMouseMove={() => i !== current && setActive(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={item.run}
                >
                  {item.render}
                </div>
              );
            })}
          </div>
        ))}
        {!flat.length && <p className="cp-empty">Nothing matches “{query.trim()}”.</p>}
      </div>
      <div className="cp-foot" aria-hidden="true">
        <span>
          <kbd>↑</kbd>
          <kbd>↓</kbd> move
        </span>
        <span>
          <kbd>↵</kbd> open
        </span>
        <span>
          <kbd>Esc</kbd> close
        </span>
      </div>
    </Dialog>
  );
}

export function Keys({ keys }: { keys: string[] }) {
  return (
    <span className="cp-keys" aria-label={keys.join(" ")}>
      {keys.map((k) => (
        <kbd className="kbd" key={k}>
          {k}
        </kbd>
      ))}
    </span>
  );
}

/** A floating dialog near the top of the page, closed by Escape or a click outside. */
/** Focus what had it before a dialog opened, if focus left with the dialog and nothing else took it. */
function restoreFocus(before: HTMLElement | null) {
  const now = document.activeElement;
  if (now && now !== document.body && now.isConnected && !now.closest(".cp-backdrop")) return;
  before?.focus?.();
}

function Dialog({ label, onClose, children, className = "" }: { label: string; onClose: () => void; children: ReactNode; className?: string }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return (
    <div className="cp-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`cp ${className}`} role="dialog" aria-modal="true" aria-label={label}>
        {children}
      </div>
    </div>
  );
}

/** Every shortcut, from Ctrl / or ⌘/ and from the palette. */
export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    close.current?.focus();
    return () => restoreFocus(before);
  }, []);
  return (
    <Dialog label="Keyboard shortcuts" onClose={onClose} className="cp-help">
      <div className="cp-help-head">
        <h2>Keyboard shortcuts</h2>
        <button ref={close} className="btn xs muted" onClick={onClose}>
          Close
        </button>
      </div>
      {/* It scrolls on a short screen, so it takes focus for the arrow keys. */}
      <dl className="cp-help-list" tabIndex={0}>
        {Object.values(SHORTCUTS).map((s) => (
          <div key={s.label}>
            <dt>{s.label}</dt>
            <dd>
              <Keys keys={comboKeys(s.combo)} />
            </dd>
          </div>
        ))}
        {OTHER_KEYS.map((s) => (
          <div key={s.label}>
            <dt>{s.label}</dt>
            <dd>
              <Keys keys={s.keys} />
            </dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}
