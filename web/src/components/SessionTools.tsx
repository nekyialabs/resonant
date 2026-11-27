import { useState } from "react";
import { ExternalLink, Plug, Power, RefreshCw, RotateCw, Settings2 } from "lucide-react";
import type { ElicitationAsk, McpServerInfo } from "../api";
import type { ClientMessage } from "../../../server/protocol";
import { Select } from "./ui/Select";
import { useAgentName } from "../agent";

// The session's own MCP servers and tools: a section of the details card (reconnect a
// server, reload plugins and skills, restart Claude Code), a chip in the top bar when a
// server failed or wants a sign-in, and the card for an MCP server's question.

type Send = (msg: ClientMessage) => void;

const clodOwn = (s: McpServerInfo) => s.source === "sdk";
const problem = (s: McpServerInfo) => s.status === "failed" || s.status === "needs-auth";

export const mcpProblems = (list: McpServerInfo[]) => list.filter((s) => !clodOwn(s) && problem(s));

/** Rows for the details card. live: Claude Code runs this session here now. */
export function ToolsSection({ sessionId, servers, live, busy, send, onSettings }: { sessionId: string; servers: McpServerInfo[]; live: boolean; busy: boolean; send: Send; onSettings: () => void }) {
  const agent = useAgentName();
  const [working, setWorking] = useState("");
  const list = servers.filter((s) => !clodOwn(s));
  const connected = list.filter((s) => s.status === "connected").length;
  const tools = list.reduce((n, s) => n + s.tools.length, 0);
  const act = (key: string, msg: ClientMessage) => {
    setWorking(key);
    send(msg);
    window.setTimeout(() => setWorking((w) => (w === key ? "" : w)), 2500);
  };

  return (
    <>
      <hr />
      <div className="cap">
        <span>
          MCP servers · {live ? (list.length ? `${connected} of ${list.length} connected` : "none") : "start with the session"}
        </span>
        {live && tools > 0 && <span className="cap-end">{tools} tools</span>}
      </div>
      {live &&
        list.map((s) => {
          const name = s.plugin ? s.name.replace(/^plugin:[^:]+:/, "") : s.name;
          return (
            <div key={s.name} className="d-row static d-mcp" title={s.error ?? s.target}>
              <span className={`ext-dot ${tone(s)}`} aria-hidden="true" />
              <span className="d-main">
                {name}
                <span className="sr-only">: {label(s)}</span>
              </span>
              <span className={`end d-mcp-state ${tone(s)}`}>{s.status === "connected" ? `${s.tools.length} ${s.tools.length === 1 ? "tool" : "tools"}` : label(s)}</span>
              {s.status !== "disabled" && (
                <button
                  className="btn xs muted icon d-mcp-act"
                  aria-label={`Reconnect ${name}`}
                  title={`Reconnect ${name}`}
                  disabled={working === s.name}
                  data-busy={working === s.name || undefined}
                  onClick={() => act(s.name, { type: "mcp", sessionId, action: "reconnect", name: s.name })}
                >
                  <RefreshCw size={13} strokeWidth={1.75} aria-hidden="true" />
                </button>
              )}
              {s.status === "disabled" && (
                <button className="btn xs muted d-mcp-act" title={`Turn ${name} back on in this folder`} onClick={() => act(s.name, { type: "mcp", sessionId, action: "enable", name: s.name })}>
                  <Power size={13} strokeWidth={1.75} aria-hidden="true" />
                  Turn on
                </button>
              )}
            </div>
          );
        })}
      {live && (
        <>
          <button className="d-row" disabled={working === "reload"} onClick={() => act("reload", { type: "reload_tools", sessionId })} title="Read plugins, skills and MCP settings again, as /reload-plugins does">
            <RotateCw size={16} strokeWidth={1.75} aria-hidden="true" className={working === "reload" ? "spin" : undefined} />
            <span className="d-main">Reload plugins, skills and servers</span>
            {busy && <span className="end">after this turn</span>}
          </button>
          <button
            className="d-row"
            disabled={busy || working === "restart"}
            onClick={() => act("restart", { type: "restart", sessionId })}
            title={busy ? `${agent} is working: restart once the turn ends` : "Close Claude Code and start it again on this conversation"}
          >
            <Power size={16} strokeWidth={1.75} aria-hidden="true" />
            <span className="d-main">Restart Claude Code</span>
            <span className="end">{busy ? "when idle" : "keeps the chat"}</span>
          </button>
        </>
      )}
      <button className="d-row" onClick={onSettings}>
        <Settings2 size={16} strokeWidth={1.75} aria-hidden="true" />
        <span className="d-main">Manage servers and skills</span>
        <ExternalLink size={14} strokeWidth={1.75} aria-hidden="true" className="end-icon" />
      </button>
    </>
  );
}

function tone(s: McpServerInfo) {
  return s.status === "connected" ? "ok" : s.status === "failed" ? "bad" : s.status === "needs-auth" ? "warn" : s.status === "pending" ? "wait" : "off";
}

function label(s: McpServerInfo) {
  return s.status === "connected" ? "connected" : s.status === "failed" ? "failed" : s.status === "needs-auth" ? "needs sign-in" : s.status === "pending" ? "connecting" : "off";
}

/** The top bar's chip when a server failed or wants a sign-in. */
export function ToolsChip({ servers, onOpen }: { servers: McpServerInfo[]; onOpen: () => void }) {
  const bad = mcpProblems(servers);
  if (!bad.length) return null;
  const auth = bad.every((s) => s.status === "needs-auth");
  const failed = bad.every((s) => s.status === "failed");
  const one = bad[0].plugin ? bad[0].name.replace(/^plugin:[^:]+:/, "") : bad[0].name;
  const text = bad.length === 1 ? `${one} ${auth ? "needs sign-in" : "failed"}` : `${bad.length} servers ${auth ? "need sign-in" : failed ? "failed" : "need a look"}`;
  return (
    <button className={`btn xs muted tools-chip ${auth ? "warn" : "bad"}`} data-details-toggle onClick={onOpen} title="MCP servers in this session">
      <Plug size={13} strokeWidth={1.75} aria-hidden="true" />
      <span>{text}</span>
    </button>
  );
}

/** An MCP server's question: a page to open (usually a sign-in), or a short form. */
export function ElicitationCard({ ask, onAnswer }: { ask: ElicitationAsk; onAnswer: (action: "accept" | "decline" | "cancel", content?: Record<string, unknown>) => void }) {
  const fields = formFields(ask.schema);
  const [values, setValues] = useState<Record<string, unknown>>(() => Object.fromEntries(fields.map((f) => [f.key, f.initial])));
  const [opened, setOpened] = useState(false);
  const missing = fields.some((f) => f.required && (values[f.key] === "" || values[f.key] === undefined));

  return (
    <form
      className="banner approval-banner elicit"
      onSubmit={(e) => {
        e.preventDefault();
        if (ask.mode === "url") onAnswer("accept");
        else if (!missing) onAnswer("accept", values);
      }}
    >
      <span className="what">
        <Plug size={16} strokeWidth={1.75} aria-hidden="true" />
        <span>{ask.title || `${ask.server} asks`}</span>
      </span>
      <p className="elicit-msg">{ask.message}</p>
      {ask.mode === "url" && ask.url && (
        <a className="btn sm elicit-link" href={ask.url} target="_blank" rel="noreferrer noopener" onClick={() => setOpened(true)}>
          <ExternalLink size={14} strokeWidth={1.75} aria-hidden="true" />
          Open {hostOf(ask.url)}
        </a>
      )}
      {ask.mode === "form" && fields.length > 0 && (
        <div className="elicit-fields">
          {fields.map((f) => (
            <label key={f.key} className={f.kind === "boolean" ? "elicit-check" : undefined}>
              {f.kind === "boolean" ? (
                <>
                  <input type="checkbox" checked={Boolean(values[f.key])} onChange={(e) => setValues({ ...values, [f.key]: e.target.checked })} />
                  <span>{f.title}</span>
                </>
              ) : (
                <>
                  <span>
                    {f.title}
                    {f.required && <span aria-hidden="true"> *</span>}
                  </span>
                  {f.options ? (
                    <Select
                      label={f.title}
                      value={String(values[f.key] ?? "")}
                      onChange={(v) => setValues({ ...values, [f.key]: v })}
                      options={[...(f.required ? [] : [{ value: "", label: "None" }]), ...f.options]}
                    />
                  ) : (
                    <input
                      className="field"
                      type={f.kind === "number" ? "number" : f.format === "email" ? "email" : f.format === "uri" ? "url" : "text"}
                      required={f.required}
                      value={String(values[f.key] ?? "")}
                      onChange={(e) => setValues({ ...values, [f.key]: f.kind === "number" ? (e.target.value === "" ? "" : Number(e.target.value)) : e.target.value })}
                    />
                  )}
                  {f.description && <span className="st-note">{f.description}</span>}
                </>
              )}
            </label>
          ))}
        </div>
      )}
      <span className="acts">
        <button type="button" className="btn sm muted" onClick={() => onAnswer("cancel")}>
          Not now
        </button>
        <button type="button" className="btn sm danger" onClick={() => onAnswer("decline")}>
          Decline
        </button>
        <button type="submit" className="btn sm primary" disabled={ask.mode === "form" && missing}>
          {ask.mode === "url" ? (opened ? "I've finished" : "Done") : "Send"}
        </button>
      </span>
    </form>
  );
}

function hostOf(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return "the page";
  }
}

interface Field {
  key: string;
  title: string;
  description?: string;
  kind: "string" | "number" | "boolean";
  format?: string;
  required: boolean;
  options?: { value: string; label: string }[];
  initial: unknown;
}

/** MCP elicitation forms are flat: strings, numbers, booleans and enums only. */
function formFields(schema: Record<string, unknown> | undefined): Field[] {
  const props = (schema?.properties ?? {}) as Record<string, Record<string, unknown>>;
  const required = new Set(Array.isArray(schema?.required) ? (schema.required as string[]) : []);
  return Object.entries(props).map(([key, p]) => {
    const type = p.type === "number" || p.type === "integer" ? "number" : p.type === "boolean" ? "boolean" : "string";
    const en = Array.isArray(p.enum) ? (p.enum as unknown[]).map(String) : null;
    const names = Array.isArray(p.enumNames) ? (p.enumNames as unknown[]).map(String) : null;
    const oneOf = Array.isArray(p.oneOf) ? (p.oneOf as { const?: unknown; title?: unknown }[]) : null;
    const options = en ? en.map((v, i) => ({ value: v, label: names?.[i] ?? v })) : oneOf ? oneOf.map((o) => ({ value: String(o.const), label: String(o.title ?? o.const) })) : undefined;
    return {
      key,
      title: typeof p.title === "string" ? p.title : key,
      ...(typeof p.description === "string" ? { description: p.description } : {}),
      kind: type,
      ...(typeof p.format === "string" ? { format: p.format } : {}),
      required: required.has(key),
      ...(options ? { options } : {}),
      initial: p.default ?? (type === "boolean" ? false : options && required.has(key) ? options[0]?.value : ""),
    };
  });
}

