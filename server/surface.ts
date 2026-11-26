// Mod panes: Clod as a Claude Code display surface.
//
// This is the only file that speaks Claude Code's remote-surface protocol, which the Agent SDK
// carries but does not document (its schema is marked @internal and the calls go through the
// Query object's untyped request()). Checked against SDK 0.3.332 / Claude Code 2.1.332:
//
//   push     system/ui_panes       { panes: [{ id, title, plugin }], shown_id, ... }
//   push     system/ui_invalidate  { event: "ui.render" }: something drawn changed
//   request  ui_attach             { surface, client_id, viewport }      -> { surfaces }
//   request  ui_panes              { client_id }                         -> roster
//   request  ui_render             { surface, client_id, component: "Pane", instance_id, props, viewport }
//                                                                         -> { tree, hooked, drawn_by }
//   request  ui_press / ui_input / ui_select  { plugin, handle, key, ... } -> { handled }
//   request  ui_pane_show / ui_close          { id, client_id }
//
// Anything here may break with a Claude Code update. When it does, the session's panes say
// they're unavailable and the rest of Clod carries on.

import type { Query } from "@anthropic-ai/claude-agent-sdk";
import type { ModNode, ModPane, ModPanes, PaneAct } from "./protocol.js";

/** The richest element table; Clod draws what it can and a quiet note for the rest. */
const SURFACE = "desktop";
/** One client per session, shared by every page watching it. */
const CLIENT_ID = "clod";
const TIMEOUT_MS = 10_000;
/** A drawing bigger than this is not sent to the page. */
const MAX_TREE_BYTES = 2_000_000;

type RequestFn = (request: Record<string, unknown>) => Promise<unknown>;

export class ModSurface {
  private panes: ModPane[] = [];
  private shownId: string | null = null;
  private attached: Promise<void> | null = null;
  private unavailable: string | null;

  constructor(
    private readonly q: Query,
    private readonly enabled: boolean,
    private readonly onChange: (panes: ModPanes) => void,
  ) {
    this.unavailable = enabled ? null : "Mod panes are turned off on this server (CLOD_MOD_PANES).";
  }

  get state(): ModPanes {
    return { panes: this.panes, shownId: this.shownId, unavailable: this.unavailable };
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
      this.onChange(this.state);
    }
    return true;
  }

  async render(paneId: string, columns: number, rows: number): Promise<ModNode | null> {
    await this.attach();
    const viewport = { columns: clampInt(columns, 10, 400), rows: clampInt(rows, 4, 400) };
    const res = (await this.call({
      subtype: "ui_render",
      surface: SURFACE,
      client_id: CLIENT_ID,
      component: "Pane",
      instance_id: paneId,
      props: {},
      viewport,
    })) as { tree?: unknown } | null;
    const tree = (res?.tree ?? null) as ModNode | null;
    if (tree && JSON.stringify(tree).length > MAX_TREE_BYTES) throw new Error("This pane drew more than Clod will show.");
    return tree;
  }

  async act(a: PaneAct): Promise<boolean> {
    await this.attach();
    const base = { plugin: a.plugin, handle: a.handle, key: a.key || undefined, surface: SURFACE };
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
    await this.call({ subtype: "ui_pane_show", id: paneId, surface: SURFACE, client_id: CLIENT_ID });
  }

  async close(paneId: string): Promise<boolean> {
    await this.attach();
    const res = (await this.call({ subtype: "ui_close", id: paneId, client_id: CLIENT_ID })) as { closed?: boolean } | null;
    return res?.closed !== false;
  }

  /** Joins the session's surfaces the first time something is drawn. */
  private attach(): Promise<void> {
    if (this.unavailable) return Promise.reject(new Error(this.unavailable));
    this.attached ??= this.call({ subtype: "ui_attach", surface: SURFACE, client_id: CLIENT_ID, viewport: { columns: 60, rows: 40 } })
      .then(() => undefined)
      .catch((err: unknown) => {
        this.disable(`Claude Code didn't accept Clod as a display surface: ${message(err)}`);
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
      this.disable("This Claude Code version doesn't offer the surface protocol Clod uses for mod panes.");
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
      const env = res as { subtype?: string; response?: unknown; error?: unknown } | null;
      if (env?.subtype === "error") throw new Error(String(env.error ?? "Claude Code refused the request"));
      return env && typeof env === "object" && "response" in env ? env.response : res;
    } finally {
      clearTimeout(timer);
    }
  }
}

/** A ui_panes push or answer, checked field by field. */
export function readRoster(message: unknown): { panes: ModPane[]; shownId: string | null } | null {
  const m = message as { panes?: unknown; shown_id?: unknown };
  if (!m || !Array.isArray(m.panes)) return null;
  const panes: ModPane[] = [];
  for (const p of m.panes as { id?: unknown; title?: unknown; plugin?: unknown }[]) {
    if (typeof p?.id !== "string" || !p.id) continue;
    panes.push({
      id: p.id.slice(0, 256),
      title: typeof p.title === "string" && p.title.trim() ? p.title.slice(0, 120) : p.id.slice(0, 120),
      plugin: typeof p.plugin === "string" ? p.plugin.slice(0, 120) : "",
    });
  }
  const shownId = typeof m.shown_id === "string" && panes.some((p) => p.id === m.shown_id) ? m.shown_id : null;
  return { panes, shownId };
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
      return { act: "input", plugin, handle, key, kind: msg.kind === "change" ? "change" : "submit", value };
    case "select":
      return { act: "select", plugin, handle, key, value };
    default:
      throw new Error("Bad pane action");
  }
}

export function isRedraw(message: unknown): boolean {
  const m = message as { type?: string; subtype?: string; event?: string };
  return m?.type === "system" && m.subtype === "ui_invalidate" && (m.event === undefined || m.event === "ui.render");
}

function clampInt(n: unknown, lo: number, hi: number): number {
  const v = Math.round(Number(n));
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
