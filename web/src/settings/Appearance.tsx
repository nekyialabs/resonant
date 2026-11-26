import { useEffect, useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { onThemeChange, readTheme, setTheme, type ThemePref } from "../theme";
import { SHORTCUTS, comboKeys } from "../shortcuts";
import { SettingsGroup, SettingsRow } from "./ui";
import { thumbRef } from "../components/ui/thumb";
import { isTouch } from "../mobile";

const THEMES: { id: ThemePref; label: string; Icon: typeof Sun }[] = [
  { id: "system", label: "System", Icon: Monitor },
  { id: "light", label: "Light", Icon: Sun },
  { id: "dark", label: "Dark", Icon: Moon },
];

export function AppearanceSection() {
  const [pref, setPref] = useState<ThemePref>(readTheme);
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
    </SettingsGroup>
  );
}
