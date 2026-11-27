import { useEffect, useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { onThemeChange, readTheme, setTheme, type ThemePref } from "../theme";
import { SHORTCUTS, comboKeys } from "../shortcuts";
import { SettingsGroup, SettingsRow } from "./ui";
import { thumbRef } from "../components/ui/thumb";
import { isTouch } from "../mobile";
import { TOOL_CALLS, useToolCalls } from "../toolCalls";

const THEMES: { id: ThemePref; label: string; Icon: typeof Sun }[] = [
  { id: "system", label: "System", Icon: Monitor },
  { id: "light", label: "Light", Icon: Sun },
  { id: "dark", label: "Dark", Icon: Moon },
];

export function AppearanceSection() {
  const [pref, setPref] = useState<ThemePref>(readTheme);
  const [toolCalls, setToolCalls] = useToolCalls();
  useEffect(() => onThemeChange(setPref), []);
  return (
    <SettingsGroup>
      <SettingsRow
        title="Theme"
        // A phone has no keyboard shortcut to mention.
        hint={isTouch() ? "System follows this device." : `System follows this device. ${comboKeys(SHORTCUTS.cycleTheme.combo).join("+")} switches from anywhere.`}
      >
        <div className="seg" role="radiogroup" aria-label="Theme" ref={thumbRef}>
          {THEMES.map(({ id, label, Icon }) => (
            <label key={id} className={pref === id ? "on" : ""}>
              <input
                type="radio"
                name="clod-theme"
                value={id}
                checked={pref === id}
                onChange={() => {
                  setPref(id);
                  setTheme(id);
                }}
              />
              <span>
                <Icon size={14} strokeWidth={1.75} aria-hidden="true" />
                {label}
              </span>
            </label>
          ))}
        </div>
      </SettingsRow>
      <SettingsRow
        title="Tool calls in chat"
        hint={`${TOOL_CALLS.find((t) => t.id === toolCalls)?.hint ?? ""} Approvals, questions, artifacts and errors always show. On this device only.`}
      >
        <div className="seg seg-wrap" role="radiogroup" aria-label="Tool calls in chat" ref={thumbRef}>
          {TOOL_CALLS.map(({ id, label }) => (
            <label key={id} className={toolCalls === id ? "on" : ""}>
              <input type="radio" name="clod-tool-calls" value={id} checked={toolCalls === id} onChange={() => setToolCalls(id)} />
              <span>{label}</span>
            </label>
          ))}
        </div>
      </SettingsRow>
    </SettingsGroup>
  );
}
