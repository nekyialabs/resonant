import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { LOCAL, apiFor } from "../api";
import type { Effort, ModelOption, SessionSettings } from "../../../server/protocol";
import { thumbRef } from "./ui/thumb";

export const EFFORT_LABEL: Record<Effort, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

interface ModelList {
  models: ModelOption[];
  defaults: SessionSettings;
}

// One list per machine for the whole page: it only changes when that machine's Claude Code does.
const loading = new Map<string, Promise<ModelList>>();
/** Ask again next time, after Settings › Defaults changed what a machine uses. */
export const forgetModels = (machine: string) => void loading.delete(machine);
function loadModels(machine: string): Promise<ModelList> {
  let pending = loading.get(machine);
  if (!pending) {
    pending = apiFor(machine)
      .models()
      .catch((err) => (loading.delete(machine), Promise.reject(err)));
    loading.set(machine, pending);
  }
  return pending;
}

export function useModels(machine: string = LOCAL): ModelList | null {
  const [list, setList] = useState<ModelList | null>(null);
  useEffect(() => {
    let cancelled = false;
    setList(null);
    loadModels(machine)
      .then((l) => !cancelled && setList(l))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [machine]);
  return list;
}

const KEY = (id: string) => `clod.model.${id}`;

function readSettings(id: string): SessionSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY(id)) ?? "{}") as SessionSettings;
    return typeof raw === "object" && raw ? { model: raw.model, effort: raw.effort, mode: raw.mode } : {};
  } catch {
    return {};
  }
}

export function saveSettings(id: string, settings: SessionSettings) {
  try {
    if (settings.model || settings.effort || settings.mode) localStorage.setItem(KEY(id), JSON.stringify(settings));
    else localStorage.removeItem(KEY(id));
  } catch {
    // private window: keep it for this visit only
  }
}

/** The model and effort picked for one session (or "new"), remembered in this browser. */
export function useSessionSettings(id: string): [SessionSettings, (s: SessionSettings) => void] {
  const [settings, setState] = useState<SessionSettings>(() => readSettings(id));
  useEffect(() => setState(readSettings(id)), [id]);
  const set = useCallback(
    (s: SessionSettings) => {
      setState(s);
      saveSettings(id, s);
    },
    [id],
  );
  return [settings, set];
}

/** "Sonnet 5.5" from "Sonnet 5.5 · Efficient for routine tasks"; the display name otherwise. */
export function shortName(m: ModelOption) {
  const head = m.description.split(" · ")[0]?.trim();
  return head && head.length <= 24 && /\d/.test(head) ? head : m.displayName;
}

/** The model and effort a message will use: the pick, else the user's Claude Code settings. */
export function effective(settings: SessionSettings, list: ModelList | null) {
  const value = settings.model ?? list?.defaults.model ?? "default";
  const model = list?.models.find((m) => m.value === value) ?? null;
  const effort = settings.effort ?? list?.defaults.effort ?? null;
  return { value, model, effort: model && effort && !model.efforts.includes(effort) ? null : effort };
}

export function ModelPicker({
  settings,
  onChange,
  machine = LOCAL,
  openRequest = 0,
}: {
  settings: SessionSettings;
  onChange: (s: SessionSettings) => void;
  /** Whose Claude Code to ask for models: this machine or a paired one. */
  machine?: string;
  /** Opens the picker each time it changes (the /model command). */
  openRequest?: number;
}) {
  const list = useModels(machine);
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const ids = useId();
  const now = effective(settings, list);
  const defaultModel = list?.defaults.model ?? "default";

  useEffect(() => {
    if (openRequest) setOpen(true);
  }, [openRequest]);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  if (!list) {
    // Same size as the real chip, so the bar doesn't jump when the list arrives.
    return (
      <span className="picker">
        <button type="button" className="chip-model picker-btn" disabled title="Loading the model list…">
          <span className="picker-label">Model</span>
          <ChevronDown size={13} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </span>
    );
  }
  const label = now.model ? shortName(now.model) : now.value;
  const efforts = now.model?.efforts ?? [];

  const pickModel = (value: string) => {
    const next = list.models.find((m) => m.value === value);
    // Picking the model Claude Code would use anyway clears the pick, so settings changes still apply.
    const model = value === defaultModel ? undefined : value;
    const effort = settings.effort && next?.efforts.includes(settings.effort) ? settings.effort : undefined;
    onChange({ ...settings, model, effort });
  };
  const pickEffort = (value: string) => {
    const effort = value === "" || value === list.defaults.effort ? undefined : (value as Effort);
    onChange({ ...settings, effort });
  };

  return (
    <div
      className="picker"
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
        className="chip-model picker-btn"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? `${ids}-pop` : undefined}
        title="Model and effort for your next message"
        onClick={() => setOpen(!open)}
      >
        <span className="picker-label">{label}</span>
        {now.effort && <span className="picker-effort">{EFFORT_LABEL[now.effort]}</span>}
        <ChevronDown size={13} strokeWidth={1.75} aria-hidden="true" />
      </button>
      {open && (
        <div className="picker-pop" id={`${ids}-pop`} role="dialog" aria-label="Model and effort">
          <fieldset>
            <legend>Model</legend>
            {list.models.map((m) => (
              <label key={m.value} className={`picker-row ${m.value === now.value ? "on" : ""}`}>
                <input
                  type="radio"
                  name={`${ids}-model`}
                  value={m.value}
                  checked={m.value === now.value}
                  onChange={() => pickModel(m.value)}
                  autoFocus={m.value === now.value}
                />
                <span className="picker-name">{m.displayName}</span>
                <span className="picker-desc">{m.description}</span>
                <Check className="picker-check" size={14} strokeWidth={2} aria-hidden="true" />
              </label>
            ))}
          </fieldset>
          {efforts.length > 0 && <div className="picker-sep" aria-hidden="true" />}
          {efforts.length > 0 && (
            <fieldset className="picker-efforts">
              <legend>Effort</legend>
              <div className="seg" ref={thumbRef}>
                {efforts.map((level) => (
                  <label key={level} className={level === now.effort ? "on" : ""}>
                    <input type="radio" name={`${ids}-effort`} value={level} checked={level === now.effort} onChange={() => pickEffort(level)} />
                    {EFFORT_LABEL[level]}
                  </label>
                ))}
              </div>
              {settings.effort ? (
                <button type="button" className="picker-reset" onClick={() => pickEffort("")}>
                  Back to the default effort
                </button>
              ) : (
                !now.effort && <p className="picker-hint">Using the model's default effort.</p>
              )}
            </fieldset>
          )}
          <p className="picker-note">Applies from your next message.</p>
        </div>
      )}
    </div>
  );
}
