import { useEffect, useRef, type ComponentType } from "react";

export interface SheetAction {
  label: string;
  Icon: ComponentType<{ size?: number; strokeWidth?: number; "aria-hidden"?: boolean | "true" }>;
  run: () => void;
  danger?: boolean;
}

/**
 * A phone's action sheet (mobile pass): what a row can do, in a sheet that rises from the
 * bottom, with Cancel underneath. Opened by a long press or the row's ⋯ button.
 */
export function ActionSheet({ title, subtitle, actions, onClose }: { title: string; subtitle?: string; actions: SheetAction[]; onClose: () => void }) {
  const sheet = useRef<HTMLDivElement>(null);
  // The finger that held a row lifts after the sheet is up: that lift isn't a tap on the sheet.
  const openedAt = useRef(performance.now());
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    sheet.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      before?.focus?.({ preventScroll: true });
    };
  }, [onClose]);
  return (
    <div
      className="as-backdrop"
      onClickCapture={(e) => {
        if (performance.now() - openedAt.current < 400) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div ref={sheet} className="as-sheet" role="dialog" aria-modal="true" aria-label={title}>
        <div className="as-group">
          <div className="as-head">
            <div className="as-title">{title}</div>
            {subtitle && <div className="as-sub">{subtitle}</div>}
          </div>
          {actions.map(({ label, Icon, run, danger }) => (
            <button
              key={label}
              className={`as-act ${danger ? "danger" : ""}`}
              onClick={() => {
                onClose();
                run();
              }}
            >
              <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
        <button className="as-cancel" onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}
