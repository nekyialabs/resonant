import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ChevronRight, Code, ExternalLink, File, Folder, FolderOpen, Pin, PinOff, RefreshCw } from "lucide-react";
import { pinKey, workbenchApi, type FileContent } from "../workbenchApi";
import { useWorkbench, type FileTarget } from "../workbench";
import { Markdown } from "./Markdown";
import { ArtifactFrame } from "./Artifacts";
import { FileActions, fileKind } from "./FileShow";
import { CodeSkeleton, ListSkeleton, Skeleton } from "./ui/Skeleton";
import { Empty } from "./ui/Empty";

// The Files tab: the session's folder as a tree, and a viewer for the file you pick:
// code with line numbers, Markdown read or as source, HTML and SVG drawn in the same
// sandbox as artifacts, images as images. Files the session changed carry a dot.

interface Props {
  sessionId: string;
  /** Paths the session changed, relative to its folder with "/" separators. */
  changed: Set<string>;
  /** A file to show, at a line: a file path clicked in a reply. */
  target?: FileTarget | null;
}

export function FilesPanel({ sessionId, changed, target }: Props) {
  const [selected, setSelected] = useState<{ path: string; line?: number; at?: number } | null>(target ?? null);
  useEffect(() => {
    if (target) setSelected(target);
  }, [target]);
  const [tick, setTick] = useState(0);
  // Folders with something changed inside them, so the dot shows on the way down.
  const changedDirs = useMemo(() => {
    const out = new Set<string>();
    for (const p of changed) {
      const parts = p.split("/");
      for (let i = 1; i < parts.length; i++) out.add(parts.slice(0, i).join("/"));
    }
    return out;
  }, [changed]);

  if (selected)
    return <FileViewer key={`${selected.path}:${selected.at ?? 0}`} sessionId={sessionId} path={selected.path} line={selected.line} onBack={() => setSelected(null)} />;
  return (
    <div className="files">
      <div className="files-bar">
        <span className="files-root">Folder</span>
        <button className="btn icon xs muted" aria-label="Refresh" title="Refresh" onClick={() => setTick((n) => n + 1)}>
          <RefreshCw size={13} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
      <ul className="tree" role="tree" aria-label="Files">
        <Dir key={tick} sessionId={sessionId} path="" depth={0} changed={changed} changedDirs={changedDirs} onPick={(path) => setSelected({ path })} />
      </ul>
    </div>
  );
}

function Dir({
  sessionId,
  path,
  depth,
  changed,
  changedDirs,
  onPick,
}: {
  sessionId: string;
  path: string;
  depth: number;
  changed: Set<string>;
  changedDirs: Set<string>;
  onPick: (path: string) => void;
}) {
  const [entries, setEntries] = useState<{ name: string; dir: boolean }[] | null>(null);
  const [more, setMore] = useState(0);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    let cancelled = false;
    workbenchApi
      .list(sessionId, path)
      .then((r) => !cancelled && (setEntries(r.entries), setMore(r.more)))
      .catch((err) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [sessionId, path]);
  const toggle = useCallback((name: string) => {
    setOpen((s) => {
      const next = new Set(s);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }, []);
  const pad = { paddingLeft: 8 + depth * 14 };
  if (error) return <li className="tree-note" style={pad}>{error}</li>;
  if (!entries)
    return depth === 0 ? (
      <li>
        <ListSkeleton label="Loading files" rows={6} />
      </li>
    ) : (
      <li className="tree-note" style={pad}>
        <Skeleton w="40%" h={9} />
      </li>
    );
  if (!entries.length && depth === 0)
    return (
      <li>
        <Empty compact Icon={FolderOpen} title="This folder is empty" />
      </li>
    );
  return (
    <>
      {entries.map((e) => {
        const p = path ? `${path}/${e.name}` : e.name;
        const isOpen = open.has(e.name);
        const mark = e.dir ? changedDirs.has(p) : changed.has(p);
        return (
          <li key={e.name} role="treeitem" aria-expanded={e.dir ? isOpen : undefined}>
            <button className="tree-row" style={pad} onClick={() => (e.dir ? toggle(e.name) : onPick(p))}>
              {e.dir ? (
                <>
                  <ChevronRight className={`chev ${isOpen ? "open" : ""}`} size={12} strokeWidth={1.75} aria-hidden="true" />
                  {isOpen ? <FolderOpen size={14} strokeWidth={1.75} aria-hidden="true" /> : <Folder size={14} strokeWidth={1.75} aria-hidden="true" />}
                </>
              ) : (
                <>
                  <span className="chev-space" />
                  <File size={14} strokeWidth={1.75} aria-hidden="true" />
                </>
              )}
              <span className="tree-name">{e.name}</span>
              {mark && (
                <span className="tree-dot" title="Changed in this session">
                  <span className="sr-only">changed in this session</span>
                </span>
              )}
            </button>
            {e.dir && isOpen && (
              <ul role="group">
                <Dir sessionId={sessionId} path={p} depth={depth + 1} changed={changed} changedDirs={changedDirs} onPick={onPick} />
              </ul>
            )}
          </li>
        );
      })}
      {more > 0 && <li className="tree-note" style={pad}>{more} more not shown</li>}
    </>
  );
}

const RENDERED = /\.(md|markdown|mdx|html?|svg)$/i;

/**
 * One file: a path inside the session's folder, or (pinned) the absolute path of a pinned
 * file, which may belong to another session's folder.
 */
export function FileViewer({
  sessionId,
  path,
  line,
  onBack,
  pinned,
}: {
  sessionId: string;
  path: string;
  /** Scroll to this line and mark it (a path like runner.ts:581 in a reply). */
  line?: number;
  onBack?: () => void;
  pinned?: boolean;
}) {
  const wb = useWorkbench();
  const [file, setFile] = useState<FileContent | null>(null);
  const [error, setError] = useState("");
  const [source, setSource] = useState(false);
  const [openError, setOpenError] = useState("");
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setError("");
    (pinned ? workbenchApi.pinnedFile(sessionId, path) : workbenchApi.file(sessionId, path))
      .then((f) => !cancelled && setFile(f))
      .catch((err) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [sessionId, path, pinned, tick]);
  // Asked for a line: show the source, since a line means nothing in a drawn page.
  const canRender = RENDERED.test(path) && !line;
  const kind = fileKind(path);
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const full = pinned ? path : file?.full;
  const pin = full ? ({ kind: "file", path: full, title: full.split(/[\\/]/).pop() || full } as const) : null;
  const isPinned = pin ? Boolean(wb?.isPinned(pinKey(pin))) : false;
  return (
    <div className="viewer">
      <div className="viewer-bar">
        {onBack && (
          <button className="btn icon xs muted" aria-label="Back to the folder" title="Back to the folder" onClick={onBack}>
            <ArrowLeft size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
        )}
        <span className="viewer-path" title={path}>
          {`‎${path}‎`}
        </span>
        {pin && wb && (
          <button
            className="btn icon xs muted"
            aria-pressed={isPinned}
            aria-label={isPinned ? "Unpin" : "Pin to every session's panel"}
            title={isPinned ? "Unpin" : "Pin to every session's panel"}
            onClick={() => wb.togglePin(pin)}
          >
            {isPinned ? <PinOff size={13} strokeWidth={1.75} aria-hidden="true" /> : <Pin size={13} strokeWidth={1.75} aria-hidden="true" />}
          </button>
        )}
        {kind && file?.kind === "text" && full && <FileActions path={full} kind={kind} compact />}
        {canRender && file?.kind === "text" && (
          <button className="btn icon xs muted" aria-pressed={source} aria-label="Show source" title="Show source" onClick={() => setSource(!source)}>
            <Code size={13} strokeWidth={1.75} aria-hidden="true" />
          </button>
        )}
        <button className="btn icon xs muted" aria-label="Reload" title="Reload" onClick={() => setTick((n) => n + 1)}>
          <RefreshCw size={13} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <button
          className="btn xs"
          disabled={!file}
          onClick={() => file && workbenchApi.open(sessionId, file.full, line).then(() => setOpenError("")).catch((err) => setOpenError(err.message))}
        >
          <ExternalLink size={13} strokeWidth={1.75} aria-hidden="true" />
          Open in editor
        </button>
      </div>
      {openError && <p className="wb-note error">{openError}</p>}
      <div className="viewer-body">
        {error ? (
          <p className="panel-empty">{error}</p>
        ) : !file ? (
          <CodeSkeleton label="Loading the file" />
        ) : file.kind === "image" ? (
          <div className="viewer-image">
            <img src={pinned ? workbenchApi.pinnedRawUrl(sessionId, path, file.mtimeMs) : workbenchApi.rawUrl(sessionId, path, file.mtimeMs)} alt={path} />
          </div>
        ) : file.kind === "binary" ? (
          <p className="panel-empty">This file isn't text.</p>
        ) : file.kind === "large" ? (
          <p className="panel-empty">This file is too big to show here ({Math.round(file.size / 1024)} KB).</p>
        ) : canRender && !source && (ext === "md" || ext === "markdown" || ext === "mdx") ? (
          <div className="ap-prose">
            <Markdown text={file.text ?? ""} />
          </div>
        ) : canRender && !source ? (
          <ArtifactFrame artifact={{ type: ext === "svg" ? "svg" : "html", content: file.text ?? "", title: path, toolId: `file:${path}:${file.mtimeMs}` }} />
        ) : (
          <Numbered text={file.text ?? ""} line={line} />
        )}
      </div>
    </div>
  );
}

function Numbered({ text, line }: { text: string; line?: number }) {
  const lines = useMemo(() => text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n"), [text]);
  const pre = useRef<HTMLPreElement>(null);
  // Bring the asked-for line to the middle of the view once the file is drawn.
  useEffect(() => {
    if (!line) return;
    pre.current?.querySelector(".code-line.hit")?.scrollIntoView({ block: "center" });
  }, [line, lines]);
  return (
    <pre className="art-code numbered viewer-code" ref={pre}>
      {lines.map((l, i) => (
        <span key={i} className={`code-line ${line === i + 1 ? "hit" : ""}`} aria-current={line === i + 1 ? "true" : undefined}>
          <span className="code-no" aria-hidden="true">
            {i + 1}
          </span>
          {l || " "}
          {"\n"}
        </span>
      ))}
    </pre>
  );
}
