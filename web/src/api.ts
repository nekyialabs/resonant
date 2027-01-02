import type {
  AvailablePlugin,
  ClaudeUpdateJob,
  ClientMessage,
  ClodSettings,
  DiagnosticsInfo,
  ExtensionsInfo,
  MachineInfo,
  ModelOption,
  ServerMessage,
  SessionSettings,
  SessionSummary,
  SkillState,
  SlashCommandInfo,
  TerminalInfo,
  TerminalState,
  VersionInfo,
  VoiceServerInfo,
  SpeakingInfo,
  CloudVoiceInfo,
} from "../../server/protocol";
export type { TerminalInfo, TerminalState } from "../../server/protocol";
export type { AvailablePlugin, DiagnosticsInfo, ElicitationAsk, ExtensionsInfo, McpServerInfo, PluginInfo, SkillInfo, SkillState } from "../../server/protocol";
export type { AgentFacts, AgentTask, AgentTypeInfo } from "../../server/protocol";
export type { Backdrop, BackdropStrength } from "../../server/protocol";
export type { Attachment, ContextInfo, MessageReactions, PermissionMode, PermissionRequest, QueuedMessage, ReplyTo } from "../../server/protocol";
import type { AgentFacts, AgentTypeInfo, ContextInfo, MessageReactions, UsualInfo } from "../../server/protocol";
import { requestError } from "./httpError";
export { isUnreachable } from "./httpError";

export type { ClodSettings, ClaudeUpdateJob, ClientMessage, CloudVoiceInfo, MachineInfo, ServerMessage, SessionSummary, SpeakingInfo, VersionInfo, VoiceServerInfo };

/** What Settings › Hearing › Cloud can change. key: a new OpenRouter key, or "" to forget it. */
export type CloudVoicePatch = {
  key?: string;
  apiOnly?: boolean;
  words?: { on?: boolean; model?: string };
  listening?: { on?: boolean; model?: string; maxSeconds?: number };
  songs?: { on?: boolean; model?: string };
  speaking?: { model?: string; voice?: string };
  hereToo?: boolean;
  capUsd?: number | null;
};

/** This machine. Other machines are reached through it, under /api/m/<id>/. */
export const LOCAL = "local";

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw requestError(res.status, body);
  return body as T;
}

const post = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

/** Where one machine's API is: "/api" here, "/api/m/<id>" for a paired machine. */
export const apiBase = (machine: string) => (machine === LOCAL ? "/api" : `/api/m/${encodeURIComponent(machine)}`);

// Session ids are unique across machines, so code that only has an id (the side panel's
// files and changes) can look up which machine to ask. SessionView notes it on open.
const sessionMachines = new Map<string, string>();
export const noteSessionMachine = (sessionId: string, machine: string) => void sessionMachines.set(sessionId, machine);
export const sessionApiBase = (sessionId: string) => apiBase(sessionMachines.get(sessionId) ?? LOCAL);
export const sessionMachine = (sessionId: string) => sessionMachines.get(sessionId) ?? LOCAL;

/** The calls that answer for one machine's sessions. */
export function apiFor(machine: string) {
  const base = apiBase(machine);
  return {
    info: () => fetch(`${base}/info`).then((r) => json<{ hostname: string; platform: string }>(r)),
    versions: () => fetch(`${base}/versions`).then((r) => json<VersionInfo>(r)),
    /** Settings › Diagnostics: versions, how Resonant last stopped, what runs, recent errors, the log. */
    diagnostics: () => fetch(`${base}/diagnostics`).then((r) => json<DiagnosticsInfo>(r)),
    /** Close one session's Claude Code from Diagnostics (it ends the turn). */
    stopSession: (sessionId: string) => fetch(`${base}/diagnostics/stop`, post({ sessionId })).then((r) => json<{ ok: true }>(r)),
    /** That machine's own Resonant settings (Settings › Defaults, Mods, General). */
    settings: () => fetch(`${base}/settings`).then((r) => json<ClodSettings>(r)),
    /** What a session on that machine starts with at the end of its system prompt (Settings › General). */
    /** The last HUD the agent read, or what one would say now (no `at`). */
    hud: () => fetch(`${base}/hud`).then((r) => json<{ text: string; at?: string }>(r)),
    agentOrientation: () => fetch(`${base}/agent-orientation`).then((r) => json<{ on: boolean; text: string }>(r)),
    /** Make one session a home session (Resonant shows it but never opens it), or let Resonant open it again. */
    setHomeSession: (sessionId: string, home: boolean) =>
      fetch(`${base}/settings/home-sessions/${encodeURIComponent(sessionId)}`, { ...post({ home }), method: "PUT" }).then((r) => json<ClodSettings>(r)),
    updateSettings: (patch: Partial<Omit<ClodSettings, "claudeDefaults" | "timeZone" | "pluginDirs">> | Record<string, unknown>) =>
      fetch(`${base}/settings`, { ...post(patch), method: "PATCH" }).then((r) => json<ClodSettings>(r)),
    /** builtin: a newer SDK installed beside Resonant (force: even if mod panes may break). repo: back to the repository's. */
    updateClaude: (target: "cli" | "builtin" | "repo", force = false) =>
      fetch(`${base}/versions/update`, post(force ? { target, force } : { target })).then((r) => json<{ job: ClaudeUpdateJob }>(r)),
    /** Settings › Hearing › Voice server: what's connected (check: ask it now). */
    voiceServer: (check = false) => fetch(`${base}/voice-server${check ? "?check=1" : ""}`).then((r) => json<VoiceServerInfo>(r)),
    connectVoiceServer: (link: string) => fetch(`${base}/voice-server/connect`, post({ link })).then((r) => json<VoiceServerInfo>(r)),
    setVoiceServerOn: (on: boolean) => fetch(`${base}/voice-server`, { ...post({ on }), method: "PATCH" }).then((r) => json<VoiceServerInfo>(r)),
    testVoiceServer: () => fetch(`${base}/voice-server/test`, post({})).then((r) => json<{ ok: boolean; message: string; ms?: number; info: VoiceServerInfo }>(r)),
    disconnectVoiceServer: () => fetch(`${base}/voice-server`, { method: "DELETE" }).then((r) => json<VoiceServerInfo>(r)),
    /** Settings › Hearing › Speaking: who speaks the agent's words (the ElevenLabs key never comes back). */
    speaking: () => fetch(`${base}/speaking`).then((r) => json<SpeakingInfo>(r)),
    setSpeaking: (patch: { choice?: SpeakingInfo["choice"]; elevenlabs?: { key?: string; voiceId?: string; model?: string } }) =>
      fetch(`${base}/speaking`, { ...post(patch), method: "PATCH" }).then((r) => json<SpeakingInfo>(r)),
    /** Settings › Hearing › Cloud: the OpenRouter key (never sent back) and which voice jobs go to the cloud. */
    cloudVoice: () => fetch(`${base}/cloud-voice`).then((r) => json<CloudVoiceInfo>(r)),
    setCloudVoice: (patch: CloudVoicePatch) => fetch(`${base}/cloud-voice`, { ...post(patch), method: "PATCH" }).then((r) => json<CloudVoiceInfo>(r)),
    testCloudVoice: () => fetch(`${base}/cloud-voice/test`, post({})).then((r) => json<{ ok: boolean; message: string; info: CloudVoiceInfo }>(r)),
    /** Settings › General › GIFs: the KLIPY key. This one does come back: the page searches with it (gifs.ts). */
    gifs: () => fetch(`${base}/gifs`).then((r) => json<{ key: string | null }>(r)),
    setGifKey: (key: string) => fetch(`${base}/gifs`, { ...post({ key }), method: "PUT" }).then((r) => json<{ key: string | null }>(r)),
    /** Settings › Hearing › Your usual: how the person's voice messages usually measure (numbers only). */
    usual: () => fetch(`${base}/usual`).then((r) => json<UsualInfo>(r)),
    setUsual: (on: boolean) => fetch(`${base}/usual`, { ...post({ on }), method: "PATCH" }).then((r) => json<UsualInfo>(r)),
    forgetUsual: () => fetch(`${base}/usual`, { method: "DELETE" }).then((r) => json<UsualInfo>(r)),
    /** Some words in the chosen voice, as audio. */
    speak: async (text: string) => {
      const r = await fetch(`${base}/speak`, post({ text }));
      if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { error?: string } | null)?.error || `HTTP ${r.status}`);
      return r.blob();
    },
    sessions: () => fetch(`${base}/sessions`).then((r) => json<{ sessions: SessionSummary[] }>(r)),
    setArchived: (id: string, archived: boolean) =>
      fetch(`${base}/sessions/${encodeURIComponent(id)}/archive`, post({ archived })).then((r) => json<{ ok: true }>(r)),
    usage: (id: string) => fetch(`${base}/sessions/${encodeURIComponent(id)}/usage`).then((r) => json<{ usage: SessionUsage }>(r)),
    usageOverview: (days: number) => fetch(`${base}/usage?days=${days}`).then((r) => json<UsageOverview>(r)),
    search: (q: string, limit = 20) =>
      fetch(`${base}/search?${new URLSearchParams({ q, limit: String(limit) })}`).then((r) => json<{ query: string; results: SearchResult[] }>(r)),
    /** Give a session its own title (what /rename does in the terminal). */
    rename: (id: string, title: string) =>
      fetch(`${base}/sessions/${encodeURIComponent(id)}/title`, post({ title })).then((r) => json<{ title: string }>(r)),
    setPinned: (id: string, pinned: boolean) =>
      fetch(`${base}/sessions/${encodeURIComponent(id)}/pin`, post({ pinned })).then((r) => json<{ ok: true }>(r)),
    /** A folder's subfolders and git branch; home when no path is given. */
    folder: (path?: string) => fetch(`${base}/folder${path ? `?${new URLSearchParams({ path })}` : ""}`).then((r) => json<FolderListing>(r)),
    /** Files and folders in a project matching q, for @ mentions. */
    folderFiles: (cwd: string, q: string, signal?: AbortSignal) =>
      fetch(`${base}/folder/files?${new URLSearchParams({ cwd, q })}`, { signal }).then((r) => json<{ files: { path: string; dir: boolean }[] }>(r)),
    /** The "/" commands a new session in that folder would have. */
    folderCommands: (cwd: string) =>
      fetch(`${base}/folder/commands?${new URLSearchParams({ cwd })}`).then((r) => json<{ commands: SlashCommandInfo[]; agents?: AgentTypeInfo[] }>(r)),
    /** Whether a new session there needs a yes first: the folder's own hooks or MCP servers, if nobody trusted it yet. */
    folderTrust: (cwd: string) =>
      fetch(`${base}/folder/trust?${new URLSearchParams({ cwd })}`).then((r) => json<{ trusted: boolean; found: string[] }>(r)),
    trustFolder: (cwd: string) => fetch(`${base}/folder/trust`, post({ cwd })).then((r) => json<{ ok: true }>(r)),
    /** The address of a folder's own icon (204 when it has none). */
    folderIconUrl: (cwd: string) => `${base}/folder/icon?${new URLSearchParams({ cwd })}`,
    /** The models that machine's Claude Code offers, and its default model and effort. */
    models: () => fetch(`${base}/models`).then((r) => json<{ models: ModelOption[]; defaults: SessionSettings }>(r)),
    /** Skills, MCP servers and plugins a new session in that folder would get (Settings). */
    extensions: (cwd?: string, fresh = false) =>
      fetch(`${base}/extensions?${new URLSearchParams({ ...(cwd ? { cwd } : {}), ...(fresh ? { fresh: "1" } : {}) })}`).then((r) => json<ExtensionsInfo>(r)),
    mcpAction: (body: { action: "add" | "remove" | "enable" | "disable" | "reconnect"; name: string; cwd?: string; scope?: string; config?: Record<string, unknown> }) =>
      fetch(`${base}/extensions/mcp`, post(body)).then((r) => json<{ ok: true; sessions?: string[] }>(r)),
    setSkill: (name: string, state: SkillState) => fetch(`${base}/extensions/skills`, post({ name, state })).then((r) => json<{ ok: true }>(r)),
    pluginAction: (body: { action: "install" | "uninstall" | "enable" | "disable" | "update"; id: string; scope?: string; accept?: string }) =>
      fetch(`${base}/extensions/plugins`, post(body)).then((r) => json<{ ok: boolean; message?: string; confirm?: { sha256: string; command: string } }>(r)),
    availablePlugins: (q: string, fresh = false) =>
      fetch(`${base}/extensions/plugins/available?${new URLSearchParams({ q, ...(fresh ? { fresh: "1" } : {}) })}`).then((r) =>
        json<{ plugins: AvailablePlugin[]; total: number; matches: number }>(r),
      ),
    marketplaceAction: (body: { action: "add" | "remove" | "update" | "update-all"; source?: string; name?: string }) =>
      fetch(`${base}/extensions/marketplaces`, post(body)).then((r) => json<{ ok: true }>(r)),
    /** Reload plugins, skills and MCP config in every session open on that machine. */
    reloadOpen: () => fetch(`${base}/extensions/reload`, post({})).then((r) => json<{ done: number; later: number; failed: number }>(r)),
    /** Every reaction in a session, by message uuid. */
    reactions: (id: string) =>
      fetch(`${base}/sessions/${encodeURIComponent(id)}/reactions`).then((r) => json<{ reactions: Record<string, MessageReactions> }>(r)),
    /** React to one of Claude's messages; on false takes it back. text: the message, for the note to Claude. */
    react: (id: string, uuid: string, emoji: string, on: boolean, text?: string) =>
      fetch(`${base}/sessions/${encodeURIComponent(id)}/reactions`, post({ uuid, emoji, on, text })).then((r) => json<{ reactions: MessageReactions }>(r)),
    /** How full the context window was after the session's last turn. */
    context: (id: string) => fetch(`${base}/sessions/${encodeURIComponent(id)}/context`).then((r) => json<{ context: ContextInfo | null }>(r)),
    /** Shells on that machine: whether they can open, and the session's open ones (or all). */
    terminals: (sessionId?: string) =>
      fetch(`${base}/terminals${sessionId ? `?session=${encodeURIComponent(sessionId)}` : ""}`).then((r) => json<TerminalState>(r)),
    openTerminal: (sessionId: string, size: { cols: number; rows: number }, cwd?: string | null) =>
      fetch(`${base}/terminals`, post({ sessionId, cwd, ...size })).then((r) => json<{ terminal: TerminalInfo }>(r)),
    closeTerminal: (id: string) => fetch(`${base}/terminals/${encodeURIComponent(id)}`, { method: "DELETE" }).then((r) => json<{ ok: boolean }>(r)),
    terminalSettings: (body: { enabled?: boolean; peers?: boolean; shell?: string | null }) =>
      fetch(`${base}/terminals/settings`, { ...post(body), method: "PATCH" }).then((r) => json<{ enabled: boolean; peers: boolean; shell: string | null }>(r)),
    /** The newest `limit` messages (the server's default, 300, when left out), or "all" of them (for an export). */
    history: (id: string, limit?: number | "all") =>
      fetch(`${base}/sessions/${encodeURIComponent(id)}/messages${limit === "all" ? "?all=1" : limit ? `?limit=${limit}` : ""}`).then((r) =>
        json<{ total: number; messages: HistoryMessage[]; subagents?: HistoryMessage[]; agents?: AgentFacts[]; info: { cwd?: string } | null }>(r),
      ),
    /** One subagent's steps so far (from its own file) and what the transcript knows about it. */
    agentSteps: (id: string, toolUseId: string) =>
      fetch(`${base}/sessions/${encodeURIComponent(id)}/agents/${encodeURIComponent(toolUseId)}`).then((r) =>
        json<{ facts: AgentFacts | null; messages: HistoryMessage[] }>(r),
      ),
  };
}
export type MachineApi = ReturnType<typeof apiFor>;

export const api = {
  ...apiFor(LOCAL),
  /** passkeys: this address has at least one, so the sign-in page offers the button. */
  me: () => fetch("/api/me").then((r) => json<{ authenticated: boolean; passkeys?: boolean }>(r)),
  login: (password: string) => fetch("/api/login", post({ password })).then((r) => json<{ ok: true }>(r)),
  logout: () => fetch("/api/logout", { method: "POST" }).then((r) => json<{ ok: true }>(r)),
  machines: () => fetch("/api/machines").then((r) => json<{ machines: MachineInfo[] }>(r)),
  addMachine: (link: string) => fetch("/api/machines", post({ link })).then((r) => json<{ machine: MachineInfo }>(r)),
  renameMachine: (id: string, name: string) =>
    fetch(`/api/machines/${encodeURIComponent(id)}`, { ...post({ name }), method: "PATCH" }).then((r) => json<{ ok: true }>(r)),
  removeMachine: (id: string) =>
    fetch(`/api/machines/${encodeURIComponent(id)}`, { method: "DELETE" }).then((r) => json<{ ok: true; revoked: boolean }>(r)),
  /** Other machines holding a key to this one. */
  peers: () => fetch("/api/peers").then((r) => json<{ peers: PeerInfo[] }>(r)),
  /** This machine's sign-in password. Only from a signed-in page, never through a paired machine. */
  changePassword: (current: string, next: string) => fetch("/api/settings/password", post({ current, next })).then((r) => json<{ ok: true }>(r)),
  revokePeer: (id: string) => fetch(`/api/peers/${encodeURIComponent(id)}`, { method: "DELETE" }).then((r) => json<{ ok: true }>(r)),
};

export interface FolderListing {
  path: string;
  parent: string | null;
  home: string;
  sep: string;
  dirs: string[];
  more: number;
  branch: string | null;
}

export interface PeerInfo {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
}

export interface UsageTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  /** What these tokens would cost on the API: an estimate, since a subscription bills differently. */
  costUsd: number;
  messages: number;
}
export interface SessionUsage extends UsageTotals {
  byModel: Record<string, UsageTotals>;
  unpricedModels: string[];
  subagents: UsageTotals | null;
  lastAt: number | null;
}
export interface UsageOverview {
  since: number;
  total: UsageTotals;
  /** Biggest cost first. */
  sessions: { sessionId: string; project: string; usage: UsageTotals }[];
}
export interface SearchResult {
  sessionId: string;
  project: string;
  cwd: string | null;
  lastModified: number;
  matchCount: number;
  /** snippet is plain text: render it as text, never as HTML. */
  hits: { uuid: string | null; role: "user" | "assistant"; timestamp: number | null; snippet: string }[];
}

export interface HistoryMessage {
  type: "user" | "assistant" | "system";
  uuid: string;
  message: unknown;
  parent_tool_use_id: string | null;
}

type Listener = (msg: ServerMessage) => void;

/** One WebSocket per machine, reconnecting with backoff. */
export class Socket {
  constructor(readonly machine: string = LOCAL) {}

  private ws: WebSocket | null = null;
  private listeners = new Set<Listener>();
  private retry = 0;
  private queue: ClientMessage[] = [];
  private stopped = false;
  connected = false;
  onConnectionChange: (connected: boolean) => void = () => {};
  private states = new Set<(connected: boolean) => void>();

  connect(): void {
    const query = this.machine === LOCAL ? "" : `?machine=${encodeURIComponent(this.machine)}`;
    const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws${query}`;
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.connected = true;
      this.onConnectionChange(true);
      for (const fn of this.states) fn(true);
      for (const msg of this.queue.splice(0)) ws.send(JSON.stringify(msg));
    };
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data) as ServerMessage;
      for (const listener of this.listeners) listener(msg);
    };
    ws.onclose = () => {
      this.connected = false;
      this.onConnectionChange(false);
      for (const fn of this.states) fn(false);
      if (this.stopped) return;
      const delay = Math.min(10_000, 500 * 2 ** this.retry++);
      setTimeout(() => this.connect(), delay);
    };
  }

  close(): void {
    this.stopped = true;
    this.ws?.close();
  }

  send(msg: ClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
    else this.queue.push(msg);
  }

  on(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Told each time the socket opens or drops (beside onConnectionChange, which machines.ts owns). */
  onState(fn: (connected: boolean) => void): () => void {
    this.states.add(fn);
    return () => this.states.delete(fn);
  }

  /** Bytes handed to the socket that haven't left this device yet (upload.ts). */
  get buffered(): number {
    return this.ws?.bufferedAmount ?? 0;
  }

  /** Send now if the socket is open; false (and nothing kept) if it isn't. For outbox.ts. */
  transmit(msg: ClientMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  /**
   * Drop a socket that looks open but doesn't answer (a phone back from sleep can hold one),
   * and connect again at once.
   */
  restart(): void {
    const old = this.ws;
    if (this.stopped || !old) return;
    // A dead connection can take minutes to say it closed: let go of it now instead.
    old.onopen = old.onmessage = old.onclose = null;
    try {
      old.close();
    } catch {
      // already gone
    }
    if (this.connected) {
      this.connected = false;
      this.onConnectionChange(false);
      for (const fn of this.states) fn(false);
    }
    this.retry = 0;
    this.connect();
  }
}

/** A terminal's screen: /ws/terminal on this machine, or piped through to a paired one. */
export function terminalSocketUrl(machine: string, id: string): string {
  const q = new URLSearchParams({ id });
  if (machine !== LOCAL) q.set("machine", machine);
  return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/terminal?${q}`;
}

/** A random UUID, also where crypto.randomUUID is missing (a page served over plain http). */
export function newId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
