import type { McpServerStatus } from "@anthropic-ai/claude-agent-sdk";
import type { McpServerInfo, McpState } from "./protocol.js";

// Claude Code's MCP server status, shaped for the page. The config can hold secrets (env
// values, headers), so only the command line or URL goes out, never those.

const STATES: McpState[] = ["connected", "failed", "needs-auth", "pending", "disabled"];

export function toMcpInfo(s: McpServerStatus): McpServerInfo {
  const cfg = (s.config ?? {}) as { type?: string; command?: string; args?: unknown; url?: string };
  const source = s.source ?? s.scope ?? "other";
  const type = cfg.type ?? (cfg.command ? "stdio" : cfg.url ? "http" : source === "sdk" ? "sdk" : "other");
  const transport: McpServerInfo["transport"] =
    type === "stdio" || type === "http" || type === "sse" || type === "ws" || type === "sdk"
      ? type
      : type === "claudeai-proxy" || source === "claudeai"
        ? "claudeai"
        : "other";
  const args = Array.isArray(cfg.args) ? cfg.args.filter((a): a is string => typeof a === "string") : [];
  const target = transport === "stdio" ? [cfg.command ?? "", ...args].map(quote).join(" ").trim() : (cfg.url ?? "");
  const info: McpServerInfo = {
    name: s.name,
    status: STATES.includes(s.status) ? s.status : "failed",
    source,
    transport,
    target: redactUrl(target),
    tools: (s.tools ?? []).map((t) => ({
      name: t.name,
      ...(t.description ? { description: t.description.slice(0, 400) } : {}),
      ...(t.annotations?.readOnly ? { readOnly: true } : {}),
      ...(t.annotations?.destructive ? { destructive: true } : {}),
    })),
  };
  if (s.error) info.error = s.error.slice(0, 600);
  if (s.serverInfo?.version) info.version = s.serverInfo.version;
  // Plugin servers are named plugin:<plugin>:<server>.
  const m = /^plugin:([^:]+):/.exec(s.name);
  if (m) info.plugin = m[1];
  return info;
}

function quote(a: string): string {
  return /[\s"]/.test(a) ? JSON.stringify(a) : a;
}

/** Keys in a URL's query can be secrets (?api_key=...): keep the names, hide the values. */
function redactUrl(target: string): string {
  if (!/^[a-z]+:\/\//i.test(target)) return target;
  try {
    const u = new URL(target);
    if (u.username || u.password) {
      u.username = "";
      u.password = "";
    }
    for (const k of [...u.searchParams.keys()]) u.searchParams.set(k, "…");
    return u.toString().replace(/%E2%80%A6/g, "…");
  } catch {
    return target;
  }
}

export const sameMcp = (a: McpServerInfo[], b: McpServerInfo[]) =>
  a.length === b.length && a.every((x, i) => x.name === b[i].name && x.status === b[i].status && x.tools.length === b[i].tools.length && x.error === b[i].error);
