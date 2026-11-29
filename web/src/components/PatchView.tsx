import { Fragment, memo, useMemo, type ReactNode } from "react";
import { MessageSquarePlus, Undo2 } from "lucide-react";
import { applyPatch, reversePatch, structuredPatch } from "diff";

// A unified diff of two whole texts, with old and new line numbers, as in the side
// panel's Diff tab and an artifact's "Compare" view.

export interface Row {
  kind: "add" | "del" | "ctx" | "hunk";
  text: string;
  oldNo?: number;
  newNo?: number;
  /** On a hunk row: which hunk, counting from 0. */
  hunk?: number;
}

export function patchRows(before: string, after: string, context = 3): { rows: Row[]; added: number; removed: number } {
  const patch = structuredPatch("a", "b", before, after, "", "", { context });
  const rows: Row[] = [];
  let added = 0;
  let removed = 0;
  patch.hunks.forEach((h, hunk) => {
    rows.push({ kind: "hunk", text: `@@ −${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`, hunk });
    let o = h.oldStart;
    let n = h.newStart;
    for (const l of h.lines) {
      const mark = l[0];
      if (mark === "\\") continue;
      const text = l.slice(1).replace(/\r$/, "");
      if (mark === "+") {
        rows.push({ kind: "add", text, newNo: n++ });
        added++;
      } else if (mark === "-") {
        rows.push({ kind: "del", text, oldNo: o++ });
        removed++;
      } else rows.push({ kind: "ctx", text, oldNo: o++, newNo: n++ });
    }
  });
  return { rows, added, removed };
}

/**
 * `after` with one of its hunks put back as it was in `before` (the same hunks patchRows shows),
 * or null if it no longer applies. Also says which lines of `after` that part covered.
 */
export function revertHunk(before: string, after: string, hunk: number, context = 3): { text: string; lines: string } | null {
  const patch = structuredPatch("a", "b", before, after, "", "", { context });
  const h = patch.hunks[hunk];
  if (!h) return null;
  const text = applyPatch(after, reversePatch({ ...patch, hunks: [h] }));
  if (text === false) return null;
  const end = h.newStart + Math.max(0, h.newLines - 1);
  return { text, lines: h.newLines ? (end > h.newStart ? `lines ${h.newStart}–${end}` : `line ${h.newStart}`) : `near line ${h.newStart}` };
}

/** The first line the change touches in the new text, for "Open in editor". */
export function firstChangedLine(rows: Row[]): number {
  const r = rows.find((x) => x.kind === "add" || x.kind === "del");
  if (!r) return 1;
  if (r.newNo) return r.newNo;
  // A deletion: the line after it in the new text.
  const i = rows.indexOf(r);
  return rows.slice(i).find((x) => x.newNo)?.newNo ?? 1;
}

export const PatchView = memo(function PatchView({
  before,
  after,
  onLine,
  label = "Changes",
}: {
  before: string;
  after: string;
  /** Click a line number to open the file there. */
  onLine?: (line: number) => void;
  label?: string;
}) {
  const { rows } = useMemo(() => patchRows(before, after), [before, after]);
  if (!rows.length) return <p className="wb-note">No differences.</p>;
  return <PatchRows rows={rows} onLine={onLine} label={label} />;
});

export function PatchRows({
  rows,
  onLine,
  label = "Changes",
  onComment,
  after,
  onRevertHunk,
}: {
  rows: Row[];
  onLine?: (line: number) => void;
  label?: string;
  /** Adds "Revert this part" to each hunk's header. */
  onRevertHunk?: (hunk: number) => void;
  /** Adds a "comment on this line" button to each line. */
  onComment?: (row: Row, index: number) => void;
  /** Drawn under a line: its comments, or the box to write one. */
  after?: (index: number) => ReactNode;
}) {
  return (
    <div className={`patch ${onComment ? "commentable" : ""}`} role="group" aria-label={label}>
      {rows.map((r, i) =>
        r.kind === "hunk" ? (
          <div key={i} className="patch-line hunk">
            <span className="patch-hunk">{r.text}</span>
            {onRevertHunk && r.hunk !== undefined && (
              <button className="patch-revert" onClick={() => onRevertHunk(r.hunk!)} aria-label={`Revert this part (${r.text})`} data-tip="Put this part back as it was">
                <Undo2 size={12} strokeWidth={1.75} aria-hidden="true" />
                Revert
              </button>
            )}
          </div>
        ) : (
          <Fragment key={i}>
            <div className={`patch-line ${r.kind}`}>
              {onComment && (
                <button
                  className="patch-comment"
                  aria-label={`Comment on ${r.kind === "del" ? `removed line ${r.oldNo}` : `line ${r.newNo}`}`}
                  title="Comment on this line"
                  onClick={() => onComment(r, i)}
                >
                  <MessageSquarePlus size={12} strokeWidth={2} aria-hidden="true" />
                </button>
              )}
              <span className="patch-no" aria-hidden="true">
                {r.oldNo ?? ""}
              </span>
              {onLine && r.newNo ? (
                <button className="patch-no new" tabIndex={-1} title={`Open at line ${r.newNo}`} onClick={() => onLine(r.newNo!)}>
                  {r.newNo}
                </button>
              ) : (
                <span className="patch-no new" aria-hidden="true">
                  {r.newNo ?? ""}
                </span>
              )}
              <span className="patch-mark" aria-hidden="true">
                {r.kind === "add" ? "+" : r.kind === "del" ? "−" : ""}
              </span>
              {r.kind !== "ctx" && <span className="sr-only">{r.kind === "add" ? `Added line ${r.newNo}: ` : `Removed line ${r.oldNo}: `}</span>}
              <span className="patch-text">{r.text || " "}</span>
            </div>
            {after?.(i)}
          </Fragment>
        ),
      )}
    </div>
  );
}
