/**
 * How the sidebar sorts open sessions once there is more than one machine: one section per
 * machine (in the machine list's order, so they don't swap places as you work), each with its
 * home sessions first, then its folders by recent activity, then the one-off folders gathered
 * into "Other folders". Sessions in a git worktree sit in their repository's folder. Pure, so it
 * can be tested without a page.
 */

export interface GroupRow {
  machine: string;
  cwd?: string | null;
  /** A session in a git worktree goes under its repository's main folder, not the worktree's own. */
  worktree?: { main: string } | null;
  home?: boolean;
  lastModified: number;
}

export interface FolderGroup<T extends GroupRow> {
  /** For remembering whether it's folded. This machine's folders keep their old key (the path). */
  key: string;
  cwd: string;
  machine: string;
  list: T[];
}

export interface MachineGroup<T extends GroupRow> {
  machine: string;
  /** Home sessions: Resonant shows them but never opens them, so they get a fixed place. */
  home: T[];
  folders: FolderGroup<T>[];
  /** Folders with a single session, and sessions with no folder, in one group. */
  other: FolderGroup<T> | null;
  /** Every open session in the section. */
  count: number;
}

export const OTHER = "::other";

/** The folder key the sidebar has always used, so folded folders stay folded. */
export function folderKey(machine: string, cwd: string, local: string): string {
  return machine === local ? cwd : `${machine}:${cwd}`;
}

/** `rows` should already be sorted, most recently active first. */
export function groupByMachine<T extends GroupRow>(rows: readonly T[], machines: readonly string[], local: string): MachineGroup<T>[] {
  const order = [...machines];
  for (const r of rows) if (!order.includes(r.machine)) order.push(r.machine);
  return order.map((machine) => groupMachine(rows.filter((r) => r.machine === machine), machine, local));
}

export function groupMachine<T extends GroupRow>(rows: readonly T[], machine: string, local: string): MachineGroup<T> {
  const home = rows.filter((r) => r.home);
  const byFolder = new Map<string, FolderGroup<T>>();
  for (const r of rows) {
    if (r.home) continue;
    const cwd = r.worktree?.main ?? r.cwd ?? "";
    const key = folderKey(machine, cwd, local);
    if (!byFolder.has(key)) byFolder.set(key, { key, cwd, machine, list: [] });
    byFolder.get(key)!.list.push(r);
  }
  const all = [...byFolder.values()];
  // A one-session folder, or no folder at all. Gathered only when there are two or more of
  // them: a group of one would just be the same folder under another name.
  const oneOff = (f: FolderGroup<T>) => f.list.length === 1 || f.cwd === "";
  const loose = all.filter(oneOff);
  const gather = loose.length >= 2;
  const folders = gather ? all.filter((f) => !oneOff(f)) : all;
  const other = gather
    ? { key: `${machine}${OTHER}`, cwd: "", machine, list: loose.flatMap((f) => f.list).sort((a, b) => b.lastModified - a.lastModified) }
    : null;
  return { machine, home, folders, other, count: rows.length };
}
