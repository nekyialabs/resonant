import { useState } from "react";
import type { Item } from "../transcript";
import { Markdown } from "./Markdown";
import { ToolCard } from "./ToolCard";

/** Renders a transcript's items. */
// Not memoised: the transcript updates items in place, so every render must look again.
export function ItemList({ items, cwd, latestTodoId }: { items: Item[]; cwd: string | null; latestTodoId?: string | null }) {
  return (
    <>
      {items.map((item) => (
        <ItemView key={item.key} item={item} cwd={cwd} latestTodoId={latestTodoId} />
      ))}
    </>
  );
}

function ItemView({ item, cwd, latestTodoId }: { item: Item; cwd: string | null; latestTodoId?: string | null }) {
  switch (item.kind) {
    case "user":
      return (
        <div className="msg user">
          {item.images.map((src, i) => (
            <img key={i} src={src} alt="Attached image" className="msg-image" />
          ))}
          {item.text && <div className="user-text">{item.text}</div>}
        </div>
      );
    case "assistant":
      return (
        <div className="msg assistant">
          <Markdown text={item.text} />
        </div>
      );
    case "thinking":
      return <Thinking text={item.text} />;
    case "tool":
      return <ToolCard tool={item} cwd={cwd} latestTodoId={latestTodoId} />;
    case "result":
      return <p className={`turn-end ${item.ok ? "" : "error"}`}>{item.text}</p>;
    case "notice":
      return <p className="notice">{item.text}</p>;
  }
}

function Thinking({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="thinking">
      <button className="thinking-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        Thinking
      </button>
      {open && <div className="thinking-body">{text}</div>}
    </div>
  );
}
