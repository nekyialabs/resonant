import { memo, useMemo } from "react";
import { structuredPatch } from "diff";

// A unified diff of two whole texts, with old and new line numbers, as in the side
// panel's Diff tab and an artifact's "Compare" view.

interface Row {
  kind: "add" | "del" | "ctx" | "hunk";
  text: string;
  oldNo?: number;
  newNo?: number;
}

export function patchRows(before: string, after: string, context = 3): { rows: Row[]; added: number; removed: number } {
  const patch = structuredPatch("a", "b", before, after, "", "", { context });
  const rows: Row[] = [];
  let added = 0;
  let removed = 0;
  for (const h of patch.hunks) {
    rows.push({ kind: "hunk", text: `@@ −${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@` });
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
  }
  return { rows, added, removed };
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

export function PatchRows({ rows, onLine, label = "Changes" }: { rows: Row[]; onLine?: (line: number) => void; label?: string }) {
  return (
    <div className="patch" role="group" aria-label={label}>
      {rows.map((r, i) =>
        r.kind === "hunk" ? (
          <div key={i} className="patch-line hunk">
            <span className="patch-hunk">{r.text}</span>
          </div>
        ) : (
          <div key={i} className={`patch-line ${r.kind}`}>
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
        ),
      )}
    </div>
  );
}
