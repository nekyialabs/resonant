import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, LogOut, Server, X } from "lucide-react";
import { LOCAL, type MachineInfo } from "../api";
import { AgentNameContext, agentNameOf, agentNamesOf } from "../agent";
import { devicesListed } from "../devicesApi";
import { GROUP_LABEL, SETTINGS_SECTIONS, SettingsContext, type SettingsContextValue } from "./sections";
import "./settings.css";
import { Select } from "../components/ui/Select";
import { Boundary } from "../components/ui/Boundary";

const PHONE = "(max-width: 640px)";
function usePhone() {
  const [phone, setPhone] = useState(() => window.matchMedia(PHONE).matches);
  useEffect(() => {
    const mq = window.matchMedia(PHONE);
    const on = () => setPhone(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return phone;
}

/**
 * Settings, as a dialog over the page: a menu of sections on the left and the chosen
 * section on the right. On a phone it's a full screen list of sections you tap into, with
 * a back arrow, like iOS Settings (mobile pass). Sections live in sections.tsx.
 * `section` "" means no section was asked for: the list on a phone, the first one elsewhere.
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
  const phone = usePhone();
  const atList = phone && !section;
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
  const edge = useRef<{ x: number; y: number } | null>(null);

  // Focus the open section's menu entry, and give focus back to whatever opened Settings.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    if (!window.matchMedia(PHONE).matches) dialog.current?.querySelector<HTMLElement>('.st-nav [aria-current="page"]')?.focus();
    return () => before?.focus?.();
  }, []);

  // A phone moves between the list and a section: start each at the top, focus on its heading.
  const lastSection = useRef(section);
  useEffect(() => {
    if (!phone || lastSection.current === section) return;
    const back = !section;
    const from = lastSection.current;
    lastSection.current = section;
    const el = dialog.current;
    if (!el) return;
    el.querySelector(".st-scroll")?.scrollTo(0, 0);
    if (back) el.querySelector<HTMLElement>(`.st-list-row[data-id="${from}"]`)?.focus({ preventScroll: false });
    else el.querySelector<HTMLElement>(".st-back")?.focus({ preventScroll: true });
  }, [phone, section]);

  // Devices (the iPhone app, not ready for everyone yet) is in the menu only where it's in use.
  const [withDevices, setWithDevices] = useState(false);
  useEffect(() => {
    devicesListed().then(setWithDevices, () => {});
  }, []);
  const sections = SETTINGS_SECTIONS.filter((s) => s.id !== "devices" || withDevices);
  const groups = [...new Set(sections.map((s) => s.group))];
  const Body = current.Component;

  const close = (
    <button className="btn icon sm muted st-close" aria-label="Close settings" title="Close (Esc)" onClick={onClose}>
      <X size={16} strokeWidth={1.75} aria-hidden="true" />
    </button>
  );

  return (
    <div className="cp-backdrop st-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={dialog}
        className={`settings ${atList ? "at-list" : "at-section"}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="st-title"
        // A swipe in from the left edge goes back to the list, as in iOS Settings.
        onTouchStart={(e) => {
          const t = e.touches[0];
          edge.current = phone && section && t.clientX < 28 ? { x: t.clientX, y: t.clientY } : null;
        }}
        onTouchEnd={(e) => {
          const from = edge.current;
          edge.current = null;
          if (!from) return;
          const t = e.changedTouches[0];
          if (t.clientX - from.x > 60 && Math.abs(t.clientY - from.y) < t.clientX - from.x) onSection("");
        }}
        onKeyDown={(e) => {
          if (e.key !== "Escape" || e.defaultPrevented) return;
          e.preventDefault();
          e.stopPropagation();
          // On a phone, Escape (a keyboard on an iPad, say) steps back to the list first.
          if (phone && section) onSection("");
          else onClose();
        }}
      >
        {phone && atList && (
          <div className="st-phone-list" key="list">
            <header className="st-head">
              <h2 id="st-title">Settings</h2>
              <span className="st-head-gap" />
              {close}
            </header>
            <div className="st-scroll">
              <div className="st-content st-list">
                {groups.map((g) => (
                  <section key={g} className="st-group" aria-label={GROUP_LABEL[g]}>
                    <h3 className="st-group-h">{GROUP_LABEL[g]}</h3>
                    <div className="st-card">
                      {sections.filter((s) => s.group === g).map((s) => (
                        <button key={s.id} data-id={s.id} className="st-list-row" onClick={() => onSection(s.id)}>
                          <span className="st-list-ic">
                            <s.Icon size={16} strokeWidth={1.75} aria-hidden="true" />
                          </span>
                          <span className="st-list-label">{s.label}</span>
                          {s.attention?.(ctx) && <span className="st-dot" aria-label="needs a look" />}
                          <ChevronRight className="st-list-chev" size={16} strokeWidth={1.75} aria-hidden="true" />
                        </button>
                      ))}
                    </div>
                  </section>
                ))}
                <div className="st-card">
                  <button className="st-list-row st-list-signout" onClick={signOut}>
                    <span className="st-list-ic">
                      <LogOut size={16} strokeWidth={1.75} aria-hidden="true" />
                    </span>
                    <span className="st-list-label">Sign out</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
        {!phone && (
          <nav className="st-nav" aria-label="Settings">
            <h2 className="st-nav-h">Settings</h2>
            {groups.map((g) => (
              <div key={g} className="st-nav-group" role="group" aria-label={GROUP_LABEL[g]}>
                <div className="st-nav-label" aria-hidden="true">
                  {GROUP_LABEL[g]}
                </div>
                {sections.filter((s) => s.group === g).map((s) => (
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
        )}
        {!atList && (
          <div className="st-body" key={phone ? current.id : undefined}>
            <header className="st-head">
              {phone && (
                <button className="btn sm muted st-back" onClick={() => onSection("")} aria-label="Back to Settings">
                  <ChevronLeft size={20} strokeWidth={1.75} aria-hidden="true" />
                  <span aria-hidden="true">Settings</span>
                </button>
              )}
              <h2 id="st-title">{current.label}</h2>
              {current.group === "machine" && reachable.length > 1 && (
                <Select
                  variant="bare"
                  className="st-machine-select"
                  label="Machine"
                  icon={<Server size={14} strokeWidth={1.75} aria-hidden="true" />}
                  value={machine}
                  onChange={setPicked}
                  options={reachable.map((m) => ({ value: m.id, label: m.name || "This computer" }))}
                />
              )}
              <span className="st-head-gap" />
              {close}
            </header>
            <div className="st-scroll">
              <div className="st-content">
                <SettingsContext.Provider value={ctx}>
                  <AgentNameContext.Provider value={current.group === "machine" ? agentNameOf(machines, machine) : agentNamesOf(reachable)}>
                    <Boundary where={`the ${current.label} section`} resetKey={`${current.id}/${machine}`}>
                      <Body key={current.group === "machine" ? machine : undefined} />
                    </Boundary>
                  </AgentNameContext.Provider>
                </SettingsContext.Provider>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
