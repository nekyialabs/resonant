import { createContext, useContext, type ComponentType } from "react";
import { AudioLines, Bell, BookMarked, Bot, CalendarClock, ChartColumn, Palette, Plug, Puzzle, Server, SlidersHorizontal, Smartphone, Sparkles, SquareTerminal, Stethoscope, WandSparkles, type LucideIcon } from "lucide-react";
import type { MachineInfo } from "../api";
import { AppearanceSection } from "./Appearance";
import { DeviceSection } from "./Device";
import { MachinesSection } from "./MachinesSection";
import { DevicesSection } from "./DevicesSection";
import { ClaudeCodeSection } from "./ClaudeCode";
import { DefaultsSection } from "./Defaults";
import { DiagnosticsSection } from "./Diagnostics";
import { GeneralSection } from "./General";
import { HearingSection } from "./Hearing";
import { McpSection } from "./McpSection";
import { PluginsSection } from "./PluginsSection";
import { SkillsSection } from "./SkillsSection";
import { RoutinesSection } from "./RoutinesSection";
import { UsageSection } from "./UsageSection";
import { machinesNeedAttention } from "./attention";
import { TerminalSection } from "./TerminalSection";
import { KeepSection } from "./KeepSection";

// The sections of Settings, in the order the menu shows them.
//
// To add one: write a component (it gets everything below from useSettings()), then add an
// entry here. "device" sections are about the browser you're using; "machine" sections are
// about one machine's Resonant, picked at the top of the section (useSettings().machine);
// "clod" sections cover every machine at once. Keep `id` short and stable: it's what
// openSettings("<id>") and the command palette use to open the section.

export interface SettingsSection {
  id: string;
  label: string;
  Icon: LucideIcon;
  group: "device" | "machine" | "clod";
  Component: ComponentType;
  /** A dot on the menu entry, and on the footer's Settings button, when something needs a look. */
  attention?: (ctx: { machines: MachineInfo[] }) => boolean;
}

export const SETTINGS_SECTIONS: SettingsSection[] = [
  { id: "appearance", label: "Appearance", Icon: Palette, group: "device", Component: AppearanceSection },
  { id: "device", label: "Notifications and app", Icon: Bell, group: "device", Component: DeviceSection },
  { id: "defaults", label: "Defaults", Icon: Sparkles, group: "machine", Component: DefaultsSection },
  { id: "routines", label: "Routines and wakes", Icon: CalendarClock, group: "machine", Component: RoutinesSection },
  { id: "mcp", label: "MCP servers", Icon: Plug, group: "machine", Component: McpSection },
  { id: "skills", label: "Skills", Icon: WandSparkles, group: "machine", Component: SkillsSection },
  { id: "mods", label: "Plugins and mods", Icon: Puzzle, group: "machine", Component: PluginsSection },
  { id: "terminal", label: "Terminal", Icon: SquareTerminal, group: "machine", Component: TerminalSection },
  { id: "keep", label: "Keep", Icon: BookMarked, group: "machine", Component: KeepSection },
  { id: "usage", label: "Usage", Icon: ChartColumn, group: "machine", Component: UsageSection },
  { id: "hearing", label: "Hearing", Icon: AudioLines, group: "machine", Component: HearingSection },
  { id: "general", label: "General", Icon: SlidersHorizontal, group: "machine", Component: GeneralSection },
  { id: "diagnostics", label: "Diagnostics", Icon: Stethoscope, group: "machine", Component: DiagnosticsSection },
  { id: "machines", label: "Machines", Icon: Server, group: "clod", Component: MachinesSection, attention: machinesNeedAttention },
  { id: "devices", label: "Devices", Icon: Smartphone, group: "clod", Component: DevicesSection },
  { id: "claude", label: "Claude Code", Icon: Bot, group: "clod", Component: ClaudeCodeSection },
];

export const GROUP_LABEL: Record<SettingsSection["group"], string> = { device: "This device", machine: "Each machine", clod: "All machines" };

export interface SettingsContextValue {
  machines: MachineInfo[];
  reloadMachines: () => Promise<void>;
  /** The machine "machine" sections are about, picked at the top of the section. */
  machine: string;
  /** Close Settings and open a page of the app for a machine. */
  openView: (view: "routines" | "usage", machine: string) => void;
  /** Switch to another section. */
  show: (id: string) => void;
  close: () => void;
  signOut: () => void;
}

export const SettingsContext = createContext<SettingsContextValue | null>(null);

export function useSettings(): SettingsContextValue {
  const ctx = useContext(SettingsContext);
  if (!ctx) throw new Error("useSettings outside Settings");
  return ctx;
}

/** The first section that asks for a look, for the dot on the footer's Settings button. */
// The page reads this from ./attention, which doesn't load the sections; a new attention check goes there too.
export { needsAttention } from "./attention";
