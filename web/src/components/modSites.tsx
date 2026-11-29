import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import type { Socket, ServerMessage } from "../api";
import type { ModNode, ModSite, PaneAct } from "../../../server/protocol";
import type { ToolItem } from "../transcript";
import { ModTree, holdsEngine, isEngineNode } from "./ModPane";

// Where mods draw in a session besides panes: the band above the composer and under tool rows.
// Every site asks the server the same way (mod_render, answered by mod_tree) and asks again when
// Claude Code says something it drew changed. A kind of site no mod draws answers hooked: false,
// and is not asked again until the next change.

export interface ModSiteRef {
  component: ModSite;
  instanceId: string;
}

interface Redraw {
  n: number;
  instances?: { component: string; instanceId: string }[];
}

interface ModCtx {
  socket: Socket;
  sessionId: string;
  live: boolean;
  redraw: Redraw;
  /** Kinds of site no mod draws, until the next redraw. */
  unhooked: Set<string>;
}

const Ctx = createContext<ModCtx | null>(null);
export const ModSites = Ctx.Provider;
export const useModSites = () => useContext(Ctx);

/** The value for <ModSites>: follows the session's "something drawn changed" pushes. */
export function useModSiteState(socket: Socket, sessionId: string, live: boolean): ModCtx {
  const [redraw, setRedraw] = useState<Redraw>({ n: 0 });
  const unhooked = useMemo(() => new Set<string>(), [sessionId]);
  useEffect(
    () =>
      socket.on((msg: ServerMessage) => {
        if (msg.type !== "mod_redraw" || msg.sessionId !== sessionId) return;
        unhooked.clear();
        setRedraw((r) => ({ n: r.n + 1, instances: msg.instances }));
      }),
    [socket, sessionId, unhooked],
  );
  return useMemo(() => ({ socket, sessionId, live, redraw, unhooked }), [socket, sessionId, live, redraw, unhooked]);
}

/** Whether a redraw names this site. A band is one per session, whatever the engine calls it. */
function names(r: Redraw, site: ModSiteRef): boolean {
  if (!r.instances) return true;
  return r.instances.some((i) => i.component === site.component && (i.instanceId === site.instanceId || site.component === "AbovePrompt"));
}

interface DrawingState {
  tree: ModNode | null;
  hooked: boolean;
  error: string;
  loaded: boolean;
}

/**
 * Asks for a site's drawing while enabled: when first sized, when resized, when its props
 * change, and when a redraw names it. A burst of changes settles into one ask.
 */
export function useModDrawing(site: ModSiteRef, props: Record<string, unknown>, size: { columns: number; rows: number } | null, enabled: boolean) {
  const ctx = useModSites();
  const [state, setState] = useState<DrawingState>({
    tree: null,
    hooked: true,
    error: "",
    loaded: false,
  });
  const [ask, setAsk] = useState(0);
  const seq = useRef(0);
  const { component, instanceId } = site;
  const propsKey = JSON.stringify(props);

  const redraw = ctx?.redraw;
  useEffect(() => {
    if (redraw && redraw.n > 0 && names(redraw, site)) setAsk((a) => a + 1);
    // site is compared by its fields
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [redraw, component, instanceId]);

  useEffect(() => {
    if (!ctx) return;
    return ctx.socket.on((msg: ServerMessage) => {
      if (msg.type !== "mod_tree" || msg.sessionId !== ctx.sessionId || msg.component !== component || msg.instanceId !== instanceId || msg.seq !== seq.current)
        return;
      if (!msg.hooked && component !== "Pane") ctx.unhooked.add(component);
      setState({
        tree: msg.error ? null : msg.tree,
        hooked: msg.hooked,
        error: msg.error ?? "",
        loaded: true,
      });
    });
  }, [ctx?.socket, ctx?.sessionId, ctx?.unhooked, component, instanceId]);

  const ready = Boolean(ctx && enabled && size);
  useEffect(() => {
    if (!ctx || !ready || !size) return;
    if (component !== "Pane" && ctx.unhooked.has(component)) {
      setState({ tree: null, hooked: false, error: "", loaded: true });
      return;
    }
    const id = setTimeout(() => {
      seq.current += 1;
      ctx.socket.send({
        type: "mod_render",
        sessionId: ctx.sessionId,
        component,
        instanceId,
        props: JSON.parse(propsKey),
        columns: size.columns,
        rows: size.rows,
        seq: seq.current,
      });
    }, 60);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, ctx?.socket, ctx?.sessionId, component, instanceId, propsKey, size?.columns, size?.rows, ask]);

  const act = useCallback(
    (a: PaneAct) => {
      if (ctx) ctx.socket.send({ type: "pane_act", sessionId: ctx.sessionId, ...a });
    },
    [ctx?.socket, ctx?.sessionId],
  );
  return { ...state, act };
}

/** A box's size in character cells, which is how mods size what they draw. */
export function useCellSize(ref: RefObject<HTMLElement | null>, fixedRows?: number) {
  const [size, setSize] = useState<{ columns: number; rows: number } | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      const columns = Math.max(10, Math.floor(r.width / 8));
      const rows = fixedRows ?? Math.max(4, Math.floor((window.innerHeight - r.top) / 20));
      setSize((s) => (s && s.columns === columns && s.rows === rows ? s : { columns, rows }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, fixedRows]);
  return size;
}

const BAND: ModSiteRef = {
  component: "AbovePrompt",
  instanceId: "above-prompt",
};
const NO_PROPS = {};

/** What mods draw just above the composer (an AbovePrompt hook). Takes no room when none do. */
export function ModBand() {
  const ctx = useModSites();
  const box = useRef<HTMLDivElement>(null);
  const size = useCellSize(box, 6);
  const { tree, error, act } = useModDrawing(BAND, NO_PROPS, size, Boolean(ctx?.live));
  const shown = !error && tree !== null && !isEngineNode(tree);
  return (
    <div ref={box} className={`mod-band ${shown ? "" : "empty"}`} role={shown ? "region" : undefined} aria-label={shown ? "From your mods" : undefined}>
      {shown && <ModTree node={tree} act={act} site={BAND} />}
    </div>
  );
}

/**
 * A tool row with whatever mods draw on it (a ToolUse hook): usually a line or a card under
 * the row. Resonant's own row always stays; a drawing that leaves the row out goes under it.
 */
export function ModToolSite({ tool, children }: { tool: ToolItem; children: ReactNode }) {
  const ctx = useModSites();
  const box = useRef<HTMLDivElement>(null);
  const seen = useSeen(box, Boolean(ctx?.live));
  const size = useCellSize(box, 12);
  const site = useMemo<ModSiteRef>(() => ({ component: "ToolUse", instanceId: tool.id }), [tool.id]);
  const props = useMemo(
    () => ({
      tool_use_id: tool.id,
      tool: tool.name,
      input: tool.input,
      isRunning: !tool.result,
      isErrored: Boolean(tool.result?.isError),
      isInterrupted: false,
      // The structured result isn't kept in the page; an error's text is what the model read.
      ...(tool.result?.isError ? { output: tool.result.text.slice(0, 20_000) } : {}),
    }),
    [tool.id, tool.name, tool.input, tool.result],
  );
  const { tree, error, act } = useModDrawing(site, props, size, Boolean(ctx?.live) && seen);
  const drawn = !error && tree !== null && !isEngineNode(tree);
  return (
    <div ref={box} className="mod-tool">
      {!drawn ? (
        children
      ) : holdsEngine(tree) ? (
        <ModTree node={tree} act={act} site={site} slot={children} />
      ) : (
        <>
          {children}
          <ModTree node={tree} act={act} site={site} />
        </>
      )}
    </div>
  );
}

/** True once the element has come near the screen; tool rows far up the scroll aren't asked. */
function useSeen(ref: RefObject<HTMLElement | null>, enabled: boolean): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled || seen) return;
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setSeen(true), { rootMargin: "400px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [ref, enabled, seen]);
  return seen;
}
