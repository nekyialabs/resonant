import { useEffect, useRef, useState } from "react";
import { ArrowUpCircle, Download, Package, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import { apiFor, type AvailablePlugin, type PluginInfo } from "../api";
import { Empty } from "../components/ui/Empty";
import { toast } from "../components/ui/toast";
import { useSettings } from "./sections";
import { ConfirmButton, ExtBar, ExtGroup, ExtSkeleton, Switch } from "./ext";
import { SavedNote, SettingsGroup, SettingsRow } from "./ui";
import { useExtensions } from "./useExtensions";
import { useMachineSettings } from "./useMachineSettings";

// Settings › Plugins and mods: installed plugins (on, off, update, uninstall), finding new
// ones in the marketplaces you added, the marketplaces themselves, and the Mods settings
// that were their own section before. Everything goes through `claude plugin`, so the
// terminal sees the same plugins.

export function PluginsSection() {
  const { machine } = useSettings();
  const ext = useExtensions(machine);
  const mods = useMachineSettings(machine);
  const info = ext.info;
  const plugins = info?.plugins ?? [];
  const installed = plugins.filter((p) => p.kind === "marketplace");
  const folders = plugins.filter((p) => p.kind === "folder");
  const builtin = plugins.filter((p) => p.kind === "builtin");

  const act = async (p: Pick<PluginInfo, "id" | "name" | "scope">, action: "enable" | "disable" | "update" | "uninstall", done: string) => {
    try {
      const r = await apiFor(machine).pluginAction({ action, id: p.id, ...(p.scope && action !== "update" ? { scope: p.scope } : {}) });
      if (!r.ok) throw new Error("Claude Code didn't finish that.");
      toast({ kind: "done", text: done });
      await ext.reload();
    } catch (err) {
      toast({ kind: "error", text: (err as Error).message });
    }
  };

  return (
    <>
      <p className="st-lead">
        Plugins bundle skills, commands, subagents, hooks and MCP servers into one install. Mods are plugins that also change how Clod looks or add panes beside the chat.
      </p>
      <ExtBar machine={machine} info={info} folder={ext.folder} loading={ext.loading} onRefresh={() => void ext.reload()} folderHint={false} />
      {ext.error && <p className="error small">{ext.error}</p>}
      {!info && ext.loading && <ExtSkeleton label="Asking Claude Code for its plugins" />}
      {info && (
        <ExtGroup title="Installed">
          {installed.length ? (
            installed.map((p) => <PluginRow key={p.id} plugin={p} onAct={act} />)
          ) : (
            <Empty Icon={Package} title="No plugins installed" compact>
              Find one below, from a marketplace you've added.
            </Empty>
          )}
        </ExtGroup>
      )}
      {info && <FindPlugins machine={machine} onInstalled={() => void ext.reload()} />}
      {info && <Marketplaces machine={machine} list={info.marketplaces} onChange={() => void ext.reload()} />}
      {folders.length > 0 && (
        <ExtGroup title="Loaded from folders" hint={<>From <code>CLOD_PLUGIN_DIRS</code> in that machine's .env, for a mod you're writing. Always on.</>}>
          {folders.map((p) => (
            <div key={p.id} className="ext-row">
              <div className="ext-main">
                <div className="ext-title">
                  <span className="ext-name">{p.name}</span>
                  {p.version && <span className="ext-ver">v{p.version}</span>}
                </div>
                {p.path && <div className="ext-meta"><code>{p.path}</code></div>}
              </div>
            </div>
          ))}
        </ExtGroup>
      )}
      <SettingsGroup title="Mods">
        <SettingsRow
          title="Mod panes in the side panel"
          hint="A pane a mod opens becomes a tab in the side panel. This uses an internal part of the Agent SDK, so a Claude Code update could break it. Sessions opened after a change follow it."
        >
          <Switch checked={mods.settings?.modPanes ?? false} disabled={!mods.settings} label="Mod panes" onChange={(on) => void mods.save({ modPanes: on })} />
        </SettingsRow>
      </SettingsGroup>
      <SavedNote saved={mods.saved} error={mods.error} />
      {builtin.length > 0 && (
        <details className="ext-details">
          <summary>Built into Claude Code · {builtin.length}</summary>
          <div className="st-card">
            {builtin.map((p) => (
              <PluginRow key={p.id} plugin={p} onAct={act} builtin />
            ))}
          </div>
        </details>
      )}
    </>
  );
}

function PluginRow({ plugin: p, onAct, builtin }: { plugin: PluginInfo; onAct: (p: PluginInfo, a: "enable" | "disable" | "update" | "uninstall", done: string) => Promise<void>; builtin?: boolean }) {
  const [busy, setBusy] = useState("");
  const run = (what: string, fn: () => Promise<void>) => {
    setBusy(what);
    void fn().finally(() => setBusy(""));
  };
  const name = builtin ? p.name.replace(/^cc-plugin-/, "") : p.name;
  return (
    <div className={`ext-row ${p.enabled ? "" : "is-off"}`}>
      <div className="ext-main">
        <div className="ext-title">
          <span className="ext-name">{name}</span>
          {p.version && <span className="ext-ver">v{p.version}</span>}
          {p.marketplace && !builtin && <span className="machine-tag">{p.marketplace}</span>}
          {p.scope && p.scope !== "user" && <span className="machine-tag">{p.scope}</span>}
        </div>
        {p.description && <div className="ext-desc">{p.description}</div>}
        {p.errors.map((e) => (
          <div key={e} className="ext-err">
            {e}
          </div>
        ))}
      </div>
      <div className="ext-ctl">
        {!builtin && (
          <>
            <button className="btn xs muted icon" title={`Update ${name}`} aria-label={`Update ${name}`} disabled={!!busy} data-busy={busy === "update" || undefined} onClick={() => run("update", () => onAct(p, "update", `${name} is up to date.`))}>
              <ArrowUpCircle size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>
            <ConfirmButton label={`Uninstall ${name}`} confirm="Uninstall" disabled={!!busy} onConfirm={() => run("uninstall", () => onAct(p, "uninstall", `Uninstalled ${name}.`))} icon={<Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />} />
          </>
        )}
        <Switch checked={p.enabled} disabled={!!busy} label={`${name} on`} onChange={(on) => run("toggle", () => onAct(p, on ? "enable" : "disable", on ? `${name} is on.` : `${name} is off.`))} />
      </div>
    </div>
  );
}

function FindPlugins({ machine, onInstalled }: { machine: string; onInstalled: () => void }) {
  const [q, setQ] = useState("");
  const [res, setRes] = useState<{ plugins: AvailablePlugin[]; total: number; matches: number } | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [installing, setInstalling] = useState("");
  const [confirm, setConfirm] = useState<{ id: string; sha256: string; command: string } | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    const n = ++seq.current;
    const t = window.setTimeout(
      () => {
        setLoading(true);
        apiFor(machine)
          .availablePlugins(q)
          .then((r) => n === seq.current && (setRes(r), setError("")))
          .catch((err: Error) => n === seq.current && setError(err.message))
          .finally(() => n === seq.current && setLoading(false));
      },
      q ? 250 : 0,
    );
    return () => window.clearTimeout(t);
  }, [machine, q]);

  const install = async (p: AvailablePlugin, accept?: string) => {
    setInstalling(p.id);
    setConfirm(null);
    try {
      const r = await apiFor(machine).pluginAction({ action: "install", id: p.id, ...(accept ? { accept } : {}) });
      if (r.confirm) {
        setConfirm({ id: p.id, ...r.confirm });
        return;
      }
      toast({ kind: "done", text: `Installed ${p.name}. Open sessions pick it up now.` });
      setRes((cur) => cur && { ...cur, plugins: cur.plugins.map((x) => (x.id === p.id ? { ...x, installed: true } : x)) });
      onInstalled();
    } catch (err) {
      toast({ kind: "error", text: (err as Error).message });
    } finally {
      setInstalling("");
    }
  };

  const list = res?.plugins.slice(0, q ? 40 : 6) ?? [];
  return (
    <ExtGroup title="Find plugins" hint={res ? `${res.total.toLocaleString()} plugins in your marketplaces.` : undefined}>
      <div className="ext-find">
        <label className="ext-search">
          <Search size={14} strokeWidth={1.75} aria-hidden="true" />
          <input className="field" type="search" placeholder="Search by name or what it does" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search plugins" />
          {loading && <RefreshCw size={13} strokeWidth={1.75} aria-hidden="true" className="spin ext-search-spin" />}
        </label>
      </div>
      {error && <p className="error small ext-pad">{error}</p>}
      {res && !list.length && <p className="st-note ext-pad">Nothing matches “{q}”.</p>}
      {list.map((p) => (
        <div key={p.id} className="ext-row">
          <div className="ext-main">
            <div className="ext-title">
              <span className="ext-name">{p.name}</span>
              {p.version && <span className="ext-ver">v{p.version}</span>}
              <span className="machine-tag">{p.marketplace}</span>
            </div>
            {p.description && <div className="ext-desc">{p.description}</div>}
            {confirm?.id === p.id && (
              <div className="st-warn ext-confirm">
                <div>
                  <p>This marketplace runs a command to install it. Run it only if you trust where it comes from:</p>
                  <code>{confirm.command}</code>
                  <span>
                    <button className="btn xs primary" onClick={() => void install(p, confirm.sha256)}>
                      Run it and install
                    </button>{" "}
                    <button className="btn xs muted" onClick={() => setConfirm(null)}>
                      Cancel
                    </button>
                  </span>
                </div>
              </div>
            )}
          </div>
          <div className="ext-ctl">
            {p.installed ? (
              <span className="ext-state ok">Installed</span>
            ) : (
              <button className="btn xs" disabled={!!installing} data-busy={installing === p.id || undefined} onClick={() => void install(p)}>
                <Download size={13} strokeWidth={1.75} aria-hidden="true" />
                Install
              </button>
            )}
          </div>
        </div>
      ))}
      {!q && res && res.matches > list.length && <p className="st-note ext-pad">Search to see more.</p>}
    </ExtGroup>
  );
}

function Marketplaces({ machine, list, onChange }: { machine: string; list: { name: string; source: string; where: string }[]; onChange: () => void }) {
  const [source, setSource] = useState("");
  const [busy, setBusy] = useState("");
  const run = async (key: string, body: Parameters<ReturnType<typeof apiFor>["marketplaceAction"]>[0], done: string) => {
    setBusy(key);
    try {
      await apiFor(machine).marketplaceAction(body);
      toast({ kind: "done", text: done });
      onChange();
      return true;
    } catch (err) {
      toast({ kind: "error", text: (err as Error).message });
      return false;
    } finally {
      setBusy("");
    }
  };
  return (
    <ExtGroup
      title="Marketplaces"
      actions={
        list.length > 0 && (
          <button className="btn xs muted" disabled={!!busy} data-busy={busy === "all" || undefined} onClick={() => void run("all", { action: "update-all" }, "Marketplaces updated.")}>
            <RefreshCw size={13} strokeWidth={1.75} aria-hidden="true" />
            Update all
          </button>
        )
      }
    >
      {list.map((m) => (
        <div key={m.name} className="ext-row">
          <div className="ext-main">
            <span className="ext-name">{m.name}</span>
            {m.where && (
              <div className="ext-meta">
                <code>{m.where}</code>
              </div>
            )}
          </div>
          <div className="ext-ctl">
            <ConfirmButton label={`Remove ${m.name}`} confirm="Remove" disabled={!!busy} onConfirm={() => void run(m.name, { action: "remove", name: m.name }, `Removed ${m.name}.`)} icon={<Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />} />
          </div>
        </div>
      ))}
      <form
        className="ext-row ext-add-row"
        onSubmit={(e) => {
          e.preventDefault();
          if (source.trim()) void run("add", { action: "add", source: source.trim() }, `Added ${source.trim()}.`).then((ok) => ok && setSource(""));
        }}
      >
        <input className="field mono" value={source} onChange={(e) => setSource(e.target.value)} placeholder="owner/repo, a URL or a folder" aria-label="Marketplace to add" spellCheck={false} autoCapitalize="off" />
        <button className="btn sm" type="submit" disabled={!source.trim() || !!busy} data-busy={busy === "add" || undefined}>
          <Plus size={14} strokeWidth={1.75} aria-hidden="true" />
          Add
        </button>
      </form>
    </ExtGroup>
  );
}
