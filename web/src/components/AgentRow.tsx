import { useEffect, useRef, useState } from "react";
import { Bot, Check, ChevronRight, CornerDownRight, PanelRight, Square, X } from "lucide-react";
import { OPEN_AGENT_EVENT, agentView, clock, openAgent, openAgentInPanel, tokens, useAgents, type AgentTask, type AgentView } from "../agents";
import { modelName, type ToolItem } from "../transcript";
import { Markdown } from "./Markdown";
import { WorkList } from "./ToolRow";
import { useFindReveal } from "./FindBar";
import "../agents.css";

/** An agent row asked to open before it was on screen (inside a folded turn): it opens on mount. */
let openOnMount: string | null = null;
if (typeof window !== "undefined") window.addEventListener(OPEN_AGENT_EVENT, (e) => (openOnMount = (e as CustomEvent<string>).detail));

/** Re-render every second while `on`, for clocks. */
export function useTick(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

/**
 * A background agent's steps don't stream to the page: read them from its file while it's
 * shown, and again every few seconds while it works.
 */
export function useAgentSteps(tool: ToolItem, v: AgentView, shown: boolean): void {
  const load = useAgents()?.loadSteps;
  const running = v.state === "running";
  const needSteps = shown && load && v.background && (running || tool.children.length === 0);
  useEffect(() => {
    if (!needSteps) return;
    let stop = false;
    const go = () => void load(tool.id).finally(() => !stop && running && (timer = setTimeout(go, 4000)));
    let timer: ReturnType<typeof setTimeout> | undefined;
    go();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [needSteps, running, load, tool.id]);
}

/** "0:12" while it works, how long it took once done. */
export function agentTime(v: AgentView, now: number): string | null {
  return v.state === "running" && v.startedAt !== null ? clock(now - v.startedAt) : v.durationMs ? clock(v.durationMs) : null;
}

/** "4 tools · 38 s", or "failed" / "stopped". */
export function agentOutcome(v: AgentView, time: string | null): string {
  const toolsText = v.tools ? `${v.tools} ${v.tools === 1 ? "tool" : "tools"}` : null;
  return v.state === "failed" ? "failed" : v.state === "stopped" ? "stopped" : [toolsText, time].filter(Boolean).join(" · ");
}

/**
 * One subagent: which agent it is and on which model, how far it got, and once opened what
 * it was asked, its steps, and its report.
 */
export function AgentRow({ tool, cwd }: { tool: ToolItem; cwd: string | null }) {
  const ctx = useAgents();
  const task = ctx?.byTool.get(tool.id) ?? null;
  const v = agentView(tool, task, ctx?.busy ?? false);
  const running = v.state === "running";
  const now = useTick(running && v.startedAt !== null);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  // The strip's View: open and scroll here.
  useEffect(() => {
    const show = () => {
      openOnMount = null;
      setOpen(true);
      requestAnimationFrame(() => box.current?.scrollIntoView({ block: "center", behavior: "smooth" }));
    };
    if (openOnMount === tool.id) show();
    const on = (e: Event) => (e as CustomEvent<string>).detail === tool.id && show();
    window.addEventListener(OPEN_AGENT_EVENT, on);
    return () => window.removeEventListener(OPEN_AGENT_EVENT, on);
  }, [tool.id]);

  useFindReveal(tool.key, "item", () => setOpen(true));
  useAgentSteps(tool, v, open);
  const time = agentTime(v, now);
  const out = agentOutcome(v, time);

  return (
    <div ref={box} className={`w-item ag ${running ? "running" : ""} ${v.state === "failed" ? "fail" : ""}`} data-agent={tool.id} data-find-key={tool.key}>
      <button className="w-row ag-row" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Bot className={`w-icon ${running ? "amber" : ""}`} size={16} strokeWidth={1.75} aria-hidden="true" />
        <span className="lab">
          <b className={running ? "shine" : undefined}>{v.description}</b>
          {v.type && <span className="ag-chip kind">{v.type}</span>}
          {v.model && <span className="ag-chip model">{v.model}</span>}
          <span className="sr-only">{running ? (v.background ? ", working in the background" : ", working") : `, ${v.state === "done" ? "finished" : v.state}`}</span>
        </span>
        {out && (
          <span className={`w-out ${v.state === "failed" || v.state === "stopped" ? "fail" : ""}`}>
            {running && <span className="ag-dot" aria-hidden="true" />}
            {(v.state === "failed" || v.state === "stopped") && <X size={12} strokeWidth={2} aria-hidden="true" />}
            {out}
          </span>
        )}
        <ChevronRight className="chev" size={14} strokeWidth={1.75} aria-hidden="true" />
      </button>
      {running && (v.now || v.background) && (
        <div className="ag-now">
          <CornerDownRight size={13} strokeWidth={1.75} aria-hidden="true" />
          <span>{[v.background ? "In the background" : null, v.now].filter(Boolean).join(" · ")}</span>
        </div>
      )}
      {open && <AgentBody tool={tool} v={v} cwd={cwd} time={time} />}
    </div>
  );
}

export function AgentBody({ tool, v, cwd, time, inPanel = false }: { tool: ToolItem; v: AgentView; cwd: string | null; time: string | null; inPanel?: boolean }) {
  const ctx = useAgents();
  const [more, setMore] = useState(inPanel);
  const prompt = typeof tool.input.prompt === "string" ? tool.input.prompt.trim() : "";
  // The report has its own card: leave its last message out of the steps.
  let steps = tool.children;
  const last = steps[steps.length - 1];
  if (v.report && last?.kind === "assistant" && last.text.trim() === v.report.trim()) steps = steps.slice(0, -1);
  const failed = v.state === "failed" && tool.result?.isError ? tool.result.text : null;
  const model = v.model ? (tool.facts?.model && /\d/.test(tool.facts.model) ? modelName(tool.facts.model) : cap(v.model)) : null;
  return (
    <div className="w-body agent ag-body">
      {prompt && (
        <div className="ag-brief">
          <span className="ag-cap">Asked</span>
          <p className={more ? "all" : undefined}>{prompt}</p>
          {prompt.length > 180 && !inPanel && (
            <button className="inline-btn muted ag-more" onClick={() => setMore(!more)}>
              {more ? "Less" : "More"}
            </button>
          )}
        </div>
      )}
      {steps.length > 0 && <WorkList items={steps} cwd={cwd} />}
      {v.state === "running" && steps.length === 0 && <p className="muted small ag-wait">{v.background ? "Its steps show here as it works." : "Starting…"}</p>}
      {v.report && v.state !== "running" && (
        <div className="ag-report">
          <div className="ag-cap">
            <Check size={12} strokeWidth={2} aria-hidden="true" /> Report
          </div>
          <Markdown text={v.report} />
        </div>
      )}
      {failed && <pre className="w-out-text error">{failed.length > 4000 ? failed.slice(0, 4000) + "…" : failed}</pre>}
      <div className="ag-foot">
        {model && <span>{model}</span>}
        {v.tools > 0 && <span>{v.tools} {v.tools === 1 ? "tool" : "tools"}</span>}
        {time && <span>{time}</span>}
        {v.tokens ? <span>{tokens(v.tokens)}{v.state === "running" ? " so far" : ""}</span> : null}
        <span className="grow" />
        {!inPanel && (
          <button className="inline-btn muted ag-stop" onClick={() => openAgentInPanel(tool.id)} title="Show this agent in the side panel">
            <PanelRight size={12} strokeWidth={1.75} aria-hidden="true" />
            Open in panel
          </button>
        )}
        {v.state === "running" && v.task && ctx && <StopButton task={v.task} onStop={ctx.stop} />}
      </div>
    </div>
  );
}

function StopButton({ task, onStop }: { task: AgentTask; onStop: (taskId: string) => void }) {
  const [asked, setAsked] = useState(false);
  return (
    <button className="inline-btn muted ag-stop" disabled={asked} onClick={() => (setAsked(true), onStop(task.taskId))}>
      <Square size={11} strokeWidth={2} aria-hidden="true" />
      {asked ? "Stopping…" : "Stop"}
    </button>
  );
}

function cap(s: string) {
  return s[0].toUpperCase() + s.slice(1);
}

/**
 * Above the composer while subagents work, even after Claude's turn has ended: how many,
 * which, for how long, with View and Stop.
 */
export function AgentStrip({ tasks, onStop }: { tasks: AgentTask[]; onStop: (taskId: string) => void }) {
  const running = tasks.filter((t) => t.status === "running");
  const now = useTick(running.length > 0);
  const [stopping, setStopping] = useState<Set<string>>(new Set());
  if (!running.length) return null;
  const first = running.reduce((a, b) => (b.startedAt < a.startedAt ? b : a));
  const names = running.length === 1 ? first.description : `${running[0].description}${running.length > 2 ? ` and ${running.length - 1} more` : `, ${running[1].description}`}`;
  const stop = () => {
    const ids = running.map((t) => t.taskId);
    setStopping(new Set(ids));
    for (const id of ids) onStop(id);
  };
  const allStopping = running.every((t) => stopping.has(t.taskId));
  return (
    <div className="ag-strip" role="status">
      <span className="ag-dot" aria-hidden="true" />
      <span className="who">
        <b>{running.length === 1 ? "1 agent working" : `${running.length} agents working`}</b>
        <span className="sep desc-sep" aria-hidden="true">·</span>
        <span className="desc">{names}</span>
        <span className="sep" aria-hidden="true">·</span>
        <span className="t">{clock(now - first.startedAt)}</span>
      </span>
      {first.toolUseId && (
        <button className="inline-btn" onClick={() => openAgent(first.toolUseId!)}>
          View
        </button>
      )}
      <span className="sep" aria-hidden="true">·</span>
      <button className="inline-btn muted ag-stop" disabled={allStopping} onClick={stop} title={running.length > 1 ? "Stop every agent that's working. Claude carries on." : "Stop this agent. Claude carries on."}>
        <Square size={11} strokeWidth={2} aria-hidden="true" />
        {allStopping ? "Stopping…" : running.length > 1 ? "Stop all" : "Stop"}
      </button>
    </div>
  );
}

/** "Review passkey sign-in reported back · 3 tools · 1:34": where a background agent's report reached Claude. */
export function AgentBackLine({ tool, description, status }: { tool: ToolItem; description: string; status: "completed" | "failed" | "stopped" }) {
  const ctx = useAgents();
  const v = agentView(tool, ctx?.byTool.get(tool.id) ?? null, false);
  const verb = status === "completed" ? "reported back" : status === "failed" ? "failed" : "was stopped";
  const stats = [v.tools ? `${v.tools} ${v.tools === 1 ? "tool" : "tools"}` : null, v.durationMs && v.durationMs >= 1000 ? clock(v.durationMs) : null].filter(Boolean);
  return (
    <p className={`ag-back ${status}`}>
      {status === "completed" ? <Check size={13} strokeWidth={2} aria-hidden="true" /> : <X size={13} strokeWidth={2} aria-hidden="true" />}
      <button className="inline-btn" onClick={() => openAgent(tool.id)}>
        {description}
      </button>
      <span>{verb}</span>
      {stats.map((s) => (
        <span key={s} className="ag-back-stat">
          · {s}
        </span>
      ))}
    </p>
  );
}
