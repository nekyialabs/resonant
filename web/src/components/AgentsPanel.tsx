import { useMemo } from "react";
import { ArrowLeft, Bot, X } from "lucide-react";
import { agentView, useAgents } from "../agents";
import type { ToolItem, Transcript } from "../transcript";
import { AgentBody, agentOutcome, agentTime, useAgentSteps, useTick } from "./AgentRow";
import { Empty } from "./ui/Empty";

/**
 * The side panel's Agents tab: every agent in the session, working ones first, and one
 * agent in full (what it was asked, every step, its report, Stop) when picked.
 */
export function AgentsPanel({
  transcript,
  version,
  cwd,
  picked,
  onPick,
}: {
  transcript: Transcript;
  version: number;
  cwd: string | null;
  picked: string | null;
  onPick: (toolUseId: string | null) => void;
}) {
  const ctx = useAgents();
  const tools = useMemo(() => transcript.agents(), [transcript, version]);
  const shown = picked ? tools.find((t) => t.id === picked) : undefined;
  if (shown) return <AgentDetail tool={shown} cwd={cwd} onBack={() => onPick(null)} />;
  if (!tools.length) {
    return (
      <Empty compact Icon={Bot} title="No agents yet">
        Agents Claude sends off in this session show up here, with everything they did.
      </Empty>
    );
  }
  const busy = ctx?.busy ?? false;
  const views = tools.map((tool) => ({ tool, v: agentView(tool, ctx?.byTool.get(tool.id) ?? null, busy) }));
  const working = views.filter((x) => x.v.state === "running");
  const rest = views.filter((x) => x.v.state !== "running").reverse();
  return (
    <div className="agp">
      {working.length > 0 && <AgentList title="Working" items={working} onPick={onPick} />}
      {rest.length > 0 && <AgentList title={working.length ? "Earlier" : "In this session"} items={rest} onPick={onPick} />}
    </div>
  );
}

function AgentList({ title, items, onPick }: { title: string; items: { tool: ToolItem; v: ReturnType<typeof agentView> }[]; onPick: (id: string) => void }) {
  const now = useTick(items.some((x) => x.v.state === "running"));
  return (
    <section className="agp-group">
      <h3 className="agp-cap">{title}</h3>
      <ul className="agp-list">
        {items.map(({ tool, v }) => {
          const out = agentOutcome(v, agentTime(v, now));
          const bad = v.state === "failed" || v.state === "stopped";
          return (
            <li key={tool.id}>
              <button className="agp-item" onClick={() => onPick(tool.id)}>
                <Bot className={`agp-ic ${v.state === "running" ? "amber" : ""}`} size={15} strokeWidth={1.75} aria-hidden="true" />
                <span className="agp-main">
                  <span className="agp-name">{v.description}</span>
                  <span className="agp-meta">
                    {v.type && <span className="ag-chip kind">{v.type}</span>}
                    {v.model && <span className="ag-chip model">{v.model}</span>}
                    <span className={`agp-out ${bad ? "fail" : ""}`}>
                      {v.state === "running" && <span className="ag-dot" aria-hidden="true" />}
                      {bad && <X size={11} strokeWidth={2} aria-hidden="true" />}
                      {out || (v.state === "running" ? "starting" : "")}
                    </span>
                  </span>
                  {v.state === "running" && v.now && <span className="agp-now">{v.now}</span>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function AgentDetail({ tool, cwd, onBack }: { tool: ToolItem; cwd: string | null; onBack: () => void }) {
  const ctx = useAgents();
  const v = agentView(tool, ctx?.byTool.get(tool.id) ?? null, ctx?.busy ?? false);
  const now = useTick(v.state === "running" && v.startedAt !== null);
  useAgentSteps(tool, v, true);
  const time = agentTime(v, now);
  const bad = v.state === "failed" || v.state === "stopped";
  return (
    <div className="agp agp-detail">
      <button className="inline-btn muted agp-back" onClick={onBack}>
        <ArrowLeft size={13} strokeWidth={1.75} aria-hidden="true" />
        All agents
      </button>
      <div className="agp-head">
        <Bot className={`agp-ic ${v.state === "running" ? "amber" : ""}`} size={18} strokeWidth={1.75} aria-hidden="true" />
        <h2 className="agp-title">{v.description}</h2>
      </div>
      <div className="agp-meta">
        {v.type && <span className="ag-chip kind">{v.type}</span>}
        {v.model && <span className="ag-chip model">{v.model}</span>}
        <span className={`agp-out ${bad ? "fail" : ""}`}>
          {v.state === "running" && <span className="ag-dot" aria-hidden="true" />}
          {v.state === "running" ? (v.background ? "Working in the background" : "Working") : v.state === "done" ? "Finished" : v.state === "failed" ? "Failed" : "Stopped"}
        </span>
      </div>
      <AgentBody tool={tool} v={v} cwd={cwd} time={time} inPanel />
    </div>
  );
}
