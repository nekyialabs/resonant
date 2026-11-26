import { useMemo, type ComponentType, type ReactNode } from "react";
import { shortPath, type Transcript } from "../transcript";
import { AppWindow, FileDiff as DiffIcon, FolderTree, Layers, Terminal, X, type LucideProps } from "lucide-react";
import { ARTIFACT_TAB, useWorkbench } from "../workbench";
import { ArtifactPanel } from "./Artifacts";
import { ChangesPanel } from "./ChangesPanel";
import { FilesPanel } from "./FilesPanel";
import { PreviewPanel } from "./PreviewPanel";
import "../workbench.css";

// The side panel (mockup C, the Workbench): small tabs like a browser's for the
// session's changes, commands, files and preview, then one tab per open kept artifact,
// then any tabs mods add.

export const PANELS = [
  { id: "diff", label: "Diff", icon: DiffIcon },
  { id: "terminal", label: "Terminal", icon: Terminal },
  { id: "files", label: "Files", icon: FolderTree },
  { id: "preview", label: "Preview", icon: AppWindow },
] as const;

/** A tab someone else adds (mod panes). Ids should carry a prefix, like "mod:". */
export interface PanelTab {
  id: string;
  label: string;
  title?: string;
  icon?: ComponentType<LucideProps>;
  count?: number;
  render: () => ReactNode;
}

interface Props {
  transcript: Transcript;
  /** Bumped whenever the transcript changes, so the lists recompute. */
  version: number;
  sessionId: string;
  cwd: string | null;
  busy: boolean;
  panel: string;
  onPanel: (p: string | null) => void;
  extraTabs?: PanelTab[];
  /** A dim line in the conversation, e.g. after a revert. */
  onNotice: (text: string) => void;
}

export function SidePanel({ transcript, version, sessionId, cwd, busy, panel, onPanel, extraTabs = [], onNotice }: Props) {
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

  const artifactTabs = (wb?.openTabs ?? []).filter((id) => wb?.artifacts.has(id));
  const known = new Set<string>([...PANELS.map((p) => p.id), ...artifactTabs.map((id) => ARTIFACT_TAB + id), ...extraTabs.map((t) => t.id)]);
  // A tab that went away (an artifact from another session, a mod unloaded): show Diff.
  const active = known.has(panel) ? panel : "diff";
  const extra = extraTabs.find((t) => t.id === active);
  const refreshKey = `${edits.length}:${busy ? 1 : 0}`;

  return (
    <aside className="panel" aria-label="Side panel">
      <div className="rp-tabs" role="toolbar" aria-label="Side panel tabs">
        {PANELS.map((p) => (
          <button key={p.id} className="rp-tab" aria-pressed={active === p.id} onClick={() => onPanel(p.id)}>
            <p.icon size={12} strokeWidth={1.75} aria-hidden="true" />
            {p.label}
            {p.id === "diff" && fileCount > 0 && <span className="count">{fileCount}</span>}
            {p.id === "terminal" && commands.length > 0 && <span className="count">{commands.length}</span>}
          </button>
        ))}
        {artifactTabs.map((id) => {
          const versions = wb!.artifacts.get(id)!;
          const title = versions[versions.length - 1].title;
          const on = active === ARTIFACT_TAB + id;
          return (
            <span key={id} className={`rp-tab closable ${on ? "on" : ""}`}>
              <button className="rp-tab-main" aria-pressed={on} title={title} onClick={() => onPanel(ARTIFACT_TAB + id)}>
                <Layers size={12} strokeWidth={1.75} aria-hidden="true" />
                <span className="rp-tab-label">{title}</span>
              </button>
              <button className="rp-tab-x" aria-label={`Close ${title}`} title="Close tab" onClick={() => wb!.closeArtifact(id)}>
                <X size={11} strokeWidth={2} aria-hidden="true" />
              </button>
            </span>
          );
        })}
        {extraTabs.map((t) => (
          <button key={t.id} className="rp-tab" aria-pressed={active === t.id} title={t.title} onClick={() => onPanel(t.id)}>
            {t.icon && <t.icon size={12} strokeWidth={1.75} aria-hidden="true" />}
            <span className="rp-tab-label">{t.label}</span>
            {t.count ? <span className="count">{t.count}</span> : null}
          </button>
        ))}
        <button className="btn icon xs muted close" aria-label="Close panel" title="Close panel" onClick={() => onPanel(null)}>
          <X size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
      <div className="panel-body">
        {active === "diff" && <ChangesPanel sessionId={sessionId} cwd={cwd} edits={edits} refreshKey={refreshKey} onNotice={onNotice} />}
        {active === "terminal" &&
          (commands.length ? (
            commands.map((c) => (
              <div className="term-entry" key={c.id}>
                <div className="term-cmd">{c.command}</div>
                {c.output !== null && <pre className={`term-out ${c.failed ? "error" : ""}`}>{c.output || "(no output)"}</pre>}
              </div>
            ))
          ) : (
            <p className="panel-empty">No commands run in this session yet.</p>
          ))}
        {active === "files" && (cwd ? <FilesPanel sessionId={sessionId} changed={changed} /> : <p className="panel-empty">This session has no folder.</p>)}
        {active === "preview" && <PreviewPanel items={transcript.items} version={version} />}
        {active.startsWith(ARTIFACT_TAB) && <ArtifactPanel id={active.slice(ARTIFACT_TAB.length)} />}
        {extra?.render()}
      </div>
    </aside>
  );
}

function collectCommands(transcript: Transcript) {
  const out: { id: string; command: string; output: string | null; failed: boolean }[] = [];
  const walk = (items: Transcript["items"]) => {
    for (const item of items) {
      if (item.kind !== "tool") continue;
      if (item.name === "Bash" || item.name === "PowerShell") {
        const output = item.result ? tail(item.result.text, 80) : null;
        out.push({ id: item.id, command: String(item.input.command ?? ""), output, failed: Boolean(item.result?.isError) });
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
