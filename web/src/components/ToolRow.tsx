import { createContext, useContext, useEffect, useReducer, useState, type ComponentType } from "react";
import { BookOpen, Bot, Brain, ChevronRight, Compass, Eye, FilePlus, FolderGit2, FolderSearch, Globe, Hammer, ImagePlay, ListTodo, MessageCircleQuestion, MonitorCheck, Search, ShieldX, Sparkles, SquarePen, Terminal, type LucideProps, Wrench, X } from "lucide-react";
import type { BackgroundTask } from "../../../server/protocol";
import { BackgroundOutput } from "./BackgroundStrip";
import { clock } from "../agents";
import { ARTIFACT_TOOL, BACKGROUND_TOOL, EDIT_TOOLS, formatDuration, PREVIEW_TOOL, isSentFile, SPACE_TOOL, groupPictures, isClaudePage, toolSummary, type Blocked, type Item, type ToolItem } from "../transcript";
import { ArtifactBlock, ClaudePageBlock } from "./Artifacts";
import { SentFileBlock, SentPictures } from "./SentFile";
import { GifBlock } from "./Gif";
import { GIF_TOOL, gifOf } from "../gifs";
import { DiffView, diffForTool } from "./DiffView";
import { FileShowToggle, fileKind } from "./FileShow";
import { Markdown } from "./Markdown";
import { ModToolSite } from "./modSites";
import { useAgentName } from "../agent";
import { AGENT_TOOLS } from "../agents";
import { AgentRow } from "./AgentRow";
import { useFindReveal } from "./FindBar";

type Icon = ComponentType<LucideProps>;

/** What runs in the background now, and moving a running command there (from SessionView). */
export const RunningContext = createContext<{ background: BackgroundTask[]; onToBackground?: (toolUseId: string) => void }>({ background: [] });

/** Shell tools whose command can move to the background while it runs. */
const SHELLS = new Set(["Bash", "PowerShell"]);
/** A command running this long gets "Run in background". */
const OFFER_BACKGROUND_MS = 5000;
/** A finished step that took this long says how long. */
const SHOW_DURATION_MS = 5000;

/** Redraws once a second while `on`. */
function useTick(on: boolean) {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!on) return;
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [on]);
}

const ICONS: Record<string, Icon> = {
  Bash: Terminal,
  PowerShell: Terminal,
  BashOutput: Terminal,
  Read: Eye,
  Edit: SquarePen,
  MultiEdit: SquarePen,
  Write: FilePlus,
  NotebookEdit: BookOpen,
  Grep: Search,
  Glob: FolderSearch,
  WebFetch: Globe,
  WebSearch: Globe,
  TodoWrite: ListTodo,
  Agent: Bot,
  Task: Bot,
  Skill: Sparkles,
  AskUserQuestion: MessageCircleQuestion,
  [PREVIEW_TOOL]: MonitorCheck,
  [SPACE_TOOL]: Compass,
  [GIF_TOOL]: ImagePlay,
  EnterWorktree: FolderGit2,
  ExitWorktree: FolderGit2,
};

export function toolIcon(name: string): Icon {
  return ICONS[name] ?? (name.startsWith("mcp__") ? Hammer : Wrench);
}

const VERBS: Record<string, [done: string, running: string]> = {
  Bash: ["Ran", "Running"],
  PowerShell: ["Ran", "Running"],
  Read: ["Read", "Reading"],
  Edit: ["Edited", "Editing"],
  MultiEdit: ["Edited", "Editing"],
  Write: ["Wrote", "Writing"],
  NotebookEdit: ["Edited", "Editing"],
  Grep: ["Searched", "Searching"],
  Glob: ["Listed", "Listing"],
  WebFetch: ["Fetched", "Fetching"],
  WebSearch: ["Searched the web", "Searching the web"],
  TodoWrite: ["Updated the plan", "Updating the plan"],
  Agent: ["Agent", "Agent"],
  Task: ["Agent", "Agent"],
  Skill: ["Used skill", "Using skill"],
  AskUserQuestion: ["Asked you", "Asking you"],
  [PREVIEW_TOOL]: ["Checked", "Checking"],
  [SPACE_TOOL]: ["Looked around", "Looking around"],
  [GIF_TOOL]: ["Looked for a GIF", "Looking for a GIF"],
  [BACKGROUND_TOOL]: ["Changed the background", "Changing the background"],
  EnterWorktree: ["Moved into a worktree", "Moving into a worktree"],
  ExitWorktree: ["Left the worktree", "Leaving the worktree"],
};

export function verbFor(name: string, running: boolean) {
  const v = VERBS[name];
  if (v) return running ? v[1] : v[0];
  return name.replace(/^mcp__([^_]+(?:_[^_]+)*)__/, "$1 · ");
}

/** A short outcome on the right of a row, e.g. "12 lines" or "+6 −2". */
function outcome(tool: ToolItem): { text: string; tone?: "add" | "fail" } | null {
  const r = tool.result;
  if (EDIT_TOOLS.has(tool.name) && !r?.isError) {
    const d = diffForTool(tool.name, tool.input);
    return { text: `+${d.added} −${d.removed}`, tone: "add" };
  }
  if (!r) return null;
  if (r.blocked) return { text: "blocked", tone: "fail" };
  if (r.isError) return { text: "failed", tone: "fail" };
  if (tool.name === "Read") return { text: `${r.text.split("\n").length} lines` };
  if (tool.name === PREVIEW_TOOL) {
    const n = previewProblems(r.text);
    return n ? { text: `${n} ${n === 1 ? "problem" : "problems"}`, tone: "fail" } : { text: "no errors" };
  }
  if (tool.name === "Grep" || tool.name === "Glob") {
    const n = r.text.trim() ? r.text.trim().split("\n").length : 0;
    return { text: n === 0 ? "nothing found" : `${n} found` };
  }
  return null;
}

/** The rows of a turn's work: one muted line per tool, thought or aside. */
export function WorkList({ items, cwd, latestTodoId, live }: { items: Item[]; cwd: string | null; latestTodoId?: string | null; live?: boolean }) {
  return (
    <div className="work">
      {groupPictures(items).map((item) => {
        if (Array.isArray(item)) return <SentPictures key={item[0].key} tools={item} />;
        switch (item.kind) {
          case "tool":
            if (item.name === "TodoWrite" && item.id === latestTodoId) return <PlanCard key={item.key} todos={item.input.todos} />;
            if (item.name === ARTIFACT_TOOL) return <ArtifactBlock key={item.key} tool={item} />;
            if (isSentFile(item.name)) return <SentFileBlock key={item.key} tool={item} />;
            if (gifOf(item)) return <GifBlock key={item.key} tool={item} />;
            if (isClaudePage(item)) return <ClaudePageBlock key={item.key} tool={item} />;
            if (AGENT_TOOLS.has(item.name))
              return (
                <ModToolSite key={item.key} tool={item}>
                  <AgentRow tool={item} cwd={cwd} />
                </ModToolSite>
              );
            return <ToolRow key={item.key} tool={item} cwd={cwd} />;
          case "thinking":
            return <ThoughtRow key={item.key} itemKey={item.key} text={item.text} />;
          case "assistant":
            return (
              <div key={item.key} className={live ? "a-prose" : "w-prose"} data-uuid={item.uuid} data-find-key={item.key}>
                <Markdown text={item.text} />
              </div>
            );
          case "notice":
            return (
              <p key={item.key} className="notice" data-find-key={item.key}>
                {item.text}
              </p>
            );
          default:
            return null;
        }
      })}
    </div>
  );
}

function ToolRow({ tool, cwd }: { tool: ToolItem; cwd: string | null }) {
  const [open, setOpen] = useState(false);
  const running = !tool.result;
  const failed = Boolean(tool.result?.isError);
  const { background, onToBackground } = useContext(RunningContext);
  const agent = useAgentName();
  // A command that went on in the background: its result came at once, but it still runs.
  const bg = SHELLS.has(tool.name) || tool.name === "Monitor" ? background.find((b) => b.toolUseId === tool.id) : undefined;
  const wasBackground = !bg && (tool.input.run_in_background === true || /^Command running in background/i.test(tool.result?.text ?? ""));
  useTick(running && Boolean(tool.startedAt));
  const elapsed = running && tool.startedAt ? Date.now() - tool.startedAt : 0;
  const took = !running && tool.startedAt && tool.endedAt && !bg && !wasBackground ? tool.endedAt - tool.startedAt : 0;
  const Icon = toolIcon(tool.name);
  const summary = tool.name === PREVIEW_TOOL ? previewSummary(tool.input) : toolSummary(tool.name, tool.input, cwd);
  const out = outcome(tool);
  const blocked = tool.result?.blocked;
  useFindReveal(tool.key, "item", () => setOpen(true));
  return (
    <ModToolSite tool={tool}>
      <div className={`w-item ${failed ? "fail" : ""}`} data-find-key={tool.key}>
        <button className="w-row" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon className="w-icon" size={16} strokeWidth={1.75} aria-hidden="true" />
          <span className="lab">
            <b className={`w-verb${running ? " shine" : ""}`}>{verbFor(tool.name, running)}</b>
            {summary && <code>{summary}</code>}
            {/* Tools whose verb reads the same either way (Agent, MCP) still say they're running. */}
            {running && verbFor(tool.name, true) === verbFor(tool.name, false) && <span className="sr-only">, running</span>}
          </span>
          {took >= SHOW_DURATION_MS && tool.name !== "Agent" && tool.name !== "Task" && <span className="w-time">{formatDuration(took)}</span>}
          {bg ? (
            <span className="w-out bg">
              <span className="bg-dot" aria-hidden="true" />
              in the background
            </span>
          ) : wasBackground ? (
            <span className="w-out">ran in the background</span>
          ) : (
            out && (
              <span className={`w-out ${out.tone ?? ""}`}>
                {out.tone === "fail" && <X size={12} strokeWidth={2} aria-hidden="true" />}
                {out.tone === "add" ? <DiffStat text={out.text} /> : out.text}
              </span>
            )
          )}
          {running && elapsed >= 1000 && (
            <span className="w-time live" aria-label={`running for ${formatDuration(elapsed)}`}>
              {clock(elapsed)}
            </span>
          )}
          <ChevronRight className="chev" size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
        {running && SHELLS.has(tool.name) && onToBackground && elapsed >= OFFER_BACKGROUND_MS && (
          <p className="w-actions">
            <button type="button" className="inline-btn" onClick={() => onToBackground(tool.id)} title={`Let it run in the background so ${agent} can carry on`}>
              Run in background
            </button>
          </p>
        )}
        {blocked && <BlockedLine blocked={blocked} />}
        {tool.name === PREVIEW_TOOL && tool.result?.images?.[0] && <PreviewShot src={tool.result.images[0]} label={summary} />}
        {open && <ToolBody tool={tool} cwd={cwd} />}
        {open && bg && (
          <div className="w-body">
            <BackgroundOutput task={bg} />
          </div>
        )}
      </div>
    </ModToolSite>
  );
}

/** What a preview check looked at, for its row. */
function previewSummary(input: Record<string, unknown>): string {
  const what = typeof input.url === "string" ? input.url.replace(/^https?:\/\//, "") : typeof input.file === "string" ? input.file : input.artifact ? "an artifact" : "a page";
  return input.device === "phone" ? `${what} on a phone` : what;
}

/** Errors plus failed requests in a preview check's report. */
export function previewProblems(text: string): number {
  let n = 0;
  for (const m of text.matchAll(/^(Errors|Failed requests) \((\d+)\):/gm)) n += Number(m[2]);
  return n;
}

/** The screenshot Claude got from a preview check: small under the row, bigger on a click. */
function PreviewShot({ src, label }: { src: string; label: string }) {
  const agent = useAgentName();
  const [big, setBig] = useState(false);
  return (
    <button className={`w-shot ${big ? "big" : ""}`} aria-expanded={big} title={big ? "Smaller" : "Larger"} onClick={() => setBig(!big)}>
      <img src={src} alt={`What ${agent} saw: ${label}`} loading="lazy" />
    </button>
  );
}

/** Why a hook or a mod stopped the call: shown under the row without opening it. */
function BlockedLine({ blocked }: { blocked: Blocked }) {
  const by = blocked.plugin ? `Blocked by ${blocked.plugin}` : "Blocked by a hook";
  return (
    <p className="w-blocked" title={`${by}: ${blocked.reason}`}>
      <ShieldX size={13} strokeWidth={1.75} aria-hidden="true" />
      <span>
        <b>{by}</b>
        <span className="sep">·</span>
        {blocked.reason}
      </span>
    </p>
  );
}

function DiffStat({ text }: { text: string }) {
  const [a, d] = text.split(" ");
  return (
    <>
      <span className="add-n">{a}</span> <span className="del-n">{d}</span>
    </>
  );
}

function ThoughtRow({ itemKey, text }: { itemKey: string; text: string }) {
  const [open, setOpen] = useState(false);
  const first = text.trim().split("\n").find((l) => l.trim()) ?? "";
  useFindReveal(itemKey, "item", () => setOpen(true));
  return (
    <div className="w-item" data-find-key={itemKey}>
      <button className="w-row" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Brain className="w-icon" size={16} strokeWidth={1.75} aria-hidden="true" />
        <span className="lab">
          <b className="w-verb">Thought</b>
          <span className="w-preview">{first.replace(/[*_`#]/g, "")}</span>
        </span>
        <ChevronRight className="chev" size={14} strokeWidth={1.75} aria-hidden="true" />
      </button>
      {open && <div className="w-thought">{text}</div>}
    </div>
  );
}

function ToolBody({ tool }: { tool: ToolItem; cwd: string | null }) {
  // A refused call never ran: show what it asked to do, and no output (the reason is on the row).
  const r = tool.result?.blocked ? null : tool.result;
  if (tool.result?.blocked && !EDIT_TOOLS.has(tool.name)) {
    const asked = typeof tool.input.command === "string" ? tool.input.command : JSON.stringify(tool.input, null, 2);
    return (
      <div className="w-body">
        <pre className="w-cmd">{asked}</pre>
      </div>
    );
  }
  if (EDIT_TOOLS.has(tool.name)) {
    const file = String(tool.input.file_path ?? "");
    const diff = <DiffView name={tool.name} input={tool.input} />;
    return (
      <div className="w-body flush">
        {fileKind(file) && r && !r.isError && tool.name !== "NotebookEdit" ? (
          <FileShowToggle path={file} written={tool.name === "Write" && typeof tool.input.content === "string" ? tool.input.content : undefined} changes={diff} />
        ) : (
          diff
        )}
        {r?.isError && <pre className="w-out-text error">{r.text}</pre>}
      </div>
    );
  }
  if (tool.name === "Bash" || tool.name === "PowerShell") {
    return (
      <div className="w-body">
        <pre className="w-cmd">{String(tool.input.command ?? "")}</pre>
        {r && <pre className={`w-out-text ${r.isError ? "error" : ""}`}>{tail(r.text, 200) || "(no output)"}</pre>}
      </div>
    );
  }
  if (tool.name === PREVIEW_TOOL) {
    return <div className="w-body">{r ? <pre className={`w-out-text ${r.isError ? "error" : ""}`}>{r.text.replace(/\n?\[image\]/g, "")}</pre> : <p className="muted small">Rendering…</p>}</div>;
  }
  if (tool.name === "Read") {
    return <div className="w-body">{r ? <pre className="w-out-text">{clip(r.text, 6000)}</pre> : <p className="muted small">Reading…</p>}</div>;
  }
  return (
    <div className="w-body">
      <pre className="w-cmd">{JSON.stringify(tool.input, null, 2)}</pre>
      {r && <pre className={`w-out-text ${r.isError ? "error" : ""}`}>{clip(r.text, 6000)}</pre>}
    </div>
  );
}

function PlanCard({ todos }: { todos: unknown }) {
  const list = Array.isArray(todos) ? (todos as { content: string; status: string; activeForm?: string }[]) : [];
  const done = list.filter((t) => t.status === "completed").length;
  return (
    <div className="plan">
      <div className="plan-head">
        <ListTodo size={14} strokeWidth={1.75} aria-hidden="true" />
        Plan · {done} of {list.length} done
      </div>
      <ul>
        {list.map((t, i) => (
          <li key={i} className={`plan-item ${t.status}`}>
            <span className="plan-mark" aria-hidden="true">{t.status === "completed" ? "✓" : t.status === "in_progress" ? "›" : "○"}</span>
            {t.status === "in_progress" && t.activeForm ? t.activeForm : t.content}
          </li>
        ))}
      </ul>
    </div>
  );
}

function clip(s: string, n: number) {
  return s.length > n ? s.slice(0, n) + `\n… ${s.length - n} more characters` : s;
}
function tail(s: string, lines: number) {
  const all = s.split("\n");
  return all.length > lines ? `… ${all.length - lines} earlier lines\n` + all.slice(-lines).join("\n") : s;
}
