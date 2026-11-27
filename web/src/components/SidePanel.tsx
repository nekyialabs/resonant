import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { shortPath, type Transcript } from "../transcript";
import { AppWindow, FileDiff as DiffIcon, File, FolderTree, Layers, Library, Pin, ScrollText, SquareTerminal, X, type LucideProps } from "lucide-react";
import { ARTIFACT_TAB, FILE_TAB, useWorkbench } from "../workbench";
import { ArtifactPanel } from "./Artifacts";
import { ChangesPanel } from "./ChangesPanel";
import { FileViewer, FilesPanel } from "./FilesPanel";
import { LibraryPanel } from "./LibraryPanel";
import { PreviewPanel, localUrls } from "./PreviewPanel";
import { attachThumb } from "./ui/thumb";
import "../workbench.css";
import { Empty } from "./ui/Empty";
import { useAgentName } from "../agent";
import { Boundary } from "./ui/Boundary";
import { LOCAL } from "../api";

// xterm.js downloads only when the Terminal tab first opens.
const TerminalPanel = lazy(() => import("./TerminalPanel"));

// Ctrl+` and the palette open the Terminal tab and ask for a shell, maybe before the panel is there.
let shellWanted = false;
export function pickShell(): void {
  shellWanted = true;
  window.dispatchEvent(new Event("clod:pick-shell"));
}

// The side panel (mockup C, the Workbench): small tabs like a browser's for the
// session's changes, a real terminal, the commands Claude ran, files, preview and the artifact library, then what's
// pinned (in every session), then one tab per open kept artifact, then any tabs mods add.
// Its left edge drags to resize.

export const PANELS = [
  { id: "diff", label: "Diff", icon: DiffIcon },
  { id: "shell", label: "Terminal", icon: SquareTerminal },
  { id: "commands", label: "Commands", icon: ScrollText },
  { id: "files", label: "Files", icon: FolderTree },
  { id: "preview", label: "Preview", icon: AppWindow },
  { id: "library", label: "Library", icon: Library },
] as const;

/** A tab's name for its crash guard: "Files", "an artifact", "a file". */
function tabName(id: string): string {
  const fixed = PANELS.find((p) => p.id === id);
  if (fixed) return fixed.label;
  if (id.startsWith(ARTIFACT_TAB)) return "artifact";
  if (id.startsWith(FILE_TAB)) return "file";
  return "mod";
}

/** A tab someone else adds (mod panes). Ids should carry a prefix, like "mod:". */
export interface PanelTab {
  id: string;
  label: string;
  title?: string;
  icon?: ComponentType<LucideProps>;
  count?: number;
  render: () => ReactNode;
  /** Shows a × on the tab, like an artifact tab's. */
  onClose?: () => void;
}

interface Props {
  transcript: Transcript;
  /** Bumped whenever the transcript changes, so the lists recompute. */
  version: number;
  sessionId: string;
  /** The machine the session runs on, where its shells open. */
  machine?: string;
  machineName?: string;
  cwd: string | null;
  busy: boolean;
  panel: string;
  onPanel: (p: string | null) => void;
  extraTabs?: PanelTab[];
  /** A dim line in the conversation, e.g. after a revert. */
  onNotice: (text: string) => void;
}

export function SidePanel({ transcript, version, sessionId, machine = LOCAL, machineName, cwd, busy, panel, onPanel, extraTabs = [], onNotice }: Props) {
  const agent = useAgentName();
  // Picking the Terminal tab opens a shell; arriving on it from another session doesn't.
  const [picked, setPicked] = useState<string | null>(() => (shellWanted ? ((shellWanted = false), sessionId) : null));
  useEffect(() => {
    const on = () => {
      shellWanted = false;
      setPicked(sessionId);
    };
    window.addEventListener("clod:pick-shell", on);
    return () => window.removeEventListener("clod:pick-shell", on);
  }, [sessionId]);
  const wb = useWorkbench();
  const edits = useMemo(() => transcript.edits(), [transcript, version]);
  const commands = useMemo(() => collectCommands(transcript), [transcript, version]);
  const changed = useMemo(() => {
    const out = new Set<string>();
    for (const e of edits) {
      const p = shortPath(e.input.file_path ?? e.input.notebook_path, cwd).replace(/\\/g, "/");
      if (p && !/^([a-z]:)?\//i.test(p)) out.add(p);
    }
    return out;
  }, [edits, cwd]);
  const fileCount = useMemo(() => new Set(edits.map((e) => String(e.input.file_path ?? e.input.notebook_path ?? ""))).size, [edits]);

  // Pinned artifacts and files stay as tabs in every session; open artifacts follow.
  const pinnedTabs = useMemo(() => {
    const out: { tab: string; title: string; kind: "artifact" | "file" }[] = [];
    for (const p of wb?.pins ?? []) {
      if (p.kind === "artifact") {
        const ref = p.sessionId === sessionId ? p.id : `${p.sessionId}/${p.id}`;
        const versions = wb?.versionsOf(ref);
        out.push({
          tab: ARTIFACT_TAB + ref,
          title: versions?.length ? versions[versions.length - 1].title : p.title,
          kind: "artifact",
        });
      } else if (p.kind === "file") out.push({ tab: FILE_TAB + p.path, title: p.title, kind: "file" });
    }
    return out;
  }, [wb, sessionId]);
  const pinnedSet = new Set(pinnedTabs.map((t) => t.tab));
  const artifactTabs = (wb?.openTabs ?? []).filter((ref) => !pinnedSet.has(ARTIFACT_TAB + ref) && (wb?.versionsOf(ref)?.length ?? 0) > 0);
  const known = new Set<string>([
    ...PANELS.map((p) => p.id),
    ...pinnedTabs.map((t) => t.tab),
    ...artifactTabs.map((ref) => ARTIFACT_TAB + ref),
    // An artifact tab whose versions are still loading stays chosen.
    ...(wb?.openTabs ?? []).map((ref) => ARTIFACT_TAB + ref),
    ...extraTabs.map((t) => t.id),
  ]);
  // A tab that went away (a mod unloaded, an unpinned file): show Diff.
  const active = known.has(panel) ? panel : "diff";
  const extra = extraTabs.find((t) => t.id === active);
  const refreshKey = `${edits.length}:${busy ? 1 : 0}`;
  // Bring the chosen tab into view when the strip scrolls.
  const strip = useRef<HTMLDivElement | null>(null);
  // The highlight slides between tabs (polish #11).
  const stripRef = useCallback((el: HTMLDivElement | null) => {
    strip.current = el;
    return el ? attachThumb(el) : undefined;
  }, []);
  useEffect(() => {
    strip.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);

  return (
    <aside className="panel" aria-label="Side panel">
      <h2 className="sr-only">Side panel</h2>
      <PanelResizer />
      <div className="rp-tabs" role="toolbar" aria-label="Side panel tabs">
        <div className="rp-scroll" ref={stripRef}>
          {PANELS.map((p) => (
            <button
              key={p.id}
              className="rp-tab"
              aria-pressed={active === p.id}
              onClick={() => {
                if (p.id === "shell") setPicked(sessionId);
                onPanel(p.id);
              }}
            >
              <p.icon size={12} strokeWidth={1.75} aria-hidden="true" />
              {p.label}
              {p.id === "diff" && fileCount > 0 && <span className="count">{fileCount}</span>}
              {p.id === "commands" && commands.length > 0 && <span className="count">{commands.length}</span>}
            </button>
          ))}
          {pinnedTabs.length > 0 && <span className="rp-sep" aria-hidden="true" />}
          {pinnedTabs.map((t) => {
            const Icon = t.kind === "file" ? File : Layers;
            return (
              <button key={t.tab} className="rp-tab pinned" aria-pressed={active === t.tab} title={`${t.title} (pinned)`} onClick={() => onPanel(t.tab)}>
                <Icon size={12} strokeWidth={1.75} aria-hidden="true" />
                <span className="rp-tab-label">{t.title}</span>
                <Pin className="rp-pin" size={10} strokeWidth={2} aria-label="pinned" />
              </button>
            );
          })}
          {artifactTabs.map((ref) => {
            const versions = wb!.versionsOf(ref)!;
            const title = versions[versions.length - 1].title;
            const on = active === ARTIFACT_TAB + ref;
            return (
              <span key={ref} className={`rp-tab closable ${on ? "on" : ""}`}>
                <button className="rp-tab-main" aria-pressed={on} title={title} onClick={() => onPanel(ARTIFACT_TAB + ref)}>
                  <Layers size={12} strokeWidth={1.75} aria-hidden="true" />
                  <span className="rp-tab-label">{title}</span>
                </button>
                <button className="rp-tab-x" aria-label={`Close ${title}`} title="Close tab" onClick={() => wb!.closeArtifact(ref)}>
                  <X size={11} strokeWidth={2} aria-hidden="true" />
                </button>
              </span>
            );
          })}
          {extraTabs.map((t) => {
            const on = active === t.id;
            const body = (
              <>
                {t.icon && <t.icon size={12} strokeWidth={1.75} aria-hidden="true" />}
                <span className="rp-tab-label">{t.label}</span>
                {t.count ? <span className="count">{t.count}</span> : null}
              </>
            );
            if (!t.onClose) {
              return (
                <button key={t.id} className="rp-tab" aria-pressed={on} title={t.title} onClick={() => onPanel(t.id)}>
                  {body}
                </button>
              );
            }
            return (
              <span key={t.id} className={`rp-tab closable ${on ? "on" : ""}`}>
                <button className="rp-tab-main" aria-pressed={on} title={t.title} onClick={() => onPanel(t.id)}>
                  {body}
                </button>
                <button className="rp-tab-x" aria-label={`Close ${t.label}`} title="Close tab" onClick={t.onClose}>
                  <X size={11} strokeWidth={2} aria-hidden="true" />
                </button>
              </span>
            );
          })}
        </div>
        <button className="btn icon xs muted close" aria-label="Close panel" title="Close panel" onClick={() => onPanel(null)}>
          <X size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
      <div className="panel-body">
        <Boundary where={`the ${tabName(active)} tab`} resetKey={active}>
        {active === "diff" && <ChangesPanel sessionId={sessionId} cwd={cwd} edits={edits} refreshKey={refreshKey} onNotice={onNotice} />}
        {active === "shell" && (
          <Suspense fallback={null}>
            <TerminalPanel
              key={`${machine}/${sessionId}`}
              sessionId={sessionId}
              machine={machine}
              machineName={machineName || "this machine"}
              cwd={cwd}
              startNow={picked === sessionId}
            />
          </Suspense>
        )}
        {active === "commands" &&
          (commands.length ? (
            commands.map((c) => (
              <div className="term-entry" key={c.id}>
                <div className="term-cmd">{c.command}</div>
                {c.output !== null && <pre className={`term-out ${c.failed ? "error" : ""}`}>{c.output || "(no output)"}</pre>}
              </div>
            ))
          ) : (
            <Empty compact Icon={ScrollText} title="No commands yet">
              {agent}'s commands and their output will be here.
            </Empty>
          ))}
        {active === "files" && (cwd ? <FilesPanel sessionId={sessionId} changed={changed} target={wb?.fileTarget ?? null} /> : <Empty compact Icon={FolderTree} title="No folder">
              This session didn't start in a folder.
            </Empty>)}
        {active === "preview" && <PreviewPanel items={transcript.items} version={version} sessionId={sessionId} cwd={cwd} />}
        {active === "library" && <LibraryPanel />}
        {active.startsWith(ARTIFACT_TAB) && <ArtifactPanel key={active} refId={active.slice(ARTIFACT_TAB.length)} />}
        {active.startsWith(FILE_TAB) && <FileViewer key={active} sessionId={sessionId} path={active.slice(FILE_TAB.length)} pinned />}
        {extra?.render()}
        </Boundary>
      </div>
    </aside>
  );
}

/**
 * With the panel closed, a slim column of its tabs at the conversation's right edge, so
 * any tab is one click away (wide screens; phones use the header's panel button). A dot
 * marks Diff when there are changes and Preview when a dev server printed an address.
 */
export function PanelRail({ transcript, version, onPanel }: { transcript: Transcript; version: number; onPanel: (p: string) => void }) {
  const marks = useMemo(
    () => ({ diff: transcript.edits().length > 0, shell: false, commands: false, files: false, preview: localUrls(transcript.items).length > 0, library: false }) as Record<string, boolean>,
    [transcript, version],
  );
  return (
    <nav className="rp-rail" aria-label="Open the side panel">
      {PANELS.map((p) => (
        <button key={p.id} className="btn icon sm muted" aria-label={`Open ${p.label}`} title={p.label} onClick={() => onPanel(p.id)}>
          <p.icon size={15} strokeWidth={1.75} aria-hidden="true" />
          {marks[p.id] && <span className="rp-rail-dot" aria-hidden="true" />}
        </button>
      ))}
    </nav>
  );
}

function collectCommands(transcript: Transcript) {
  const out: {
    id: string;
    command: string;
    output: string | null;
    failed: boolean;
  }[] = [];
  const walk = (items: Transcript["items"]) => {
    for (const item of items) {
      if (item.kind !== "tool") continue;
      if (item.name === "Bash" || item.name === "PowerShell") {
        const output = item.result ? tail(item.result.text, 80) : null;
        out.push({
          id: item.id,
          command: String(item.input.command ?? ""),
          output,
          failed: Boolean(item.result?.isError),
        });
      }
      walk(item.children);
    }
  };
  walk(transcript.items);
  return out.reverse();
}

function tail(s: string, lines: number) {
  const all = s.split("\n");
  return all.length > lines ? `… ${all.length - lines} earlier lines\n` + all.slice(-lines).join("\n") : s;
}

// ---- Resizing ----

const WIDTH_KEY = "clod.panelWidth";
const MIN_W = 320;

function maxWidth() {
  // Leave the conversation room to breathe; on narrow screens the panel floats over it.
  return window.innerWidth > 1100 ? Math.max(MIN_W, window.innerWidth - 600) : Math.round(window.innerWidth * 0.92);
}

function applyWidth(w: number | null) {
  if (w) document.documentElement.style.setProperty("--panel-w", `${w}px`);
  else document.documentElement.style.removeProperty("--panel-w");
}

function savedWidth(): number | null {
  try {
    const n = Number(localStorage.getItem(WIDTH_KEY));
    return Number.isFinite(n) && n >= MIN_W ? n : null;
  } catch {
    return null;
  }
}

/** The panel's left edge: drag (or use the arrow keys) to change its width; double-click to reset. */
function PanelResizer() {
  const [width, setWidth] = useState<number | null>(savedWidth);
  const drag = useRef<{ x: number; w: number } | null>(null);
  const handle = useRef<HTMLDivElement>(null);
  // The width as shown, for screen readers: a separator that takes focus says where it stands.
  const [shown, setShown] = useState<number>(width ?? MIN_W);
  useEffect(() => {
    applyWidth(width === null ? null : Math.min(width, maxWidth()));
    const parent = handle.current?.parentElement;
    if (parent) setShown(Math.round(parent.getBoundingClientRect().width));
  }, [width]);
  const save = useCallback((w: number | null) => {
    setWidth(w);
    try {
      if (w) localStorage.setItem(WIDTH_KEY, String(w));
      else localStorage.removeItem(WIDTH_KEY);
    } catch {
      // private window: the width lasts until the page closes
    }
  }, []);
  const clamp = (w: number) => Math.round(Math.min(maxWidth(), Math.max(MIN_W, w)));
  const current = (el: Element) => (el.parentElement as HTMLElement).getBoundingClientRect().width;
  return (
    <div
      ref={handle}
      className="panel-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the side panel"
      aria-valuenow={shown}
      aria-valuemin={MIN_W}
      aria-valuemax={Math.max(shown, maxWidth())}
      aria-valuetext={`${shown} pixels wide`}
      tabIndex={0}
      title="Drag to resize. Double-click to reset."
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, w: current(e.currentTarget) };
        document.documentElement.classList.add("resizing-panel");
      }}
      onPointerMove={(e) => {
        if (!drag.current) return;
        const w = clamp(drag.current.w + (drag.current.x - e.clientX));
        applyWidth(w);
      }}
      onPointerUp={(e) => {
        if (!drag.current) return;
        const w = clamp(drag.current.w + (drag.current.x - e.clientX));
        drag.current = null;
        document.documentElement.classList.remove("resizing-panel");
        save(w);
      }}
      onPointerCancel={() => {
        drag.current = null;
        document.documentElement.classList.remove("resizing-panel");
        applyWidth(width);
      }}
      onDoubleClick={() => save(null)}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 64 : 16;
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          save(clamp(current(e.currentTarget) + (e.key === "ArrowLeft" ? step : -step)));
        } else if (e.key === "Home" || e.key === "Escape") save(null);
      }}
    />
  );
}
