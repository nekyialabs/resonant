import type { ReactNode } from "react";

// Small building blocks so every Settings section looks the same: a rounded group of rows,
// each with a title and hint on the left and its control on the right.

export function SettingsGroup({ title, children }: { title?: ReactNode; children: ReactNode }) {
  return (
    <section className="st-group">
      {title && <h3 className="st-group-h">{title}</h3>}
      <div className="st-card">{children}</div>
    </section>
  );
}

export function SettingsRow({ title, hint, children }: { title: ReactNode; hint?: ReactNode; children?: ReactNode }) {
  return (
    <div className="st-row">
      <div className="st-row-text">
        <div className="st-row-title">{title}</div>
        {hint && <div className="st-row-hint">{hint}</div>}
      </div>
      {children && <div className="st-row-ctl">{children}</div>}
    </div>
  );
}

/** "Saved" for a moment after a change, or what went wrong. */
export function SavedNote({ saved, error }: { saved: boolean; error: string }) {
  if (error) return <p className="error small st-saved">{error}</p>;
  return (
    <p className={`st-saved ${saved ? "on" : ""}`} role="status" aria-live="polite">
      {saved ? "Saved." : ""}
    </p>
  );
}

/** A number of minutes, saved when you leave the field or press Enter. */
export function MinutesField({ label, value, max, onSave }: { label: string; value: number | undefined; max: number; onSave: (n: number) => void }) {
  return (
    <span className="st-minutes">
      <input
        key={value}
        className="field"
        type="number"
        inputMode="numeric"
        min={1}
        max={max}
        aria-label={label}
        defaultValue={value}
        disabled={value === undefined}
        onBlur={(e) => {
          const n = Number(e.currentTarget.value);
          if (n !== value && n >= 1 && n <= max) onSave(Math.round(n));
        }}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      />
      <span>min</span>
    </span>
  );
}
