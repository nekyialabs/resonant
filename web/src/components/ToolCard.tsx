import { useState } from "react";
import { EDIT_TOOLS, shortPath, toolSummary, type Item, type ToolItem } from "../transcript";
import { DiffView, diffForTool } from "./DiffView";
import { ItemList } from "./ItemList";

const VERBS: Record<string, string> = {
  Bash: "Ran",
  PowerShell: "Ran",
  Read: "Read",
  Edit: "Edited",
  MultiEdit: "Edited",
  Write: "Wrote",
  NotebookEdit: "Edited",
  Grep: "Searched",
  Glob: "Listed",
  WebFetch: "Fetched",
  WebSearch: "Searched the web",
  TodoWrite: "Updated the plan",
  Agent: "Agent",
  Task: "Agent",
  Skill: "Used skill",
};

function statusOf(tool: ToolItem): "running" | "done" | "failed" {
  if (!tool.result) return "running";
  return tool.result.isError ? "failed" : "done";
}

/** A short outcome shown on the right of the header, e.g. "12 lines" or "+6 −2". */
function outcome(tool: ToolItem): string {
  const r = tool.result;
  if (EDIT_TOOLS.has(tool.name)) {
    const d = diffForTool(tool.name, tool.input);
    return `+${d.added} −${d.removed}`;
  }
  if (!r) return "";
  if (r.isError) return "failed";
  if (tool.name === "Read") return `${r.text.split("\n").length} lines`;
  if (tool.name === "Grep" || tool.name === "Glob") {
    const n = r.text.trim() ? r.text.trim().split("\n").length : 0;
    return n === 0 ? "nothing found" : `${n} found`;
  }
  return "";
}

export function ToolCard({ tool, cwd, latestTodoId }: { tool: ToolItem; cwd: string | null; latestTodoId?: string | null }) {
  const isEdit = EDIT_TOOLS.has(tool.name);
  const isAgent = tool.name === "Agent" || tool.name === "Task";
  const status = statusOf(tool);
  const [open, setOpen] = useState(isEdit || status === "failed");
  const verb = VERBS[tool.name] ?? tool.name.replace(/^mcp__([^_]+)__/, "$1 · ");
  const summary = toolSummary(tool.name, tool.input, cwd);

  if (tool.name === "TodoWrite" && tool.id === latestTodoId) return <PlanCard todos={tool.input.todos} />;

  return (
    <div className={`tool tool-${status} ${isEdit ? "tool-edit" : ""}`}>
      <button className="tool-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className={`tool-dot ${status}`} aria-hidden="true" />
        <span className="tool-verb">{status === "running" ? runningVerb(verb) : verb}</span>
        <span className="tool-summary">{summary}</span>
        <span className={`tool-outcome ${isEdit ? "diffstat" : ""}`}>{status === "running" ? "" : outcome(tool)}</span>
        {isAgent && tool.children.length > 0 && <span className="tool-outcome">{tool.children.filter((c) => c.kind === "tool").length} steps</span>}
      </button>
      {open && <ToolBody tool={tool} cwd={cwd} />}
    </div>
  );
}

function runningVerb(verb: string) {
  const map: Record<string, string> = { Ran: "Running", Read: "Reading", Edited: "Editing", Wrote: "Writing", Searched: "Searching", Listed: "Listing", Fetched: "Fetching" };
  return map[verb] ?? verb;
}

function ToolBody({ tool, cwd }: { tool: ToolItem; cwd: string | null }) {
  const r = tool.result;
  if (EDIT_TOOLS.has(tool.name)) {
    return (
      <div className="tool-body">
        <DiffView name={tool.name} input={tool.input} />
        {r?.isError && <pre className="tool-output error">{r.text}</pre>}
      </div>
    );
  }
  if (tool.name === "Agent" || tool.name === "Task") {
    return (
      <div className="tool-body agent">
        {typeof tool.input.prompt === "string" && <p className="agent-brief">{tool.input.prompt}</p>}
        {tool.children.length > 0 && <ItemList items={tool.children} cwd={cwd} />}
        {r && <pre className="tool-output">{clip(r.text, 4000)}</pre>}
      </div>
    );
  }
  if (tool.name === "Bash" || tool.name === "PowerShell") {
    return (
      <div className="tool-body">
        <pre className="tool-command">{String(tool.input.command ?? "")}</pre>
        {r && <pre className={`tool-output ${r.isError ? "error" : ""}`}>{tail(r.text, 200) || "(no output)"}</pre>}
      </div>
    );
  }
  if (tool.name === "Read") {
    return <div className="tool-body">{r && <pre className="tool-output">{clip(r.text, 6000)}</pre>}</div>;
  }
  return (
    <div className="tool-body">
      <pre className="tool-command">{JSON.stringify(tool.input, null, 2)}</pre>
      {r && <pre className={`tool-output ${r.isError ? "error" : ""}`}>{clip(r.text, 6000)}</pre>}
    </div>
  );
}

function PlanCard({ todos }: { todos: unknown }) {
  const list = Array.isArray(todos) ? (todos as { content: string; status: string; activeForm?: string }[]) : [];
  const done = list.filter((t) => t.status === "completed").length;
  return (
    <div className="plan">
      <div className="plan-head">Plan · {done} of {list.length} done</div>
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

export { shortPath };
export type { Item };
