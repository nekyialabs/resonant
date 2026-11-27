import { useEffect, useMemo, useRef, useState } from "react";
import { Brain } from "lucide-react";
import { partialJson, type LiveBlock, type LiveStore } from "../live";
import { EDIT_TOOLS, toolSummary } from "../transcript";
import { DiffView } from "./DiffView";
import { toolIcon, verbFor } from "./ToolRow";

interface Props {
  live: LiveStore;
  cwd: string | null;
  /** This session hides Claude's thinking: say it's thinking, not what. */
  hideThinking?: boolean;
  /** "Final reply only": no tool rows, so no live tool row either. */
  quiet?: boolean;
}

/**
 * The thought or tool call Claude is writing right now, growing as it arrives: a thought's
 * newest lines, an Edit's diff, a Write's file, a command. Replaced by the finished row once
 * Claude Code sends the whole block.
 */
export function LiveWork({ live, cwd, hideThinking, quiet }: Props) {
  const [block, setBlock] = useState<LiveBlock | null>(null);
  useEffect(() => live.listen(setBlock), [live]);
  if (!block) return null;
  if (block.kind === "thinking") return <LiveThought text={hideThinking ? "" : block.text} tokens={block.tokens} />;
  if (quiet) return null;
  return <LiveTool name={block.name} json={block.json} cwd={cwd} />;
}

function LiveThought({ text, tokens }: { text: string; tokens: number }) {
  // The newest few lines, so the row stays small while a long thought goes on.
  const tail = useMemo(() => lastLines(text, 4, 600), [text]);
  return (
    <div className="w-item live-block" data-live="thinking">
      <div className="w-row static">
        <Brain className="w-icon" size={16} strokeWidth={1.75} aria-hidden="true" />
        <span className="lab">
          <b className="shine">Thinking</b>
        </span>
        {tokens > 0 && <span className="w-out">~{formatTokens(tokens)} tokens</span>}
      </div>
      {tail && (
        <div className="w-thought live" aria-hidden="true">
          {tail}
        </div>
      )}
    </div>
  );
}

function LiveTool({ name, json, cwd }: { name: string; json: string; cwd: string | null }) {
  const input = useMemo(() => partialJson(json), [json]);
  const Icon = toolIcon(name);
  const summary = toolSummary(name, input, cwd);
  const body = liveBody(name, input);
  const lines = name === "Write" && typeof input.content === "string" ? input.content.split("\n").length : 0;
  return (
    <div className="w-item live-block" data-live="tool">
      <div className="w-row static">
        <Icon className="w-icon" size={16} strokeWidth={1.75} aria-hidden="true" />
        <span className="lab">
          <b className="shine">{verbFor(name, true)}</b>
          {summary && <code>{summary}</code>}
        </span>
        {lines > 1 && <span className="w-out">{lines} lines</span>}
      </div>
      {body}
    </div>
  );
}

/** What grows under the row: the diff for an edit, the file for a write, the command for a shell. */
function liveBody(name: string, input: Record<string, unknown>) {
  if (name === "Write" && typeof input.content === "string" && input.content) {
    return <Growing text={lastLines(input.content, 40, 6000)} />;
  }
  if (EDIT_TOOLS.has(name) && name !== "Write") {
    const big = String(input.new_string ?? "").length + String(input.old_string ?? "").length > 40_000;
    if (big) return <Growing text={lastLines(String(input.new_string ?? ""), 40, 6000)} />;
    if (!("new_string" in input) && !Array.isArray(input.edits) && !("new_source" in input)) return null;
    return (
      <div className="w-body flush live-diff">
        <DiffView name={name} input={input} maxLines={80} />
      </div>
    );
  }
  if ((name === "Bash" || name === "PowerShell") && typeof input.command === "string" && input.command.includes("\n")) {
    return (
      <div className="w-body">
        <pre className="w-cmd">{input.command}</pre>
      </div>
    );
  }
  return null;
}

/** A block of text that keeps its end in view as it grows. */
function Growing({ text }: { text: string }) {
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [text]);
  return (
    <div className="w-body">
      <pre ref={ref} className="w-out-text live-text">
        {text}
      </pre>
    </div>
  );
}

function lastLines(text: string, n: number, chars: number): string {
  const trimmed = text.replace(/\s+$/, "");
  const lines = trimmed.split("\n");
  let out = lines.slice(-n).join("\n");
  if (out.length > chars) out = "…" + out.slice(-chars);
  else if (lines.length > n) out = "…\n" + out;
  return out;
}

function formatTokens(n: number) {
  return n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n);
}
