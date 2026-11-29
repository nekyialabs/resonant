import type { CSSProperties, ReactNode } from "react";

// Warm skeletons instead of "Loading…" (polish #12). They fade in only after 150ms, so a
// fast load never flashes them. `label` is read out to screen readers.

export function Skeleton({ w, h = 12, r, style }: { w?: number | string; h?: number; r?: number; style?: CSSProperties }) {
  return <span className="sk" style={{ width: w ?? "100%", height: h, borderRadius: r, ...style }} aria-hidden="true" />;
}

export function SkeletonGroup({ label, children, className = "" }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={`sk-group ${className}`} role="status">
      <span className="sr-only">{label}</span>
      {children}
    </div>
  );
}

/** The shape of a short conversation: your message, a tool row, a few lines from Claude. */
export function HistorySkeleton() {
  return (
    <SkeletonGroup label="Loading the conversation" className="sk-history">
      <Skeleton w="58%" h={38} r={18} style={{ justifySelf: "end" }} />
      <span className="sk-line">
        <Skeleton w={14} h={14} r={4} />
        <Skeleton w="34%" h={10} />
      </span>
      <Skeleton w="96%" />
      <Skeleton w="90%" />
      <Skeleton w="62%" />
    </SkeletonGroup>
  );
}

/** Rows of a list: an icon and a line each. */
export function ListSkeleton({ label, rows = 5, indent = 0 }: { label: string; rows?: number; indent?: number }) {
  const widths = ["62%", "48%", "70%", "40%", "56%", "66%", "44%"];
  return (
    <SkeletonGroup label={label} className="sk-list">
      {Array.from({ length: rows }, (_, i) => (
        <span className="sk-line" key={i} style={{ paddingLeft: indent }}>
          <Skeleton w={14} h={14} r={4} />
          <Skeleton w={widths[i % widths.length]} h={10} />
        </span>
      ))}
    </SkeletonGroup>
  );
}

/** Lines of a file or of code. */
export function CodeSkeleton({ label, lines = 9 }: { label: string; lines?: number }) {
  const widths = ["44%", "72%", "58%", "80%", "36%", "66%", "52%", "74%", "40%"];
  return (
    <SkeletonGroup label={label} className="sk-list sk-code">
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} w={widths[i % widths.length]} h={9} style={{ marginLeft: i % 4 === 1 || i % 4 === 2 ? 16 : 0 }} />
      ))}
    </SkeletonGroup>
  );
}
