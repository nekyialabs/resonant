import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown, ClipboardList, FilePen, ShieldCheck, ShieldOff, type LucideIcon } from "lucide-react";
import type { PermissionMode } from "../../../server/protocol";
import { useAgentName, withAgent } from "../agent";

// The permission mode chip in the composer: how much Claude may do without asking.
// Shift+Tab in the composer steps through the first three, as in the terminal.

export interface ModeInfo {
  value: PermissionMode;
  label: string;
  desc: string;
  icon: LucideIcon;
  /** Needs a second click: Claude stops asking about anything. */
  risky?: boolean;
}

export const MODES: ModeInfo[] = [
  { value: "default", label: "Ask before acting", desc: "Claude asks before it edits files or runs commands.", icon: ShieldCheck },
  { value: "acceptEdits", label: "Accept edits", desc: "Claude edits files without asking. It still asks before running commands.", icon: FilePen },
  { value: "plan", label: "Plan first", desc: "Claude looks around and writes a plan. Nothing changes until you approve it.", icon: ClipboardList },
  {
    value: "bypassPermissions",
    label: "Full access",
    desc: "Claude never asks. It can change any file and run any command on this computer.",
    icon: ShieldOff,
    risky: true,
  },
];

export const modeInfo = (mode: PermissionMode) => MODES.find((m) => m.value === mode) ?? MODES[0];

/** The mode Shift+Tab moves to: Ask → Accept edits → Plan → Ask. Full access steps back to Ask. */
export function nextMode(mode: PermissionMode): PermissionMode {
  const cycle: PermissionMode[] = ["default", "acceptEdits", "plan"];
  const i = cycle.indexOf(mode);
  return cycle[(i + 1) % cycle.length];
}

export function ModePicker({
  mode,
  onChange,
  openRequest = 0,
  forRoutine = false,
}: {
  mode: PermissionMode;
  onChange: (mode: PermissionMode) => void;
  /** Opens the picker each time it changes (from the command palette). */
  openRequest?: number;
  /** In a routine's form: opens downwards, no Shift+Tab, and the warning says nobody will be watching. */
  forRoutine?: boolean;
}) {
  const agent = useAgentName();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (openRequest) setOpen(true);
  }, [openRequest]);
  const [confirm, setConfirm] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const ids = useId();
  const now = modeInfo(mode);
  const Icon = now.icon;

  useEffect(() => {
    if (!open) return setConfirm(false);
    const away = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    // Escape closes it wherever focus is (the confirm step's buttons come and go).
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc, true);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc, true);
    };
  }, [open]);

  const pick = (m: ModeInfo) => {
    if (m.risky && m.value !== mode && !confirm) return setConfirm(true);
    onChange(m.value);
    setOpen(false);
    button.current?.focus();
  };

  return (
    <div
      className={`picker${forRoutine ? " down" : ""}`}
      ref={wrap}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          setOpen(false);
          button.current?.focus();
        }
      }}
    >
      <button
        ref={button}
        type="button"
        className={`chip-model picker-btn mode-chip mode-${mode}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? `${ids}-pop` : undefined}
        title={forRoutine ? withAgent(now.desc, agent) : `${withAgent(now.desc, agent)} Shift+Tab switches mode.`}
        onClick={() => setOpen(!open)}
      >
        <Icon size={14} strokeWidth={1.75} aria-hidden="true" />
        <span className="picker-label">{now.label}</span>
        <ChevronDown size={13} strokeWidth={1.75} aria-hidden="true" />
      </button>
      {open && (
        <div className="picker-pop mode-pop" id={`${ids}-pop`} role="dialog" aria-label="Permission mode">
          <fieldset>
            <legend>{forRoutine ? `What ${agent} may do without asking on these runs` : `What ${agent} may do without asking`}</legend>
            {MODES.map((m) => {
              const MIcon = m.icon;
              return (
                <label key={m.value} className={`picker-row mode-row ${m.value === mode ? "on" : ""} ${m.risky ? "risky" : ""}`}>
                  <input
                    type="radio"
                    name={`${ids}-mode`}
                    value={m.value}
                    checked={m.value === mode}
                    onChange={() => pick(m)}
                    autoFocus={m.value === mode}
                  />
                  <MIcon className="mode-ic" size={15} strokeWidth={1.75} aria-hidden="true" />
                  <span className="picker-name">{m.label}</span>
                  <span className="picker-desc">{withAgent(m.desc, agent)}</span>
                  <Check className="picker-check" size={14} strokeWidth={2} aria-hidden="true" />
                </label>
              );
            })}
          </fieldset>
          {confirm && (
            <div className="mode-confirm" role="alert">
              <p>
                {forRoutine
                  ? `Full access lets ${agent} delete files and run commands without asking, while nobody is watching. Use it for prompts you trust, in folders you could restore.`
                  : `Full access lets ${agent} delete files and run commands without asking. Use it in folders you could restore.`}
              </p>
              <span className="acts">
                <button type="button" className="btn sm" autoFocus onClick={() => setConfirm(false)}>
                  Cancel
                </button>
                <button type="button" className="btn sm danger" onClick={() => pick(MODES[3])}>
                  Turn on full access
                </button>
              </span>
            </div>
          )}
          {!forRoutine && <p className="picker-note">Shift+Tab in the message box switches between the first three.</p>}
        </div>
      )}
    </div>
  );
}
