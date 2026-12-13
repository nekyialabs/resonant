import { useEffect, useRef, useState, type ReactNode } from "react";
import { Bot, Brain, ChevronDown, Clock, Coins, Gauge, ExternalLink, FileDiff, FileDown, FolderGit2, FolderTree, GitBranch, Layers, Palette, Puzzle, Search, Server } from "lucide-react";
import { api, type ContextInfo, type SessionUsage } from "../api";
import { UsageBreakdown, dollars } from "./Usage";
import { ContextBreakdown, ContextRow } from "./ContextGauge";
import { lastTurnSpeed, speedText, type Item, type ToolItem } from "../transcript";
import { useWorkbench } from "../workbench";
import { workbenchApi } from "../workbenchApi";
import { useAgentName } from "../agent";
import { agentView, openAgent, useAgents, type AgentView } from "../agents";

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
  /** Find in this conversation (the header's search button, here too for phones). */
  onFind?: () => void;
  /** Thinking is hidden in this session (the header's switch, here too for phones). */
  thinkingHidden?: boolean;
  onToggleThinking?: () => void;
  /** Opens the Git card (commit, push, pull request): the branch row becomes a button. */
  onGit?: () => void;
  /** The session works in a git worktree: the branch row says so. */
  inWorktree?: boolean;
  /** What waits in git, shown at the end of the branch row. */
  gitNote?: string;
  /** Phone only (the header has chips for these on a wider screen): the cost so far, ... */
  usage?: SessionUsage | null;
  onOpenUsage?: () => void;
  /** ... the Mods section's switch, ... */
  mods?: { count: number; shown: boolean; onToggle: () => void } | null;
  /** ... and a mod's theme switch. */
  theme?: { label: string; on: boolean; onToggle: () => void } | null;
  /** Export the whole conversation. */
  onExport?: (format: "md" | "html") => void;
  /** The conversation's background picture (backdrop.tsx). */
  backdrop?: ReactNode;
}

export function DetailsCard({ sessionId, cwd, branch, added, removed, files, items, onClose, tools, context, onJumpTime, onFind, thinkingHidden, onToggleThinking, onGit, gitNote, inWorktree, usage, onOpenUsage, mods, theme, onExport, backdrop }: Props) {
  const agent = useAgentName();
  const wb = useWorkbench();
  const [host, setHost] = useState("");
  const [error, setError] = useState("");
  const [ctxOpen, setCtxOpen] = useState(false);
  const [costOpen, setCostOpen] = useState(false);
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

  const speed = lastTurnSpeed(items);
  const agents = subagents(items);
  const agentCtx = useAgents();
  const views = new Map<string, AgentView>(agents.map((a) => [a.id, agentView(a, agentCtx?.byTool.get(a.id) ?? null, agentCtx?.busy ?? false)]));
  const running = agents.filter((a) => views.get(a.id)?.state === "running").length;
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
      {branch &&
        (onGit ? (
          <button className="d-row" onClick={onGit} aria-label={`Git${inWorktree ? ", in a worktree" : ""}: ${branch}${gitNote ? `, ${gitNote}` : ""}`}>
            {inWorktree ? <FolderGit2 size={16} strokeWidth={1.75} aria-hidden="true" className="git-wt-ic" /> : <GitBranch size={16} strokeWidth={1.75} aria-hidden="true" />}
            <span className="d-main mono">{branch}</span>
            {gitNote && <span className="end">{gitNote}</span>}
          </button>
        ) : (
          <div className="d-row static">
            <GitBranch size={16} strokeWidth={1.75} aria-hidden="true" />
            <span className="d-main mono">{branch}</span>
          </div>
        ))}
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
      {usage && usage.messages > 0 && (
        <>
          <button type="button" className="d-row d-phone" aria-expanded={costOpen} onClick={() => setCostOpen(!costOpen)}>
            <Coins size={16} strokeWidth={1.75} aria-hidden="true" />
            <span className="d-main">Cost so far</span>
            <span className="end">
              ~{dollars(usage.costUsd)}
              <ChevronDown size={14} strokeWidth={1.75} aria-hidden="true" className={costOpen ? "d-flip" : undefined} />
            </span>
          </button>
          {costOpen && (
            <div className="d-usage d-phone">
              <UsageBreakdown usage={usage} onOpenTotals={() => (onClose(), onOpenUsage?.())} />
            </div>
          )}
        </>
      )}
      {speed && (
        <div className="d-row static d-speed" title={speed.tokens ? `${speed.tokens.toLocaleString("en-GB")} tokens written${speed.perSecond ? ", counted per second while the model was answering" : ""}` : undefined}>
          <Gauge size={16} strokeWidth={1.75} aria-hidden="true" />
          <span className="d-main">Last turn</span>
          <span className="end">{speedText(speed)}</span>
        </div>
      )}
      {(onFind || onJumpTime || onToggleThinking) && <hr />}
      {onFind && (
        <button className="d-row" onClick={() => (onClose(), onFind())}>
          <Search size={16} strokeWidth={1.75} aria-hidden="true" />
          <span className="d-main">Find in this conversation</span>
        </button>
      )}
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
      {onExport && (
        <div className="d-row static d-export">
          <FileDown size={16} strokeWidth={1.75} aria-hidden="true" />
          <span className="d-main">Export</span>
          <span className="end d-export-btns">
            <button type="button" className="btn xs" onClick={() => (onExport("md"), onClose())} title="The whole conversation as a Markdown file">
              Markdown
            </button>
            <button type="button" className="btn xs" onClick={() => (onExport("html"), onClose())} title="The whole conversation as one web page you can open anywhere">
              Web page
            </button>
          </span>
        </div>
      )}
      {backdrop}
      {mods && mods.count > 0 && (
        <button className="d-row d-phone" role="switch" aria-checked={mods.shown} onClick={mods.onToggle}>
          <Puzzle size={16} strokeWidth={1.75} aria-hidden="true" />
          <span className="d-main">Mods section · {mods.count}</span>
          <span className="end">{mods.shown ? "shown" : "hidden"}</span>
        </button>
      )}
      {theme && (
        <button className="d-row d-phone" role="switch" aria-checked={theme.on} onClick={theme.onToggle}>
          <Palette size={16} strokeWidth={1.75} aria-hidden="true" />
          <span className="d-main">{theme.label} theme</span>
          <span className="end">{theme.on ? "on" : "off"}</span>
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
          {agents.slice(-6).map((a) => {
            const v = views.get(a.id)!;
            const on = v.state === "running";
            return (
              <button key={a.id} className="d-row" title={String(a.input.prompt ?? "")} onClick={() => openAgent(a.id)}>
                <Bot size={16} strokeWidth={1.75} aria-hidden="true" className={on ? "amber" : undefined} />
                <span className={`d-main ${on ? "shine" : ""}`}>{v.description}</span>
                <span className="end">{on ? "running" : v.state === "done" ? (v.type ?? steps(a)) : v.state}</span>
              </button>
            );
          })}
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

