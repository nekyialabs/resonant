import { useEffect, useRef, useState, type ReactNode } from "react";
import { Folder, RefreshCw, RotateCw } from "lucide-react";
import { apiFor, type ExtensionsInfo } from "../api";
import { Select } from "../components/ui/Select";
import { toast } from "../components/ui/toast";
import { Skeleton, SkeletonGroup } from "../components/ui/Skeleton";
import { folderLabel, useRecentFolders } from "./useExtensions";

// Pieces the Skills, MCP servers and Plugins sections share.

/** The folder the lists are for, checking again, and reloading the sessions open now. */
export function ExtBar({
  machine,
  info,
  folder,
  onFolder,
  loading,
  onRefresh,
  folderHint = true,
}: {
  machine: string;
  info: ExtensionsInfo | null;
  folder: string;
  onFolder?: (f: string) => void;
  loading: boolean;
  onRefresh: () => void;
  folderHint?: boolean;
}) {
  const recent = useRecentFolders(machine);
  const [reloading, setReloading] = useState(false);
  const homeDir = info?.home ?? "";
  const options = [{ value: "", label: "Home", sub: "every folder" }, ...recent.filter((f) => f !== homeDir).map((f) => ({ value: f, label: folderLabel(f, homeDir), sub: f }))];
  if (folder && !options.some((o) => o.value === folder)) options.push({ value: folder, label: folderLabel(folder, homeDir), sub: folder });

  const reloadOpen = async () => {
    setReloading(true);
    try {
      const r = await apiFor(machine).reloadOpen();
      const n = r.done + r.later;
      toast({
        kind: r.failed ? "error" : "done",
        text: !n && !r.failed ? "No sessions are open, so there was nothing to reload." : `Reloaded ${r.done} open ${r.done === 1 ? "session" : "sessions"}${r.later ? `, and ${r.later} more after ${r.later === 1 ? "its turn" : "their turns"}` : ""}${r.failed ? `. ${r.failed} couldn't reload` : ""}.`,
      });
      onRefresh();
    } catch (err) {
      toast({ kind: "error", text: (err as Error).message });
    } finally {
      setReloading(false);
    }
  };

  return (
    <div className="ext-bar">
      {onFolder && (
        <Select
          className="ext-folder"
          label="Folder"
          icon={<Folder size={14} strokeWidth={1.75} aria-hidden="true" />}
          value={folder}
          onChange={onFolder}
          options={options}
        />
      )}
      <span className="ext-bar-gap" />
      <button className="btn sm muted" onClick={onRefresh} disabled={loading} title="Start Claude Code in this folder and ask again">
        <RefreshCw size={13} strokeWidth={1.75} aria-hidden="true" className={loading ? "spin" : ""} />
        Check again
      </button>
      <button className="btn sm" onClick={reloadOpen} data-busy={reloading || undefined} disabled={reloading} title="Reload plugins, skills and MCP servers in every open session">
        <RotateCw size={13} strokeWidth={1.75} aria-hidden="true" />
        Reload open sessions
      </button>
      {folderHint && onFolder && (
        <p className="st-note ext-bar-note">
          {folder ? "What a new session in this folder gets, including the folder's own." : "What a new session gets anywhere. Pick a folder to see its own as well."}
          {info && info.openSessions > 0 && (
            <> {info.openSessions === 1 ? "One session is" : `${info.openSessions} sessions are`} open: changes reach {info.openSessions === 1 ? "it" : "them"} straight away.</>
          )}
        </p>
      )}
    </div>
  );
}

/** A coloured dot with its meaning in words beside it, for screen readers too. */
export function StatusDot({ tone, label }: { tone: "ok" | "bad" | "warn" | "wait" | "off"; label: string }) {
  return (
    <span className={`ext-dot ${tone}`} title={label}>
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** A button that asks once more before it acts: first press arms it, the second runs it. */
export function ConfirmButton({ label, confirm, onConfirm, icon, disabled }: { label: string; confirm: string; onConfirm: () => void; icon: ReactNode; disabled?: boolean }) {
  const [armed, setArmed] = useState(false);
  const timer = useRef<number>(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <button
      className={`btn xs ${armed ? "danger" : "muted"} ${armed ? "" : "icon"}`}
      aria-label={armed ? confirm : label}
      title={armed ? undefined : label}
      disabled={disabled}
      onBlur={() => setArmed(false)}
      onClick={() => {
        if (armed) {
          setArmed(false);
          onConfirm();
          return;
        }
        setArmed(true);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setArmed(false), 4000);
      }}
    >
      {icon}
      {armed && <span>{confirm}</span>}
    </button>
  );
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (on: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <label className="switch" title={label}>
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span aria-hidden="true" />
      <span className="sr-only">{label}</span>
    </label>
  );
}

export function ExtGroup({ title, hint, children, actions }: { title: ReactNode; hint?: ReactNode; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="st-group">
      <h3 className="st-group-h">
        {title}
        {actions && <span className="st-open">{actions}</span>}
      </h3>
      {hint && <p className="st-note ext-group-hint">{hint}</p>}
      <div className="st-card">{children}</div>
    </section>
  );
}

/** Loading rows that keep the section's shape. */
export function ExtSkeleton({ label }: { label: string }) {
  return (
    <SkeletonGroup label={label} className="st-card ext-skel">
      {[0, 1, 2].map((i) => (
        <div key={i} className="ext-row">
          <Skeleton w={8} h={8} r={4} />
          <div className="ext-main">
            <Skeleton w={`${30 + i * 12}%`} h={12} />
            <Skeleton w={`${55 - i * 8}%`} h={10} />
          </div>
        </div>
      ))}
    </SkeletonGroup>
  );
}
