import { createContext, useContext, useEffect, useReducer, useRef, useState } from "react";
import { Bot, ChevronDown, Eye, Radio, Square, Terminal } from "lucide-react";
import type { BackgroundTask } from "../../../server/protocol";
import type { AgentTask, ServerMessage, Socket } from "../api";
import { toolSummary, type Transcript } from "../transcript";
import { clock, openAgent } from "../agents";
import { AgentStrip } from "./AgentRow";

/** The session the strip and the rows act on (SessionView provides it). */
export const BackgroundContext = createContext<{ socket: Socket; sessionId: string } | null>(null);

/** How often an open output view asks for the newest lines. */
const POLL_MS = 1500;

interface Props {
  /** Shells and Monitors (the server's background list). */
  tasks: BackgroundTask[];
  /** Subagents, running or just ended (useAgentTasks). */
  agents: AgentTask[];
  onStopAgent: (taskId: string) => void;
  transcript: Transcript;
  cwd: string | null;
}

type Row =
  | { kind: "agent"; id: string; startedAt: number; label: string; agent: AgentTask }
  | { kind: "shell"; id: string; startedAt: number; label: string; code: boolean; full: string; task: BackgroundTask };

/**
 * What runs beside Claude, above the message box: background shells (a dev server, a long test
 * run), Monitors, and subagents. Agents alone keep their own strip (AgentStrip). With a shell in
 * the mix it's one line, "Running · npm run dev · 4:12 · Output · Stop", or for several,
 * "3 running in the background", opened into a row each with its clock, output and Stop.
 */
export function BackgroundStrip({ tasks, agents, onStopAgent, transcript, cwd }: Props) {
  const api = useContext(BackgroundContext);
  const shells = tasks.filter((t) => !t.ambient);
  const working = agents.filter((a) => a.status === "running");
  const [open, setOpen] = useState(false);
  const [outputOf, setOutputOf] = useState<string | null>(null);
  const [stopping, setStopping] = useState<Set<string>>(new Set());
  // The clocks tick while anything runs.
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!shells.length) return;
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [shells.length]);
  useEffect(() => {
    if (outputOf && !shells.some((t) => t.taskId === outputOf)) setOutputOf(null);
  }, [outputOf, shells]);
  if (!shells.length) return <AgentStrip tasks={agents} onStop={onStopAgent} />;
  if (!api) return null;

  const rows: Row[] = [
    ...working.map((a): Row => ({ kind: "agent", id: a.taskId, startedAt: a.startedAt, label: a.description, agent: a })),
    ...shells.map((t): Row => ({ kind: "shell", id: t.taskId, startedAt: t.startedAt, ...labelOf(t, transcript, cwd), task: t })),
  ].sort((a, b) => a.startedAt - b.startedAt);
  const stop = (r: Row) => {
    setStopping((s) => new Set(s).add(r.id));
    if (r.kind === "agent") onStopAgent(r.id);
    else api.socket.send({ type: "stop_task", sessionId: api.sessionId, taskId: r.id });
  };
  const now = Date.now();
  const only = rows.length === 1 ? rows[0] : null;
  const oldest = rows[0];
  return (
    <div className={`bg-strip ${open && !only ? "open" : ""}`} role="region" aria-label="Running in the background">
      {only ? (
        <RowLine
          row={only}
          now={now}
          lead
          reading={outputOf === only.id}
          stopping={stopping.has(only.id)}
          onOutput={() => setOutputOf(outputOf === only.id ? null : only.id)}
          onStop={() => stop(only)}
        />
      ) : (
        <div className="bg-line">
          <span className="bg-dot" aria-hidden="true" />
          <span className="bg-what">
            <b className="bg-kind">{rows.length} running in the background</b>
            <span className="bg-names">{rows.map((r) => r.label).join(", ")}</span>
          </span>
          <span className="bg-clock">{clock(now - oldest.startedAt)}</span>
          <button type="button" className="bg-act" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Hide" : "Show"}
            <ChevronDown size={13} strokeWidth={1.75} aria-hidden="true" className="bg-chev" />
          </button>
        </div>
      )}
      {only && outputOf === only.id && only.kind === "shell" && <BackgroundOutput task={only.task} />}
      {!only && open && (
        <ul className="bg-list">
          {rows.map((r) => (
            <li key={r.id} className="bg-row">
              <RowLine
                row={r}
                now={now}
                reading={outputOf === r.id}
                stopping={stopping.has(r.id)}
                onOutput={() => setOutputOf(outputOf === r.id ? null : r.id)}
                onStop={() => stop(r)}
              />
              {outputOf === r.id && r.kind === "shell" && <BackgroundOutput task={r.task} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** One task: what it is, how long it has run, and its buttons. `lead`: the strip's only line, with the dot. */
function RowLine({
  row,
  now,
  lead,
  reading,
  stopping,
  onOutput,
  onStop,
}: {
  row: Row;
  now: number;
  lead?: boolean;
  reading: boolean;
  stopping: boolean;
  onOutput: () => void;
  onStop: () => void;
}) {
  const Icon = row.kind === "agent" ? Bot : row.task.type === "monitor" ? Radio : Terminal;
  return (
    <div className="bg-line">
      {lead ? <span className="bg-dot" aria-hidden="true" /> : <Icon size={14} strokeWidth={1.75} aria-hidden="true" className="bg-icon" />}
      <span className="bg-what">
        {lead && <b className="bg-kind">{row.kind === "agent" ? "Agent working" : row.task.type === "monitor" ? "Watching" : "Running"}</b>}
        {row.kind === "agent" && row.agent.type && <span className="ag-chip kind">{row.agent.type}</span>}
        <span className={row.kind === "shell" && row.code ? "bg-code" : "bg-desc"} title={row.kind === "shell" ? row.full : row.label}>
          {row.label}
        </span>
      </span>
      <span className="bg-clock">{clock(now - row.startedAt)}</span>
      {row.kind === "agent" ? (
        row.agent.toolUseId && (
          <button type="button" className="bg-act" onClick={() => openAgent(row.agent.toolUseId!)}>
            View
          </button>
        )
      ) : (
        <button type="button" className="bg-act" aria-expanded={reading} onClick={onOutput}>
          <Eye size={13} strokeWidth={1.75} aria-hidden="true" />
          Output
        </button>
      )}
      <button type="button" className="bg-act stop" disabled={stopping} onClick={onStop} aria-label={`Stop ${row.label}`}>
        <Square size={11} strokeWidth={2} aria-hidden="true" />
        {stopping ? "Stopping…" : "Stop"}
      </button>
    </div>
  );
}

/** The newest output of a background shell or Monitor, asked for again every second and a half while shown. */
export function BackgroundOutput({ task }: { task: BackgroundTask }) {
  const api = useContext(BackgroundContext);
  const [out, setOut] = useState<{ output: string; truncated: boolean; error?: string } | null>(null);
  const ref = useRef<HTMLPreElement>(null);
  const stuck = useRef(true);
  useEffect(() => {
    if (!api) return;
    const off = api.socket.on((msg: ServerMessage) => {
      if (msg.type === "task_output" && msg.sessionId === api.sessionId && msg.taskId === task.taskId)
        setOut({ output: msg.output, truncated: msg.truncated, error: msg.error });
    });
    const ask = () => api.socket.send({ type: "task_output", sessionId: api.sessionId, taskId: task.taskId });
    ask();
    const id = setInterval(ask, POLL_MS);
    return () => {
      off();
      clearInterval(id);
    };
  }, [api, task.taskId]);
  // Keep the newest line in view, unless the person scrolled up to read.
  useEffect(() => {
    const el = ref.current;
    if (el && stuck.current) el.scrollTop = el.scrollHeight;
  }, [out?.output]);
  const text = out?.error ? out.error : out ? clean(out.output) || "(nothing printed yet)" : "Reading…";
  return (
    <pre
      ref={ref}
      className={`w-out-text bg-output ${out?.error ? "error" : ""}`}
      aria-live="off"
      onScroll={(e) => {
        const el = e.currentTarget;
        stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
    >
      {out?.truncated && <span className="bg-cut">Only the last 8 KB.{"\n"}</span>}
      {text}
    </pre>
  );
}

/** What to call a task: the command that started it when there is one, else Claude's description. */
function labelOf(t: BackgroundTask, transcript: Transcript, cwd: string | null): { label: string; full: string; code: boolean } {
  const call = t.toolUseId ? transcript.tool(t.toolUseId) : undefined;
  const command = call && typeof call.input.command === "string" ? toolSummary(call.name, call.input, cwd) : "";
  if (command)
    return {
      label: command,
      full: t.description && t.description !== command ? `${t.description}: ${call!.input.command}` : String(call!.input.command),
      code: true,
    };
  const text = t.description || t.prompt || "A background task";
  return { label: text, full: text, code: false };
}

/** Terminal colours and cursor moves don't belong in a <pre>. */
function clean(text: string): string {
  return text
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b\][^\x07]*\x07/g, "")
    .replace(/\r(?!\n)/g, "\n");
}
