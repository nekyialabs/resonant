import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

// One empty-state pattern (polish #13): an icon tile, a serif line, one sentence, and at
// most one action.
export function Empty({
  Icon,
  title,
  children,
  action,
  compact,
}: {
  Icon: LucideIcon;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  /** Tighter, for narrow places like the side panel. */
  compact?: boolean;
}) {
  return (
    <div className={`empty-state ${compact ? "compact" : ""}`}>
      <span className="empty-tile" aria-hidden="true">
        <Icon size={compact ? 16 : 18} strokeWidth={1.75} />
      </span>
      <h3 className="empty-title">{title}</h3>
      {children && <p className="empty-text">{children}</p>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}
