import type { MachineInfo } from "../api";
import { mismatched } from "./versions";

// Which Settings section wants a look (the dot on the gear), kept apart from the sections
// themselves so the page can show the dot without loading Settings.

export const machinesNeedAttention = (ctx: { machines: MachineInfo[] }) => mismatched(ctx.machines).length > 0;

/** The first section that needs attention, in the sections' order, or null. */
export const needsAttention = (ctx: { machines: MachineInfo[] }) => (machinesNeedAttention(ctx) ? "machines" : null);
