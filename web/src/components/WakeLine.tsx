import { useState } from "react";
import { AlarmClock, Bell, ChevronRight, SquareSlash } from "lucide-react";
import { useAgentName } from "../agent";
import { MsgTime } from "./MessageActions";
import type { WakeItem } from "../transcript";

/**
 * Where a turn nobody typed in this chat starts: a routine's run, Claude Code's own wake-up,
 * a background task's notice or a slash command. A quiet line, not the person's bubble, with
 * the words Claude got one tap away.
 */
export function WakeLine({ item }: { item: WakeItem }) {
  const agent = useAgentName();
  const [open, setOpen] = useState(false);
  const Icon = item.source === "task" ? Bell : item.source === "command" ? SquareSlash : AlarmClock;
  const title =
    item.source === "routine"
      ? item.name || "A routine"
      : item.source === "task"
        ? item.name || "A background task finished"
        : item.source === "command"
          ? item.name || "A command"
          : `${agent} woke up`;
  const why = item.source === "routine" ? item.why : item.source === "command" ? "command" : null;
  return (
    <div className={`wake ${item.source}`} data-uuid={item.uuid}>
      <p className="wake-line">
        <Icon size={13} strokeWidth={1.75} aria-hidden="true" />
        <span className="wake-name">{title}</span>
        {why && <span className="wake-why">· {why}</span>}
        <MsgTime at={item.at} />
        {item.prompt && (
          <button className="inline-btn muted wake-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Hide prompt" : "Prompt"}
            <ChevronRight size={12} strokeWidth={1.75} aria-hidden="true" />
          </button>
        )}
      </p>
      {open && item.prompt && <div className="wake-prompt">{item.prompt}</div>}
    </div>
  );
}
