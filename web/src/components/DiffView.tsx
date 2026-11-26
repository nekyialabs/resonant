import { memo, useMemo } from "react";
import { structuredPatch } from "diff";

interface Line {
  kind: "add" | "del" | "ctx" | "hunk";
  text: string;
  oldNo?: number;
  newNo?: number;
}

/** Turns an Edit, MultiEdit or Write call into diff lines. */
export function diffForTool(name: string, input: Record<string, unknown>): { lines: Line[]; added: number; removed: number } {
  const pairs: [string, string][] = [];
  if (name === "Write") pairs.push(["", String(input.content ?? "")]);
  else if (name === "Edit") pairs.push([String(input.old_string ?? ""), String(input.new_string ?? "")]);
  else if (name === "MultiEdit" && Array.isArray(input.edits)) {
    for (const e of input.edits as { old_string?: string; new_string?: string }[]) pairs.push([e.old_string ?? "", e.new_string ?? ""]);
  } else if (name === "NotebookEdit") pairs.push(["", String(input.new_source ?? "")]);

  const lines: Line[] = [];
  let added = 0;
  let removed = 0;
  pairs.forEach(([before, after], index) => {
    const patch = structuredPatch("a", "b", ensureNl(before), ensureNl(after), "", "", { context: 3 });
    if (index > 0 || patch.hunks.length > 1) lines.push({ kind: "hunk", text: pairs.length > 1 ? `edit ${index + 1}` : "…" });
    patch.hunks.forEach((h, hi) => {
      if (hi > 0) lines.push({ kind: "hunk", text: "…" });
      let o = h.oldStart;
      let n = h.newStart;
      for (const l of h.lines) {
        const mark = l[0];
        const text = l.slice(1);
        if (mark === "\\") continue;
        if (mark === "+") {
          lines.push({ kind: "add", text, newNo: n++ });
          added++;
        } else if (mark === "-") {
          lines.push({ kind: "del", text, oldNo: o++ });
          removed++;
        } else {
          lines.push({ kind: "ctx", text, oldNo: o++, newNo: n++ });
        }
      }
    });
  });
  return { lines, added, removed };
}

function ensureNl(s: string) {
  // An empty "before" (a new file) stays empty, so it doesn't count as one removed line.
  return s === "" || s.endsWith("\n") ? s : s + "\n";
}

export const DiffView = memo(function DiffView({ name, input, maxLines = 400 }: { name: string; input: Record<string, unknown>; maxLines?: number }) {
  const { lines } = useMemo(() => diffForTool(name, input), [name, input]);
  const shown = lines.slice(0, maxLines);
  return (
    <div className="diff" role="group" aria-label="Changes">
      {shown.map((l, i) => (
        <div key={i} className={`diff-line ${l.kind}`}>
          <span className="diff-mark" aria-hidden="true">{l.kind === "add" ? "+" : l.kind === "del" ? "−" : ""}</span>
          {(l.kind === "add" || l.kind === "del") && <span className="sr-only">{l.kind === "add" ? "Added: " : "Removed: "}</span>}
          <span className="diff-text">{l.text || " "}</span>
        </div>
      ))}
      {lines.length > maxLines && <div className="diff-line hunk">{lines.length - maxLines} more lines</div>}
    </div>
  );
});
