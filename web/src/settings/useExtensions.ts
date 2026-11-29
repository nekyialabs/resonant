import { useCallback, useEffect, useRef, useState } from "react";
import { apiFor, type ExtensionsInfo } from "../api";

// Skills, MCP servers and plugins on one machine, for one folder. Project and local MCP
// servers and project skills depend on the folder, so the sections share a folder pick
// (kept while you move between them).

const picked = new Map<string, string>();

export function useExtensions(machine: string) {
  const [folder, setFolderState] = useState(() => picked.get(machine) ?? "");
  const [info, setInfo] = useState<ExtensionsInfo | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);

  const load = useCallback(
    async (fresh = false) => {
      const n = ++seq.current;
      setLoading(true);
      setError("");
      try {
        const next = await apiFor(machine).extensions(folder || undefined, fresh);
        if (n === seq.current) setInfo(next);
      } catch (err) {
        if (n === seq.current) setError((err as Error).message);
      } finally {
        if (n === seq.current) setLoading(false);
      }
    },
    [machine, folder],
  );

  useEffect(() => void load(), [load]);

  const setFolder = (f: string) => {
    picked.set(machine, f);
    setFolderState(f);
  };

  return { info, error, loading, folder, setFolder, reload: () => load(true), setInfo };
}

/** Folders with sessions on that machine, most recent first, for the folder pick. */
export function useRecentFolders(machine: string): string[] {
  const [list, setList] = useState<string[]>([]);
  useEffect(() => {
    let cancelled = false;
    apiFor(machine)
      .sessions()
      .then(({ sessions }) => {
        const seen = new Map<string, number>();
        for (const s of sessions) if (s.cwd) seen.set(s.cwd, Math.max(seen.get(s.cwd) ?? 0, s.lastModified));
        if (!cancelled) setList([...seen].sort((a, b) => b[1] - a[1]).map(([cwd]) => cwd).slice(0, 12));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [machine]);
  return list;
}

/** "node server.js --port 3" → ["node", "server.js", "--port", "3"], with quotes kept together. */
export function splitCommand(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  let has = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"' && (line[i + 1] === '"' || line[i + 1] === "\\")) cur += line[++i];
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (cur || has) out.push(cur);
      cur = "";
      has = false;
    } else cur += ch;
  }
  if (cur || has) out.push(cur);
  return out;
}

/** "KEY=value" (or "Name: value") lines into an object; blank lines are skipped. */
export function parsePairs(text: string, sep: "=" | ":"): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    const i = t.indexOf(sep);
    if (i < 1) throw new Error(`Write each line as name${sep === "=" ? "=" : ": "}value.`);
    out[t.slice(0, i).trim()] = t.slice(i + 1).trim();
  }
  return out;
}

/**
 * A pasted MCP config: {"mcpServers": {"name": {...}}}, {"name": {...}} or one server's own
 * {...}. Returns each server found.
 */
export function parseMcpJson(text: string, fallbackName: string): { name: string; config: Record<string, unknown> }[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("That isn't valid JSON.");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Paste a JSON object.");
  const obj = data as Record<string, unknown>;
  const isServer = (v: unknown) => !!v && typeof v === "object" && ("command" in (v as object) || "url" in (v as object));
  if (isServer(obj)) {
    if (!fallbackName) throw new Error("Give the server a name.");
    return [{ name: fallbackName, config: obj }];
  }
  const servers = (obj.mcpServers && typeof obj.mcpServers === "object" ? obj.mcpServers : obj) as Record<string, unknown>;
  const found = Object.entries(servers).filter(([, v]) => isServer(v));
  if (!found.length) throw new Error("No server found in that JSON: each needs a command or a url.");
  return found.map(([name, config]) => ({ name, config: config as Record<string, unknown> }));
}

export const folderLabel = (folder: string, home: string) => {
  if (!folder || folder === home) return "Home";
  const parts = folder.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || folder;
};
