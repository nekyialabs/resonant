import { useEffect, useRef, useState } from "react";
import { Pencil } from "lucide-react";

/**
 * The session's title in the header. Click it (or F2, or "Rename" in the palette or a row's
 * sheet) to rename the session: Enter or clicking away saves, Escape puts the old title back.
 * The name is written to the transcript, so the terminal's /resume list shows it too.
 */
export function SessionTitle({
  title,
  onRename,
  editRequest = 0,
}: {
  title: string;
  onRename?: (title: string) => Promise<unknown>;
  /** Bumped to start editing from elsewhere. */
  editRequest?: number;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(title);
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  // Escape and Enter both end editing; only Enter (or blur) saves.
  const cancelled = useRef(false);

  const start = () => {
    if (!onRename) return;
    cancelled.current = false;
    setValue(title);
    setEditing(true);
  };
  useEffect(() => {
    if (editRequest) start();
    // Only a new request starts editing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editRequest]);
  useEffect(() => {
    if (!editing) return;
    input.current?.focus();
    input.current?.select();
  }, [editing]);

  const finish = async () => {
    if (!editing || saving) return;
    const next = value.replace(/\s+/g, " ").trim();
    if (cancelled.current || !next || next === title || !onRename) {
      setEditing(false);
      return;
    }
    setSaving(true);
    try {
      await onRename(next);
      setEditing(false);
      window.setTimeout(() => button.current?.focus({ preventScroll: true }), 0);
    } catch {
      // The caller shows what went wrong; keep the box open so nothing typed is lost.
      input.current?.focus();
    } finally {
      setSaving(false);
    }
  };

  if (editing) {
    return (
      <h1 className="heading-title editing">
        <input
          ref={input}
          className="title-input"
          aria-label="Session title"
          value={value}
          maxLength={200}
          disabled={saving}
          enterKeyHint="done"
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => void finish()}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void finish();
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              cancelled.current = true;
              setEditing(false);
              window.setTimeout(() => button.current?.focus({ preventScroll: true }), 0);
            }
          }}
        />
      </h1>
    );
  }
  if (!onRename) {
    return (
      <h1 className="heading-title" title={title}>
        {title}
      </h1>
    );
  }
  return (
    <h1 className="heading-title">
      <button ref={button} type="button" className="title-btn" title={`${title} · Rename (F2)`} aria-label={`${title}. Rename`} onClick={start}>
        <span className="title-text">{title}</span>
        <Pencil className="title-pen" size={13} strokeWidth={1.75} aria-hidden="true" />
      </button>
    </h1>
  );
}
