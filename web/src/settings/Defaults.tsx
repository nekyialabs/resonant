import { useEffect, useState } from "react";
import { apiFor } from "../api";
import { forgetModels } from "../components/ModelPicker";
import { MODES } from "../components/ModePicker";
import type { Effort, ModelOption, PermissionMode, SessionSettings } from "../../../server/protocol";
import { useSettings } from "./sections";
import { SettingsGroup, SettingsRow, SavedNote } from "./ui";
import { useMachineSettings } from "./useMachineSettings";
import { Select } from "../components/ui/Select";
import { useAgentName, withAgent } from "../agent";

const EFFORTS: { value: Effort; label: string }[] = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "xhigh", label: "Extra high" },
  { value: "max", label: "Max" },
];

/** The model, effort and permission mode a new session starts with on this machine. */
export function DefaultsSection() {
  const agent = useAgentName();
  const { machine } = useSettings();
  const { settings, error, saved, save } = useMachineSettings(machine);
  const [models, setModels] = useState<ModelOption[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    setModels(null);
    apiFor(machine)
      .models()
      .then((r) => !cancelled && setModels(r.models))
      .catch(() => !cancelled && setModels([]));
    return () => {
      cancelled = true;
    };
  }, [machine]);

  const d = settings?.defaults ?? {};
  const claude = settings?.claudeDefaults ?? {};
  const set = (patch: SessionSettings) => {
    const next: SessionSettings = { ...d, ...patch };
    for (const k of Object.keys(next) as (keyof SessionSettings)[]) if (next[k] === undefined) delete next[k];
    void save({ defaults: next }).then(() => forgetModels(machine));
  };
  const model = models?.find((m) => m.value === (d.model ?? claude.model ?? "default"));
  const efforts = model ? model.efforts : EFFORTS.map((e) => e.value);
  const claudeModelName = models?.find((m) => m.value === (claude.model ?? "default"))?.displayName ?? claude.model ?? "Default";

  return (
    <>
      <p className="st-lead">What a new session starts with on this machine, including sessions that routines start. You can still change them for any session from its message box.</p>
      <SettingsGroup>
        <SettingsRow title="Model" hint={`Left on Claude Code's choice, it uses ${claudeModelName}, the same as your terminal.`}>
          <Select
            className="align-end"
            label="Default model"
            disabled={!settings}
            value={d.model ?? ""}
            onChange={(v) => set({ model: v || undefined })}
            options={[{ value: "", label: "Claude Code's choice" }, ...(models ?? []).map((m) => ({ value: m.value, label: m.displayName }))]}
          />
        </SettingsRow>
        <SettingsRow title="Effort" hint={`How long ${agent} thinks before it answers. Higher is slower and more thorough.`}>
          <Select
            className="align-end"
            label="Default effort"
            disabled={!settings || efforts.length === 0}
            value={d.effort ?? ""}
            onChange={(v) => set({ effort: (v || undefined) as Effort | undefined })}
            options={[
              { value: "", label: "Claude Code's choice", sub: claude.effort ? EFFORTS.find((x) => x.value === claude.effort)?.label : undefined },
              ...EFFORTS.filter((e) => efforts.includes(e.value)).map((e) => ({ value: e.value, label: e.label })),
            ]}
          />
        </SettingsRow>
        <SettingsRow title="Permission mode" hint={withAgent(MODES.find((m) => m.value === (d.mode ?? "default"))?.desc ?? "", agent)}>
          <Select
            className="align-end"
            label="Default permission mode"
            disabled={!settings}
            value={d.mode ?? "default"}
            onChange={(v) => set({ mode: v === "default" ? undefined : (v as PermissionMode) })}
            options={MODES.map((m) => ({ value: m.value, label: m.label }))}
          />
        </SettingsRow>
      </SettingsGroup>
      <SavedNote saved={saved} error={error} />
    </>
  );
}
