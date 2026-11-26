import { useEffect, useMemo, useRef, useState } from "react";
import { LogOut, Server, X } from "lucide-react";
import { LOCAL, type MachineInfo } from "../api";
import { GROUP_LABEL, SETTINGS_SECTIONS, SettingsContext, type SettingsContextValue } from "./sections";
import "./settings.css";

/**
 * Settings, as a dialog over the page: a menu of sections on the left (a row of tabs on a
 * phone) and the chosen section on the right. Sections live in sections.tsx.
 */
export function Settings({
  section,
  onSection,
  onClose,
  machines,
  reloadMachines,
  signOut,
  openView,
  initialMachine = LOCAL,
}: {
  section: string;
  onSection: (id: string) => void;
  onClose: () => void;
  machines: MachineInfo[];
  reloadMachines: () => Promise<void>;
  signOut: () => void;
  openView: (view: "routines" | "usage", machine: string) => void;
  initialMachine?: string;
}) {
  const current = SETTINGS_SECTIONS.find((s) => s.id === section) ?? SETTINGS_SECTIONS[0];
  // Which machine the "Each machine" sections show; only reachable ones can be picked.
  const reachable = machines.filter((m) => m.local || m.online);
  const [picked, setPicked] = useState(initialMachine);
  const machine = reachable.some((m) => m.id === picked) ? picked : LOCAL;
  const ctx = useMemo<SettingsContextValue>(
    () => ({ machines, reloadMachines, machine, openView, show: onSection, close: onClose, signOut }),
    [machines, reloadMachines, machine, openView, onSection, onClose, signOut],
  );
  const dialog = useRef<HTMLDivElement>(null);

  // Focus the open section's menu entry, and give focus back to whatever opened Settings.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    dialog.current?.querySelector<HTMLElement>('.st-nav [aria-current="page"]')?.focus();
    return () => before?.focus?.();
  }, []);

  // On a phone the menu is a row of tabs: keep the open one in view.
  useEffect(() => {
    dialog.current?.querySelector<HTMLElement>('.st-nav [aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [current.id]);

  const groups = [...new Set(SETTINGS_SECTIONS.map((s) => s.group))];
  const Body = current.Component;

  return (
    <div className="cp-backdrop st-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={dialog}
        className="settings"
        role="dialog"
        aria-modal="true"
        aria-labelledby="st-title"
        onKeyDown={(e) => {
          if (e.key !== "Escape" || e.defaultPrevented) return;
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }}
      >
        <nav className="st-nav" aria-label="Settings">
          <h2 className="st-nav-h">Settings</h2>
          {groups.map((g) => (
            <div key={g} className="st-nav-group" role="group" aria-label={GROUP_LABEL[g]}>
              <div className="st-nav-label" aria-hidden="true">
                {GROUP_LABEL[g]}
              </div>
              {SETTINGS_SECTIONS.filter((s) => s.group === g).map((s) => (
                <button key={s.id} className="st-nav-item" aria-current={s.id === current.id ? "page" : undefined} onClick={() => onSection(s.id)}>
                  <s.Icon size={15} strokeWidth={1.75} aria-hidden="true" />
                  <span>{s.label}</span>
                  {s.attention?.(ctx) && <span className="st-dot" aria-label="needs a look" />}
                </button>
              ))}
            </div>
          ))}
          <button className="st-nav-item st-signout" onClick={signOut}>
            <LogOut size={15} strokeWidth={1.75} aria-hidden="true" />
            <span>Sign out</span>
          </button>
        </nav>
        <div className="st-body">
          <header className="st-head">
            <h2 id="st-title">{current.label}</h2>
            {current.group === "machine" && reachable.length > 1 && (
              <label className="st-machine">
                <Server size={14} strokeWidth={1.75} aria-hidden="true" />
                <span className="sr-only">Machine</span>
                <select value={machine} onChange={(e) => setPicked(e.target.value)}>
                  {reachable.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name || "This computer"}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <span className="st-head-gap" />
            <button className="btn icon sm muted" aria-label="Close settings" title="Close (Esc)" onClick={onClose}>
              <X size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </header>
          <div className="st-scroll">
            <div className="st-content">
              <SettingsContext.Provider value={ctx}>
                <Body key={current.group === "machine" ? machine : undefined} />
              </SettingsContext.Provider>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
