import { Server } from "lucide-react";
import type { MachineInfo } from "../api";
import { Select } from "./ui/Select";

/** Top of the sidebar: show every machine's sessions, or one machine's. */
export function MachineSwitch({ machines, value, onChange }: { machines: MachineInfo[]; value: string; onChange: (id: string) => void }) {
  return (
    <Select
      variant="bare"
      className="sb-machine-select"
      label="Machine"
      icon={<Server size={14} strokeWidth={1.75} aria-hidden="true" />}
      value={value}
      onChange={onChange}
      options={[
        { value: "all", label: "All machines" },
        ...machines.map((m) => ({ value: m.id, label: m.name || "This computer", sub: m.online ? undefined : "offline", disabled: !m.online, dot: m.online ? ("on" as const) : ("off" as const) })),
      ]}
    />
  );
}
