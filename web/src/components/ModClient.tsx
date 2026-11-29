import { useEffect, useMemo, useRef, useState } from "react";
import type { ServerMessage } from "../api";
import type { ClientAddress, ClientEvent, ClientModule, ModElement, ModNode, PaneAct } from "../../../server/protocol";
import { ModTree } from "./ModPane";
import { useCellSize, useModSites, type ModSiteRef } from "./modSites";

// Client widgets: a mod's own code that draws on the surface itself (a clock that ticks, a
// board that answers keys) without a round trip to Claude Code for every frame. Claude Code
// serves the code (its surface runtime plus the mod's modules, compiled) and the widget runs
// here in a sandboxed frame: scripts but no same-origin access, so it can't reach Resonant's page,
// cookies or server. All that crosses is plain data: the frame sends the tree it drew as JSON,
// Resonant draws that tree with its own elements, and presses go back through Claude Code (so other
// mods' hooks see them) before the frame runs the widget's handler.

let nextRef = 1;

export function ModClient({ node, site }: { node: ModElement; site: ModSiteRef }) {
  const ctx = useModSites();
  const p = (node.props ?? {}) as {
    key?: string;
    module?: string;
    props?: unknown;
  };
  const plugin = node.client?.plugin ?? "";
  const address = useMemo<ClientAddress>(
    () => ({
      plugin,
      component: site.component,
      instance_id: site.instanceId,
      client: String(p.key),
      module: String(p.module),
    }),
    [plugin, site.component, site.instanceId, p.key, p.module],
  );
  const [mod, setMod] = useState<ClientModule | null>(null);
  const [tree, setTree] = useState<ModNode | null>(null);
  const [fault, setFault] = useState("");
  const frame = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const size = useCellSize(box, 20);
  const propsJson = JSON.stringify(p.props ?? {});

  // The widget's code, from Claude Code by way of the server.
  useEffect(() => {
    if (!ctx) return;
    const off = ctx.socket.on((msg: ServerMessage) => {
      if (msg.type !== "client_module" || msg.sessionId !== ctx.sessionId || msg.plugin !== plugin) return;
      if (msg.module) setMod(msg.module);
      else setFault(msg.error ?? "Its code couldn't be loaded.");
    });
    ctx.socket.send({
      type: "client_module",
      sessionId: ctx.sessionId,
      plugin,
    });
    return off;
  }, [ctx?.socket, ctx?.sessionId, plugin]);

  const entry = mod?.modules.find((m) => m.module === address.module);
  // The frame is built once per code version; props and size reach it as messages.
  const srcDoc = useMemo(
    () => (mod && entry ? frameDocument(mod, entry.entry, entry.component, JSON.parse(propsJson), size?.columns ?? 60, size?.rows ?? 20) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mod?.hash, entry?.entry, entry?.component],
  );

  // What the frame says: a new drawing, a post for the mod, or a failure.
  useEffect(() => {
    if (!ctx) return;
    const onMessage = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const d = e.data as {
        type?: string;
        text?: unknown;
        phase?: unknown;
        reason?: unknown;
      };
      if (d?.type === "tree" && typeof d.text === "string" && d.text.length < 2_000_000) {
        try {
          setTree(JSON.parse(d.text) as ModNode);
          setFault("");
        } catch {
          // a drawing that isn't JSON is dropped
        }
      } else if (d?.type === "post" && typeof d.text === "string" && d.text.length <= 100_000) {
        try {
          ctx.socket.send({
            type: "client_post",
            sessionId: ctx.sessionId,
            address,
            data: JSON.parse(d.text),
          });
        } catch {
          // not plain data
        }
      } else if (d?.type === "fault") {
        const phase = d.phase === "load" || d.phase === "render" ? d.phase : "run";
        const reason = String(d.reason ?? "").slice(0, 200);
        setFault(reason || "It stopped without saying why.");
        ctx.socket.send({
          type: "client_fault",
          sessionId: ctx.sessionId,
          address,
          phase,
          reason,
        });
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [ctx, address]);

  // New props or a new size: tell the running widget.
  const post = (msg: unknown) => frame.current?.contentWindow?.postMessage(msg, "*");
  useEffect(() => post({ type: "props", props: JSON.parse(propsJson) }), [propsJson]);
  useEffect(() => {
    if (size) post({ type: "resize", columns: size.columns, rows: size.rows });
  }, [size?.columns, size?.rows]);

  // A press in the widget's drawing: through Claude Code's hooks first, then the widget's handler.
  const act = (a: PaneAct) => {
    if (!ctx || typeof a.key !== "string") return;
    const event: ClientEvent =
      a.act === "press" ? { type: "press" } : a.act === "input" ? { type: "input", kind: a.kind, value: a.value } : { type: "select", value: a.value };
    const ref = nextRef++;
    const off = ctx.socket.on((msg: ServerMessage) => {
      if (msg.type !== "client_reached" || msg.ref !== ref) return;
      off();
      if (msg.reached) post({ type: "held", handle: a.handle, event: msg.reached });
    });
    setTimeout(off, 15_000);
    ctx.socket.send({
      type: "client_press",
      sessionId: ctx.sessionId,
      address,
      element: a.key,
      event,
      ref,
    });
  };

  // The widget's own Buttons, Inputs and Selects carry a handle in the frame, not a mod's press.
  const drawn = useMemo(() => (tree ? withPresses(tree, plugin) : null), [tree, plugin]);

  return (
    <div ref={box} className="mt-client" data-widget={`${plugin}:${address.module}`}>
      {srcDoc && (
        <iframe ref={frame} className="mt-client-frame" title={`${plugin} widget`} sandbox="allow-scripts" srcDoc={srcDoc} aria-hidden="true" tabIndex={-1} />
      )}
      {fault ? (
        <p className="mt-text dim">
          This widget from {plugin} stopped: {fault}
        </p>
      ) : drawn ? (
        <ModTree node={drawn} act={act} />
      ) : mod && !entry ? (
        <p className="mt-text dim">
          {plugin} has no widget called {address.module}.
        </p>
      ) : null}
    </div>
  );
}

/** Gives each element with a handler in the frame the press shape Resonant's elements send. */
function withPresses(node: ModNode, plugin: string): ModNode {
  if (!node || typeof node !== "object") return node;
  const out: ModElement = { ...node };
  if (typeof node.held === "number") out.press = { plugin, handle: node.held };
  if (Array.isArray(node.children)) out.children = node.children.map((c) => withPresses(c, plugin));
  return out;
}

/**
 * The frame: an import map of the runtime and the mod's modules (each a data: URL), and a
 * bootstrap that mounts the widget, redraws it when it asks, runs its timers, and talks to Resonant
 * only by postMessage.
 */
export function frameDocument(mod: ClientModule, entry: string, component: string, props: unknown, columns: number, rows: number): string {
  const imports: Record<string, string> = {};
  for (const f of mod.files) imports[f.key] = `data:text/javascript;base64,${base64(f.source)}`;
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c");
  const boot = `
import { h, Fragment, install } from ${json(mod.runtime)};
globalThis.h = h; globalThis.Fragment = Fragment;
const ID = "w";
const send = (m) => parent.postMessage(m, "*");
const reason = (e) => String((e && e.message) || e || "").slice(0, 200);
const timers = new Map();
let nextTimer = 1, queued = false, handles = [], older = [];
const host = {
  schedule() { if (!queued) { queued = true; setTimeout(draw, 0); } },
  startTimer(id, ms) { const t = nextTimer++; timers.set(t, setInterval(() => run("tick", t), Math.max(50, ms || 16))); return t; },
  stopTimer(id, t) { clearInterval(timers.get(t)); timers.delete(t); },
  post(id, text) { send({ type: "post", text }); },
  fault(id, why) { send({ type: "fault", phase: "run", reason: reason(why) }); },
};
const rt = install(host, ${json(mod.limits)});
function run(kind, payload) {
  try { rt.stage(ID, kind, payload); return globalThis.__surface__.run(); }
  catch (e) { send({ type: "fault", phase: kind === "render" ? "render" : "run", reason: reason(e) }); stop(); }
}
function collect(node, into) {
  if (!node || typeof node !== "object") return;
  if (typeof node.held === "number") into.push(node.held);
  if (Array.isArray(node.children)) for (const c of node.children) collect(c, into);
}
function draw() {
  queued = false;
  const text = run("render");
  if (typeof text !== "string") return;
  // Handlers of drawings two back are let go; one back may still be pressed.
  if (older.length) rt.dropHeld(ID, older);
  older = handles; handles = [];
  try { collect(JSON.parse(text), handles); } catch {}
  send({ type: "tree", text });
}
function stop() { for (const t of timers.values()) clearInterval(t); timers.clear(); }
addEventListener("message", (e) => {
  if (e.source !== parent) return;
  const d = e.data || {};
  try {
    if (d.type === "held") run("held", { handle: d.handle, event: d.event });
    else if (d.type === "props") { rt.setProps(ID, d.props); host.schedule(); }
    else if (d.type === "resize") { rt.resize(ID, d.columns, d.rows); host.schedule(); }
  } catch (err) { send({ type: "fault", phase: "run", reason: reason(err) }); }
});
try {
  const mod = await import(${json(entry)});
  rt.mount(ID, mod[${json(component)}], ${json(props)});
  rt.resize(ID, ${json(columns)}, ${json(rows)});
  if (rt.setMotionReduced) rt.setMotionReduced(ID, matchMedia("(prefers-reduced-motion: reduce)").matches);
  draw();
} catch (e) { send({ type: "fault", phase: "load", reason: reason(e) }); }
`;
  return `<!doctype html><html><head><meta charset="utf-8"><script type="importmap">${json({ imports })}</script><script type="module">${boot.replace(/<\/script/gi, "<\\/script")}</script></head><body></body></html>`;
}

function base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
