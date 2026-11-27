import { useState } from "react";
import { ChevronRight, Plug, Plus, RefreshCw, Trash2 } from "lucide-react";
import { apiFor, type McpServerInfo } from "../api";
import { Empty } from "../components/ui/Empty";
import { Select } from "../components/ui/Select";
import { toast } from "../components/ui/toast";
import { useSettings } from "./sections";
import { ConfirmButton, ExtBar, ExtGroup, ExtSkeleton, StatusDot, Switch } from "./ext";
import { folderLabel, parseMcpJson, parsePairs, splitCommand, useExtensions } from "./useExtensions";
import { useAgentName } from "../agent";

// Settings › MCP servers: the servers a new session in a folder connects to, whether each
// one connected, its tools, and turning servers on and off, reconnecting, adding and
// removing them. Changes reach open sessions straight away (see server/extensions.ts).

const GROUPS: { key: string; title: string; hint?: string; match: (s: McpServerInfo) => boolean }[] = [
  { key: "user", title: "Every folder", match: (s) => s.source === "user" },
  { key: "folder", title: "This folder", match: (s) => s.source === "project" || s.source === "local" },
  { key: "plugin", title: "From plugins", hint: "They come and go with their plugin, under Plugins.", match: (s) => s.source === "plugin" },
  { key: "claudeai", title: "claude.ai connectors", hint: "Added and signed in to on claude.ai, under Settings › Connectors.", match: (s) => s.source === "claudeai" || s.transport === "claudeai" },
  { key: "other", title: "Set elsewhere", hint: "Set by your organisation or by a command line, so Clod can't change them.", match: () => true },
];

export function statusOf(s: McpServerInfo): { tone: "ok" | "bad" | "warn" | "wait" | "off"; label: string } {
  switch (s.status) {
    case "connected":
      return { tone: "ok", label: "Connected" };
    case "failed":
      return { tone: "bad", label: "Failed" };
    case "needs-auth":
      return { tone: "warn", label: "Needs sign-in" };
    case "pending":
      return { tone: "wait", label: "Connecting" };
    default:
      return { tone: "off", label: "Off" };
  }
}

export function McpSection() {
  const agent = useAgentName();
  const { machine } = useSettings();
  const ext = useExtensions(machine);
  const [adding, setAdding] = useState(false);
  const info = ext.info;
  const atHome = !ext.folder;

  const act = async (body: Parameters<ReturnType<typeof apiFor>["mcpAction"]>[0], done: string) => {
    try {
      const r = await apiFor(machine).mcpAction({ ...body, cwd: ext.folder || undefined });
      toast({ kind: "done", text: done + (r.sessions?.length ? ` Open sessions using it: ${r.sessions.length}.` : "") });
      await ext.reload();
    } catch (err) {
      toast({ kind: "error", text: (err as Error).message });
    }
  };

  const servers = info?.mcp ?? [];
  const placed = new Set<string>();
  const groups = GROUPS.map((g) => {
    const list = servers.filter((s) => !placed.has(s.name) && g.match(s));
    list.forEach((s) => placed.add(s.name));
    return { ...g, list };
  }).filter((g) => g.list.length);

  return (
    <>
      <p className="st-lead">MCP servers give {agent} extra tools, like a browser, a database or an app you use. Turn one off here, reconnect it after you change it, or add a new one.</p>
      <ExtBar machine={machine} info={info} folder={ext.folder} onFolder={ext.setFolder} loading={ext.loading} onRefresh={() => void ext.reload()} />
      {ext.error && <p className="error small">{ext.error}</p>}
      {!info && ext.loading && <ExtSkeleton label="Asking Claude Code for its MCP servers" />}
      {info && !servers.length && (
        <Empty Icon={Plug} title="No MCP servers yet" compact>
          {atHome ? "Add one below, or pick a folder to see the servers it brings." : "Nothing is set up for this folder or for every folder."}
        </Empty>
      )}
      {groups.map((g) => (
        <ExtGroup key={g.key} title={g.key === "folder" ? `This folder · ${folderLabel(ext.folder, info?.home ?? "")}` : g.title} hint={g.hint}>
          {g.list.map((s) => (
            <McpRow
              key={s.name}
              server={s}
              editable={g.key === "user" || g.key === "folder"}
              onToggle={(on) => act({ action: on ? "enable" : "disable", name: s.name }, on ? `${s.name} is on in ${atHome ? "your home folder" : "this folder"}.` : `${s.name} is off in ${atHome ? "your home folder" : "this folder"}.`)}
              onReconnect={() => act({ action: "reconnect", name: s.name }, `Reconnected ${s.name}.`)}
              onRemove={() => act({ action: "remove", name: s.name, scope: s.source }, `Removed ${s.name}.`)}
            />
          ))}
        </ExtGroup>
      ))}
      {info && (
        <section className="st-group">
          {adding ? (
            <AddServer
              atHome={atHome}
              folder={ext.folder}
              onCancel={() => setAdding(false)}
              onAdd={async (list, scope) => {
                for (const { name, config } of list) {
                  await apiFor(machine).mcpAction({ action: "add", name, scope, config, cwd: ext.folder || undefined });
                }
                setAdding(false);
                toast({ kind: "done", text: list.length === 1 ? `Added ${list[0].name}. Open sessions connect to it now.` : `Added ${list.length} servers.` });
                await ext.reload();
              }}
            />
          ) : (
            <div>
              <button className="btn sm" onClick={() => setAdding(true)}>
                <Plus size={14} strokeWidth={1.75} aria-hidden="true" />
                Add a server
              </button>
            </div>
          )}
        </section>
      )}
      {info && atHome && (
        <p className="st-note">
          Off and on are kept per folder, the way Claude Code keeps them. Here that's your home folder; pick a project to turn a server off just there.
        </p>
      )}
    </>
  );
}

function McpRow({
  server: s,
  editable,
  onToggle,
  onReconnect,
  onRemove,
}: {
  server: McpServerInfo;
  editable: boolean;
  onToggle: (on: boolean) => Promise<void>;
  onReconnect: () => Promise<void>;
  onRemove: () => Promise<void>;
}) {
  const agent = useAgentName();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<"" | "toggle" | "reconnect" | "remove">("");
  const st = statusOf(s);
  const run = (what: typeof busy, fn: () => Promise<void>) => {
    setBusy(what);
    void fn().finally(() => setBusy(""));
  };
  const kind = s.transport === "stdio" ? "Command" : s.transport === "claudeai" ? "Connector" : s.transport === "sdk" ? "Clod" : s.transport.toUpperCase();
  const name = s.plugin ? s.name.replace(/^plugin:[^:]+:/, "") : s.name;

  return (
    <div className={`ext-row ${s.status === "disabled" ? "is-off" : ""}`}>
      <StatusDot tone={st.tone} label={st.label} />
      <div className="ext-main">
        <div className="ext-title">
          <span className="ext-name">{name}</span>
          {s.plugin && <span className="machine-tag">{s.plugin}</span>}
          <span className={`ext-state ${st.tone}`}>{st.label}</span>
        </div>
        <div className="ext-meta" title={s.target}>
          <span>{kind}</span>
          {s.target && <code>{s.target}</code>}
        </div>
        {s.error && s.status !== "disabled" && <div className="ext-err">{s.error}</div>}
        {s.status === "needs-auth" && (
          <div className="ext-hint">
            Sign in from a session: ask {agent} to use {name} and it shows a sign-in link. On this machine's own terminal, <code>/mcp</code> does it too.
          </div>
        )}
        {s.tools.length > 0 && (
          <button className="ext-tools-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
            <ChevronRight size={13} strokeWidth={1.75} aria-hidden="true" className={open ? "rot" : ""} />
            {s.tools.length} {s.tools.length === 1 ? "tool" : "tools"}
            {s.version && <span className="ext-ver">v{s.version}</span>}
          </button>
        )}
        {open && (
          <ul className="ext-tools">
            {s.tools.map((t) => (
              <li key={t.name} title={t.description} className={t.description ? "has-desc" : undefined}>
                <code>{t.name}</code>
                {t.description && <span>{t.description}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="ext-ctl">
        {s.transport !== "sdk" && (
          <button className="btn xs muted icon" title={`Reconnect ${name}`} aria-label={`Reconnect ${name}`} disabled={!!busy || s.status === "disabled"} data-busy={busy === "reconnect" || undefined} onClick={() => run("reconnect", onReconnect)}>
            <RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
        )}
        {editable && (
          <ConfirmButton label={`Remove ${name}`} confirm="Remove" disabled={!!busy} onConfirm={() => run("remove", onRemove)} icon={<Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />} />
        )}
        {s.transport !== "sdk" && <Switch checked={s.status !== "disabled"} disabled={!!busy} label={`${name} on in this folder`} onChange={(on) => run("toggle", () => onToggle(on))} />}
      </div>
    </div>
  );
}

type Mode = "command" | "url" | "json";

function AddServer({
  atHome,
  folder,
  onAdd,
  onCancel,
}: {
  atHome: boolean;
  folder: string;
  onAdd: (list: { name: string; config: Record<string, unknown> }[], scope: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [mode, setMode] = useState<Mode>("command");
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [env, setEnv] = useState("");
  const [url, setUrl] = useState("");
  const [transport, setTransport] = useState("http");
  const [headers, setHeaders] = useState("");
  const [json, setJson] = useState("");
  const [scope, setScope] = useState("user");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setError("");
    try {
      let list: { name: string; config: Record<string, unknown> }[];
      if (mode === "json") list = parseMcpJson(json, name.trim());
      else {
        if (!name.trim()) throw new Error("Give the server a name.");
        if (mode === "command") {
          const parts = splitCommand(command);
          if (!parts.length) throw new Error("Give the command that starts the server.");
          const vars = parsePairs(env, "=");
          list = [{ name: name.trim(), config: { type: "stdio", command: parts[0], args: parts.slice(1), ...(Object.keys(vars).length ? { env: vars } : {}) } }];
        } else {
          const h = parsePairs(headers, ":");
          list = [{ name: name.trim(), config: { type: transport, url: url.trim(), ...(Object.keys(h).length ? { headers: h } : {}) } }];
        }
      }
      setBusy(true);
      await onAdd(list, scope);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const scopes = [
    { value: "user", label: "Every folder", sub: "just you" },
    ...(atHome
      ? []
      : [
          { value: "local", label: "This folder", sub: "just you" },
          { value: "project", label: "This folder, shared", sub: ".mcp.json" },
        ]),
  ];

  return (
    <form
      className="st-card st-form ext-add"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="ext-add-top">
        <div className="seg" role="radiogroup" aria-label="How the server runs">
          {(
            [
              ["command", "Command"],
              ["url", "Address"],
              ["json", "Paste JSON"],
            ] as const
          ).map(([v, l]) => (
            <label key={v}>
              <input type="radio" name="mcp-mode" checked={mode === v} onChange={() => setMode(v)} />
              <span>{l}</span>
            </label>
          ))}
        </div>
      </div>
      {mode !== "json" && (
        <label>
          Name
          <input className="field mono" value={name} onChange={(e) => setName(e.target.value)} placeholder="weather" autoFocus spellCheck={false} autoCapitalize="off" />
        </label>
      )}
      {mode === "command" && (
        <>
          <label>
            Command
            <input className="field mono" value={command} onChange={(e) => setCommand(e.target.value)} placeholder="npx -y @example/mcp-server" spellCheck={false} autoCapitalize="off" />
          </label>
          <label>
            Environment variables <span className="st-note">optional, one KEY=value a line</span>
            <textarea className="field mono" rows={2} value={env} onChange={(e) => setEnv(e.target.value)} placeholder="API_KEY=…" spellCheck={false} autoCapitalize="off" />
          </label>
        </>
      )}
      {mode === "url" && (
        <>
          <div className="ext-add-url">
            <label>
              Address
              <input className="field mono" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/mcp" spellCheck={false} autoCapitalize="off" inputMode="url" />
            </label>
            <label>
              Type
              <Select
                label="Type"
                value={transport}
                onChange={setTransport}
                options={[
                  { value: "http", label: "HTTP" },
                  { value: "sse", label: "SSE" },
                ]}
              />
            </label>
          </div>
          <label>
            Headers <span className="st-note">optional, one Name: value a line</span>
            <textarea className="field mono" rows={2} value={headers} onChange={(e) => setHeaders(e.target.value)} placeholder="Authorization: Bearer …" spellCheck={false} autoCapitalize="off" />
          </label>
        </>
      )}
      {mode === "json" && (
        <label>
          JSON from the server's instructions
          <textarea
            className="field mono"
            rows={6}
            value={json}
            onChange={(e) => setJson(e.target.value)}
            placeholder={'{\n  "mcpServers": {\n    "weather": { "command": "npx", "args": ["-y", "@example/weather-mcp"] }\n  }\n}'}
            spellCheck={false}
            autoCapitalize="off"
          />
        </label>
      )}
      <label>
        Where
        <Select label="Where it applies" value={scope} onChange={setScope} options={scopes} />
      </label>
      {!atHome && scope !== "user" && <p className="st-note">Only for {folderLabel(folder, "")}.{scope === "project" ? " Saved in its .mcp.json, which goes with the repo." : ""}</p>}
      {error && <p className="error small">{error}</p>}
      <div className="st-form-acts">
        <span className="st-note">Clod checks it connects once it's added.</span>
        <span className="ext-add-btns">
          <button type="button" className="btn sm muted" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn sm primary" disabled={busy} data-busy={busy || undefined}>
            Add server
          </button>
        </span>
      </div>
    </form>
  );
}
