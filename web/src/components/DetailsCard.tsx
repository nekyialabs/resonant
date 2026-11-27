import { useEffect, useRef, useState, type ReactNode } from "react";
import { Bot, Brain, Clock, ExternalLink, FileDiff, FolderTree, GitBranch, Layers, Server } from "lucide-react";
import { api, type ContextInfo } from "../api";
import { ContextBreakdown, ContextRow } from "./ContextGauge";
import type { Item, ToolItem } from "../transcript";
import { useWorkbench } from "../workbench";
import { workbenchApi } from "../workbenchApi";
import { useAgentName } from "../agent";

// The session details card (T3 Code's thread details card): which computer and folder,
// the branch, what changed, the kept artifacts and the subagents. It floats at the top
// right of the conversation and each row opens the matching side panel tab.

let hostname: Promise<string> | null = null;

interface Props {
  sessionId: string;
  cwd: string | null;
  branch: string | null;
  added: number;
  removed: number;
  files: number;
  items: Item[];
  onClose: () => void;
  /** The session's MCP servers and tool actions (SessionTools). */
  tools?: ReactNode;
  /** How full the context window was after the last turn. */
  context?: ContextInfo | null;
  onJumpTime?: () => void;
  /** Thinking is hidden in this session (the header's switch, here too for phones). */
  thinkingHidden?: boolean;
  onToggleThinking?: () => void;
}

export function DetailsCard({ sessionId, cwd, branch, added, removed, files, items, onClose, tools, context, onJumpTime, thinkingHidden, onToggleThinking }: Props) {
  const agent = useAgentName();
  const wb = useWorkbench();
  const [host, setHost] = useState("");
  const [error, setError] = useState("");
  const [ctxOpen, setCtxOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    hostname ??= api.info().then((r) => r.hostname);
    hostname.then(setHost).catch(() => {});
  }, []);
  // Close on Escape or a click elsewhere, like a menu.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element;
      if (!ref.current?.contains(t) && !t.closest?.("[data-details-toggle]")) onClose();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onDown);
    };
  }, [onClose]);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("button")?.focus();
  }, []);

  const agents = subagents(items);
  const running = agents.filter((a) => !a.result).length;
  const artifacts = [...(wb?.artifacts.entries() ?? [])];
  const go = (panel: string) => {
    wb?.openPanel(panel);
    onClose();
  };

  return (
    <div className="details" ref={ref} role="dialog" aria-label="Session details">
      <button className="d-row" onClick={() => go("files")} title={cwd ?? undefined}>
        <Server size={16} strokeWidth={1.75} aria-hidden="true" />
        <span className="d-main">{host || "This computer"}</span>
        <span className="end d-path">{cwd ? folderOf(cwd) : ""}</span>
        <FolderTree size={14} strokeWidth={1.75} aria-hidden="true" className="end-icon" />
      </button>
      {cwd && (
        <button
          className="d-row"
          onClick={() => {
            setError("");
            workbenchApi.open(sessionId, cwd).then(onClose).catch((err) => setError(err.message));
          }}
        >
          <ExternalLink size={16} strokeWidth={1.75} aria-hidden="true" />
          <span className="d-main">Open in editor</span>
        </button>
      )}
      {error && <p className="d-error">{error}</p>}
      <hr />
      {branch && (
        <div className="d-row static">
          <GitBranch size={16} strokeWidth={1.75} aria-hidden="true" />
          <span className="d-main mono">{branch}</span>
        </div>
      )}
      <button className="d-row" onClick={() => go("diff")}>
        <FileDiff size={16} strokeWidth={1.75} aria-hidden="true" />
        <span className="d-main">Changes</span>
        <span className="end">
          {files ? (
            <>
              <span className="add-n">+{added}</span>
              <span className="del-n">−{removed}</span>
            </>
          ) : (
            "none yet"
          )}
        </span>
      </button>
      {context && (
        <div className="d-ctx">
          {ctxOpen ? (
            <div className="d-ctx-break">
              <ContextBreakdown context={context} onClose={() => setCtxOpen(false)} />
            </div>
          ) : (
            <button type="button" className="d-ctx-toggle" aria-expanded={false} onClick={() => setCtxOpen(true)} title="What fills the context window">
              <ContextRow context={context} />
            </button>
          )}
        </div>
      )}
      {(onJumpTime || onToggleThinking) && <hr />}
      {onJumpTime && (
        <button className="d-row" onClick={() => (onClose(), onJumpTime())}>
          <Clock size={16} strokeWidth={1.75} aria-hidden="true" />
          <span className="d-main">Jump to a date or time</span>
        </button>
      )}
      {onToggleThinking && (
        <button className="d-row" role="switch" aria-checked={!thinkingHidden} onClick={onToggleThinking}>
          <Brain size={16} strokeWidth={1.75} aria-hidden="true" />
          <span className="d-main">{agent}'s thinking</span>
          <span className="end">{thinkingHidden ? "hidden" : "shown"}</span>
        </button>
      )}
      {artifacts.length > 0 && (
        <>
          <hr />
          <div className="cap">
            <span>Artifacts · {artifacts.length}</span>
          </div>
          {artifacts.slice(-5).map(([id, versions]) => (
            <button key={id} className="d-row" onClick={() => (wb?.openArtifact(id), onClose())}>
              <Layers size={16} strokeWidth={1.75} aria-hidden="true" className="amber" />
              <span className="d-main">{versions[versions.length - 1].title}</span>
              <span className="end">v{versions.length}</span>
            </button>
          ))}
        </>
      )}
      {tools}
      {agents.length > 0 && (
        <>
          <hr />
          <div className="cap">
            <span>
              Subagents · {running ? `${running} running` : `${agents.length} finished`}
            </span>
          </div>
          {agents.slice(-6).map((a) => (
            <div key={a.id} className="d-row static" title={String(a.input.prompt ?? "")}>
              <Bot size={16} strokeWidth={1.75} aria-hidden="true" className={a.result ? undefined : "amber"} />
              <span className={`d-main ${a.result ? "" : "shine"}`}>{String(a.input.description ?? "Subagent")}</span>
              <span className="end">{a.result ? (a.result.isError ? "failed" : steps(a)) : "running"}</span>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

function steps(a: ToolItem) {
  const n = a.children.filter((c) => c.kind === "tool").length;
  return n ? `${n} ${n === 1 ? "step" : "steps"}` : "done";
}

function subagents(items: Item[]): ToolItem[] {
  const out: ToolItem[] = [];
  const walk = (list: Item[]) => {
    for (const i of list) {
      if (i.kind !== "tool") continue;
      if (i.name === "Agent" || i.name === "Task") out.push(i);
      walk(i.children);
    }
  };
  walk(items);
  return out;
}

function folderOf(cwd: string) {
  const parts = cwd.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || cwd;
}

