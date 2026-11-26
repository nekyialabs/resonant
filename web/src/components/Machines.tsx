import { Server } from "lucide-react";
import type { MachineInfo } from "../api";

/** Top of the sidebar: show every machine's sessions, or one machine's. */
export function MachineSwitch({ machines, value, onChange }: { machines: MachineInfo[]; value: string; onChange: (id: string) => void }) {
  return (
    <label className="sb-machine">
      <Server size={14} strokeWidth={1.75} aria-hidden="true" />
      <span className="sr-only">Machine</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="all">All machines</option>
        {machines.map((m) => (
          <option key={m.id} value={m.id} disabled={!m.online}>
            {m.name || "This computer"}
            {m.online ? "" : " (offline)"}
          </option>
        ))}
      </select>
    </label>
  );
}
