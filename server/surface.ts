// Mods: Resonant as a Claude Code display surface.
//
// This is the only file that speaks Claude Code's remote-surface protocol, which the Agent SDK
// carries but does not document (its schema is marked @internal and the calls go through the
// Query object's untyped request()). Checked against SDK 0.3.332 / Claude Code 2.1.332:
//
//   push     system/ui_panes       { panes: [{ id, title, plugin, rows?, placement?, close_on_escape? }],
//                                    shown_id, focus_requested_id, ... }
//   push     system/ui_placed      { rows: [{ plugin, id, request_id, after_uuid? }] }  (all of them, in order)
//   push     system/ui_invalidate  { event: "ui.render", instances?: [{ surface, component, instance_id }] }
//   request  ui_attach             { surface, client_id, viewport }      -> { surfaces }
//   request  ui_render             { surface, client_id, component, instance_id, props, viewport }
//                                                                         -> { tree, props, hooked, client_modules }
//            component "Pane" (instance: pane id), "AbovePrompt" (the band over the prompt),
//            "ToolUse" (instance: tool_use_id), "Placed" (instance: a placed row's request_id),
//            "Theme" (instance "theme": props.colors)
//   request  ui_press / ui_input / ui_select  { plugin, handle, key, ... } -> { handled }
//   request  ui_pane_show / ui_close          { id, client_id }
//   request  ui_pane_focus         { id | null, surface, client_id }     (keyboard in a pane, or back)
//   request  ui_client_module      { plugin }                            -> runtime + module files
//   request  ui_client_press       { plugin, component, instance_id, client, module, element, event }
//                                                                         -> { handled, reached }
//   request  ui_message / ui_client_fault     (same address)             -> { handled }
//
// Anything here may break with a Claude Code update. When it does, the session's mod drawings
// say they're unavailable and the rest of Resonant carries on.

import type { Query } from "@anthropic-ai/claude-agent-sdk";
import type { ClientAddress, ClientEvent, ClientModule, ModNode, ModPane, ModPanes, ModPlaced, ModSite, ModTheme, PaneAct } from "./protocol.js";

/** The richest element table; Resonant draws what it can and a quiet note for the rest. */
const SURFACE = "desktop";
/** One client per session, shared by every page watching it. */
const CLIENT_ID = "clod";
const TIMEOUT_MS = 10_000;
/** A drawing bigger than this is not sent to the page. */
const MAX_TREE_BYTES = 2_000_000;
const SITES = new Set<string>(["Pane", "AbovePrompt", "ToolUse", "Placed"]);

type RequestFn = (request: Record<string, unknown>) => Promise<unknown>;

export interface Drawing {
  tree: ModNode | null;
  /** False: no mod draws this kind of site. */
  hooked: boolean;
}

export class ModSurface {
  private panes: ModPane[] = [];
  private shownId: string | null = null;
  private focusId: string | null = null;
  private attached: Promise<void> | null = null;
  private unavailable: string | null;
  /** Rows mods placed in the conversation, as last pushed. */
  placed: ModPlaced[] = [];
  /** The theme a mod set, as last read. */
  theme: ModTheme | null = null;
  /** Kinds of site no mod draws, so nothing need be asked until something changes. */
  private unhooked = new Set<string>();
  /** The first ask of a kind of site, which later asks wait for. */
  private probing = new Map<string, Promise<unknown>>();
  /** Each plugin's surface-module hash, as the latest drawing announced it. */
  private moduleHashes = new Map<string, string>();
  private modules = new Map<string, ClientModule>();

  constructor(
    private readonly q: Query,
    private readonly enabled: boolean,
    private readonly onChange: (panes: ModPanes) => void,
    private readonly onTheme: (theme: ModTheme | null) => void = () => {},
    private readonly onPlaced: (rows: ModPlaced[]) => void = () => {},
  ) {
    this.unavailable = enabled ? null : "Mod panes are turned off on this server (RESONANT_MOD_PANES).";
  }

  get state(): ModPanes {
    return {
      panes: this.panes,
      shownId: this.shownId,
      focusId: this.focusId,
      unavailable: this.unavailable,
    };
  }

  /** Reads a ui_panes push. Returns false for any other message. */
  notePanes(message: unknown): boolean {
    const m = message as { type?: string; subtype?: string };
    if (m?.type !== "system" || m.subtype !== "ui_panes") return false;
    // Switched off: no tabs at all, rather than tabs that can't draw.
    if (!this.enabled) return true;
    const roster = readRoster(message);
    if (roster) {
      this.panes = roster.panes;
      this.shownId = roster.shownId;
      this.focusId = roster.focusId;
      this.onChange(this.state);
    }
    return true;
  }

  /** Reads a ui_placed push. Returns false for any other message. */
  notePlaced(message: unknown): boolean {
    const m = message as { type?: string; subtype?: string };
    if (m?.type !== "system" || m.subtype !== "ui_placed") return false;
    if (!this.enabled) return true;
    const rows = readPlaced(message);
    if (rows && JSON.stringify(rows) !== JSON.stringify(this.placed)) {
      this.placed = rows;
      this.onPlaced(rows);
    }
    return true;
  }

  /**
   * Reads a ui_invalidate push: what changed on this surface (undefined: anything may have),
   * or null for any other message. Refreshes the theme when it is among what changed.
   */
  noteRedraw(message: unknown): { component: string; instanceId: string }[] | undefined | null {
    if (!isRedraw(message)) return null;
    const changed = redrawInstances(message);
    // A mod may have started drawing somewhere it didn't before.
    this.unhooked.clear();
    if (this.enabled && (changed ? changed.some((c) => c.component === "Theme") : this.theme !== null)) void this.refreshTheme();
    return changed?.filter((c) => c.component !== "Theme");
  }

  /** The session started: read any theme a mod set before Resonant was listening. */
  noteStart(): void {
    if (this.enabled) void this.refreshTheme();
  }

  async refreshTheme(): Promise<void> {
    try {
      const res = (await this.ask("Theme", "theme", {}, 80, 30)) as {
        props?: { plugin?: unknown; colors?: unknown };
      } | null;
      const next = readTheme(res?.props);
      if (JSON.stringify(next) === JSON.stringify(this.theme)) return;
      this.theme = next;
      this.onTheme(next);
    } catch {
      // No theme then; the reason is already on the panes.
    }
  }

  /** A pane's drawing. */
  async render(paneId: string, columns: number, rows: number): Promise<ModNode | null> {
    return (await this.draw("Pane", paneId, {}, columns, rows)).tree;
  }

  /** Draws a pane, the band above the prompt, or a tool row. */
  async draw(component: ModSite, instanceId: string, props: Record<string, unknown>, columns: number, rows: number): Promise<Drawing> {
    if (!SITES.has(component)) throw new Error("Resonant doesn't draw that kind of site.");
    // While the first ask of a kind is out, the rest wait to hear whether any mod draws it.
    const first = this.probing.get(component);
    if (first) await first.catch(() => {});
    if (this.unhooked.has(component)) return { tree: null, hooked: false };
    const asking = this.ask(component, instanceId, props, columns, rows);
    if (!first && component !== "Pane") {
      this.probing.set(component, asking);
      void asking.finally(() => this.probing.delete(component)).catch(() => {});
    }
    const res = (await asking) as {
      tree?: unknown;
      hooked?: unknown;
      client_modules?: unknown;
    } | null;
    const hooked = res?.hooked !== false;
    if (!hooked && component !== "Pane") this.unhooked.add(component);
    if (res?.client_modules && typeof res.client_modules === "object") {
      for (const [plugin, hash] of Object.entries(res.client_modules as Record<string, unknown>)) {
        if (typeof hash === "string") this.moduleHashes.set(plugin, hash);
      }
    }
    const tree = (res?.tree ?? null) as ModNode | null;
    if (tree && JSON.stringify(tree).length > MAX_TREE_BYTES) throw new Error("This mod drew more than Resonant will show.");
    return { tree, hooked };
  }

  async act(a: PaneAct): Promise<boolean> {
    await this.attach();
    const base = {
      plugin: a.plugin,
      handle: a.handle,
      key: a.key || undefined,
      surface: SURFACE,
    };
    const req =
      a.act === "press"
        ? { subtype: "ui_press", ...base }
        : a.act === "input"
          ? { subtype: "ui_input", ...base, kind: a.kind, value: a.value }
          : { subtype: "ui_select", ...base, value: a.value };
    const res = (await this.call(req)) as { handled?: boolean } | null;
    return res?.handled !== false;
  }

  async show(paneId: string): Promise<void> {
    if (this.unavailable) return;
    await this.attach();
    await this.call({
      subtype: "ui_pane_show",
      id: paneId,
      surface: SURFACE,
      client_id: CLIENT_ID,
    });
  }

  /** The keyboard went into a pane, or back to the composer (null). */
  async focus(paneId: string | null): Promise<void> {
    if (this.unavailable) return;
    await this.attach();
    await this.call({
      subtype: "ui_pane_focus",
      id: paneId,
      surface: SURFACE,
      client_id: CLIENT_ID,
    });
  }

  async close(paneId: string): Promise<boolean> {
    await this.attach();
    const res = (await this.call({
      subtype: "ui_close",
      id: paneId,
      client_id: CLIENT_ID,
    })) as { closed?: boolean } | null;
    return res?.closed !== false;
  }

  /** A plugin's Client widget code: kept while its hash is the one drawings announce. */
  async clientModule(plugin: string): Promise<ClientModule> {
    const kept = this.modules.get(plugin);
    if (kept && kept.hash === this.moduleHashes.get(plugin)) return kept;
    await this.attach();
    const mod = readClientModule(await this.call({ subtype: "ui_client_module", plugin }));
    if (!mod) throw new Error(`${plugin}'s widget code came in a shape Resonant doesn't know.`);
    this.modules.set(plugin, mod);
    return mod;
  }

  /** A press inside a Client widget: runs the mods' hooks and says what reached the widget's own handler. */
  async clientPress(address: ClientAddress, element: string, event: ClientEvent): Promise<Record<string, unknown> | null> {
    await this.attach();
    const res = (await this.call({
      subtype: "ui_client_press",
      ...address,
      element,
      event,
    })) as { handled?: boolean; reached?: unknown } | null;
    return res?.handled !== false && res?.reached && typeof res.reached === "object" ? (res.reached as Record<string, unknown>) : null;
  }

  async clientPost(address: ClientAddress, data: unknown): Promise<void> {
    await this.attach();
    await this.call({
      subtype: "ui_message",
      ...address,
      surface: SURFACE,
      client_id: CLIENT_ID,
      data,
    });
  }

  async clientFault(address: ClientAddress, phase: "load" | "render" | "run", reason: string): Promise<void> {
    await this.attach();
    await this.call({
      subtype: "ui_client_fault",
      ...address,
      phase,
      reason: reason.replace(/[\x00-\x1f\u2028\u2029]/g, " ").slice(0, 200),
    });
  }

  private async ask(component: string, instanceId: string, props: Record<string, unknown>, columns: number, rows: number): Promise<unknown> {
    await this.attach();
    const viewport = {
      columns: clampInt(columns, 10, 400),
      rows: clampInt(rows, 4, 400),
    };
    return this.call({
      subtype: "ui_render",
      surface: SURFACE,
      client_id: CLIENT_ID,
      component,
      instance_id: instanceId,
      props,
      viewport,
    });
  }

  /**
   * Joins the session's surfaces the first time something is drawn. isFullscreen in the
   * viewport makes Resonant a surface that places panes (true: it docks them beside the conversation): without it, panes a mod opens while Resonant
   * is attached wait unplaced and never reach the roster. draws: Theme, so $.theme.set reaches
   * Resonant (a first attach otherwise draws none).
   */
  private attach(): Promise<void> {
    if (this.unavailable) return Promise.reject(new Error(this.unavailable));
    this.attached ??= this.call({
      subtype: "ui_attach",
      surface: SURFACE,
      client_id: CLIENT_ID,
      viewport: { columns: 60, rows: 40, isFullscreen: true },
      draws: ["Theme"],
    })
      .then((res) => {
        // Sites no loaded mod draws, which need not be asked until something changes.
        const unhooked = (res as { unhooked?: unknown } | null)?.unhooked;
        if (Array.isArray(unhooked)) for (const c of unhooked) if (typeof c === "string" && c !== "Pane") this.unhooked.add(c);
      })
      .catch((err: unknown) => {
        this.disable(`Claude Code didn't accept Resonant as a display surface: ${message(err)}`);
        throw err;
      });
    return this.attached;
  }

  private disable(reason: string): void {
    if (this.unavailable) return;
    this.unavailable = reason;
    console.error(`[mod panes] ${reason}`);
    this.onChange(this.state);
  }

  private async call(request: Record<string, unknown>): Promise<unknown> {
    const fn = (this.q as unknown as { request?: unknown }).request;
    if (typeof fn !== "function") {
      this.disable("This Claude Code version doesn't offer the surface protocol Resonant uses for mod panes.");
      throw new Error(this.unavailable!);
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      const res = await Promise.race([
        (fn as RequestFn).call(this.q, request),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`Claude Code didn't answer ${String(request.subtype)} in time`)), TIMEOUT_MS);
        }),
      ]);
      // The SDK answers with the control_response envelope; the payload is its `response`.
      const env = res as {
        subtype?: string;
        response?: unknown;
        error?: unknown;
      } | null;
      if (env?.subtype === "error") throw new Error(String(env.error ?? "Claude Code refused the request"));
      return env && typeof env === "object" && "response" in env ? env.response : res;
    } finally {
      clearTimeout(timer);
    }
  }
}

/** A ui_panes push or answer, checked field by field. */
export function readRoster(message: unknown): { panes: ModPane[]; shownId: string | null; focusId: string | null } | null {
  const m = message as {
    panes?: unknown;
    shown_id?: unknown;
    focus_requested_id?: unknown;
  };
  if (!m || !Array.isArray(m.panes)) return null;
  const panes: ModPane[] = [];
  for (const p of m.panes as {
    id?: unknown;
    title?: unknown;
    plugin?: unknown;
    rows?: unknown;
    placement?: unknown;
    close_on_escape?: unknown;
  }[]) {
    if (typeof p?.id !== "string" || !p.id) continue;
    const pane: ModPane = {
      id: p.id.slice(0, 256),
      title: typeof p.title === "string" && p.title.trim() ? p.title.slice(0, 120) : p.id.slice(0, 120),
      plugin: typeof p.plugin === "string" ? p.plugin.slice(0, 120) : "",
    };
    if (typeof p.rows === "number" && Number.isInteger(p.rows) && p.rows > 0) pane.rows = Math.min(p.rows, 40);
    if (p.placement === "widget") pane.widget = true;
    if (p.close_on_escape === true) pane.closeOnEscape = true;
    panes.push(pane);
  }
  const known = (v: unknown) => (typeof v === "string" && panes.some((p) => p.id === v) ? v : null);
  return {
    panes,
    shownId: known(m.shown_id),
    focusId: known(m.focus_requested_id),
  };
}

/** A ui_placed push's rows, checked field by field. */
export function readPlaced(message: unknown): ModPlaced[] | null {
  const list = (message as { rows?: unknown })?.rows;
  if (!Array.isArray(list)) return null;
  const rows: ModPlaced[] = [];
  for (const r of list.slice(0, 500) as { plugin?: unknown; id?: unknown; request_id?: unknown; after_uuid?: unknown }[]) {
    if (typeof r?.plugin !== "string" || typeof r.id !== "string" || typeof r.request_id !== "string" || !r.request_id) continue;
    rows.push({
      plugin: r.plugin.slice(0, 120),
      id: r.id.slice(0, 256),
      requestId: r.request_id.slice(0, 256),
      afterUuid: typeof r.after_uuid === "string" && r.after_uuid ? r.after_uuid.slice(0, 64) : null,
    });
  }
  return rows;
}

/** Checks a pane_act from a page before it reaches Claude Code. */
export function readAct(msg: Record<string, unknown>): PaneAct {
  const plugin = msg.plugin;
  const handle = msg.handle;
  if (typeof plugin !== "string" || !plugin || plugin.length > 512) throw new Error("Bad pane action");
  if (typeof handle !== "number" || !Number.isInteger(handle)) throw new Error("Bad pane action");
  const key = typeof msg.key === "string" && msg.key.length <= 10_000 ? msg.key : undefined;
  const value = typeof msg.value === "string" ? msg.value.slice(0, 100_000) : "";
  switch (msg.act) {
    case "press":
      return { act: "press", plugin, handle, key };
    case "input":
      return {
        act: "input",
        plugin,
        handle,
        key,
        kind: msg.kind === "change" ? "change" : "submit",
        value,
      };
    case "select":
      return { act: "select", plugin, handle, key, value };
    default:
      throw new Error("Bad pane action");
  }
}

/** Checks a Client widget's address from a page. */
export function readAddress(v: unknown): ClientAddress {
  const a = v as Record<string, unknown>;
  const field = (k: string) => {
    const s = a?.[k];
    if (typeof s !== "string" || !s || s.length > 512) throw new Error("Bad widget address");
    return s;
  };
  return {
    plugin: field("plugin"),
    component: field("component"),
    instance_id: field("instance_id"),
    client: field("client"),
    module: field("module"),
  };
}

/** Checks what a page says happened inside a Client widget. */
export function readClientEvent(v: unknown): ClientEvent {
  const e = v as { type?: unknown; kind?: unknown; value?: unknown };
  const value = typeof e?.value === "string" ? e.value.slice(0, 100_000) : "";
  if (e?.type === "press") return { type: "press" };
  if (e?.type === "input")
    return {
      type: "input",
      kind: e.kind === "change" ? "change" : "submit",
      value,
    };
  if (e?.type === "select") return { type: "select", value };
  throw new Error("Bad widget event");
}

export function isRedraw(message: unknown): boolean {
  const m = message as { type?: string; subtype?: string; event?: string };
  return m?.type === "system" && m.subtype === "ui_invalidate" && (m.event === undefined || m.event === "ui.render");
}

/** The sites on this surface a redraw names, or undefined when it names none. */
function redrawInstances(message: unknown): { component: string; instanceId: string }[] | undefined {
  const list = (message as { instances?: unknown }).instances;
  if (!Array.isArray(list)) return undefined;
  return list
    .filter((i): i is { surface?: unknown; component: string; instance_id: string } => typeof i?.component === "string" && typeof i?.instance_id === "string")
    .filter((i) => i.surface === undefined || i.surface === SURFACE)
    .map((i) => ({ component: i.component, instanceId: i.instance_id }));
}

const COLOR_KEY = /^[a-z][a-z0-9-]{0,40}$/;
const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** A Theme drawing's colours, kept to plain names and hex values. */
export function readTheme(props: unknown): ModTheme | null {
  const p = props as
    | {
        plugin?: unknown;
        colors?: {
          label?: unknown;
          inputs?: { light?: unknown; dark?: unknown };
        };
      }
    | undefined;
  const inputs = p?.colors?.inputs;
  if (!inputs || typeof inputs !== "object") return null;
  const mode = (v: unknown) => {
    const out: Record<string, string> = {};
    if (v && typeof v === "object") {
      for (const [k, c] of Object.entries(v as Record<string, unknown>)) {
        if (COLOR_KEY.test(k) && typeof c === "string" && HEX.test(c)) out[k] = c;
      }
    }
    return out;
  };
  const light = mode(inputs.light);
  const dark = mode(inputs.dark);
  if (!Object.keys(light).length && !Object.keys(dark).length) return null;
  return {
    plugin: typeof p?.plugin === "string" ? p.plugin.slice(0, 120) : "",
    label: typeof p?.colors?.label === "string" ? p.colors.label.slice(0, 120) : "Mod theme",
    light,
    dark,
  };
}

/** A ui_client_module answer, checked. */
export function readClientModule(v: unknown): ClientModule | null {
  const m = v as Partial<ClientModule> | null;
  if (!m || typeof m.plugin !== "string" || typeof m.hash !== "string" || typeof m.runtime !== "string") return null;
  if (!Array.isArray(m.modules) || !Array.isArray(m.files)) return null;
  const modules = m.modules.filter((x) => typeof x?.module === "string" && typeof x?.entry === "string" && typeof x?.component === "string");
  const files = m.files.filter((f) => typeof f?.key === "string" && typeof f?.source === "string");
  const limits: Record<string, number> = {};
  for (const [k, n] of Object.entries(m.limits ?? {})) if (typeof n === "number") limits[k] = n;
  return {
    plugin: m.plugin,
    hash: m.hash,
    runtime: m.runtime,
    modules,
    files,
    limits,
  };
}

function clampInt(n: unknown, lo: number, hi: number): number {
  const v = Math.round(Number(n));
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
