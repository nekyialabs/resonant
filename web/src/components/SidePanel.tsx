import { useMemo } from "react";
import { shortPath, type ToolItem, type Transcript } from "../transcript";
import { AppWindow, FileDiff as DiffIcon, FolderTree, Terminal, X } from "lucide-react";
import { DiffView, diffForTool } from "./DiffView";

export const PANELS = [
  { id: "diff", label: "Diff", icon: DiffIcon },
  { id: "terminal", label: "Terminal", icon: Terminal },
  { id: "files", label: "Files", icon: FolderTree, soon: true },
  { id: "preview", label: "Preview", icon: AppWindow, soon: true },
] as const;

interface Props {
  transcript: Transcript;
  /** Bumped whenever the transcript changes, so the lists recompute. */
  version: number;
  cwd: string | null;
  panel: string;
  onPanel: (p: string | null) => void;
}

export function SidePanel({ transcript, version, cwd, panel, onPanel }: Props) {
  const edits = useMemo(() => transcript.edits(), [transcript, version]);
  const commands = useMemo(() => collectCommands(transcript), [transcript, version]);
  const files = useMemo(() => groupByFile(edits, cwd), [edits, cwd]);

  return (
    <aside className="panel" aria-label="Session details">
      <div className="rp-tabs" role="tablist">
        {PANELS.map((p) => (
          <button
            key={p.id}
            role="tab"
            className="rp-tab"
            aria-selected={panel === p.id}
            disabled={"soon" in p}
            title={"soon" in p ? "Coming soon" : undefined}
            onClick={() => onPanel(p.id)}
          >
            <p.icon size={12} strokeWidth={1.75} aria-hidden="true" />
            {p.label}
            {p.id === "diff" && files.length > 0 && <span className="count">{files.length}</span>}
            {p.id === "terminal" && commands.length > 0 && <span className="count">{commands.length}</span>}
          </button>
        ))}
        <button className="btn icon xs muted close" aria-label="Close panel" title="Close panel" onClick={() => onPanel(null)}>
          <X size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
      <div className="panel-body" role="tabpanel">
        {panel === "diff" && (files.length ? files.map((f) => <FileDiff key={f.path} file={f} />) : <p className="panel-empty">No file changes in this session yet.</p>)}
        {panel === "terminal" &&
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
      </div>
    </aside>
  );
}

interface FileChanges {
  path: string;
  tools: ToolItem[];
  added: number;
  removed: number;
}

function groupByFile(edits: ToolItem[], cwd: string | null): FileChanges[] {
  const map = new Map<string, FileChanges>();
  for (const t of edits) {
    const path = shortPath(t.input.file_path ?? t.input.notebook_path, cwd) || "(unknown file)";
    let f = map.get(path);
    if (!f) map.set(path, (f = { path, tools: [], added: 0, removed: 0 }));
    const d = diffForTool(t.name, t.input);
    f.tools.push(t);
    f.added += d.added;
    f.removed += d.removed;
  }
  // Most recently changed file first.
  return [...map.values()].reverse();
}

function FileDiff({ file }: { file: FileChanges }) {
  return (
    <section className="file-diff">
      <div className="file-head">
        <span className="path" title={file.path}>{file.path}</span>
        <span className="add-n">+{file.added}</span>
        <span className="del-n">−{file.removed}</span>
      </div>
      {file.tools.map((t) => (
        <DiffView key={t.id} name={t.name} input={t.input} maxLines={2000} />
      ))}
    </section>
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
