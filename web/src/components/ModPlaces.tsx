import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, LayoutPanelLeft, Maximize2, Minimize2, Puzzle, X } from "lucide-react";
import type { Socket, ServerMessage } from "../api";
import type { ModPane, ModPlaced } from "../../../server/protocol";
import { ModPaneView, ModTree, isEngineNode, useModPanes } from "./ModPane";
import { useCellSize, useModDrawing, useModSites, type ModSiteRef } from "./modSites";
import { expandedShape, shapeOf, type PaneShape } from "./modRoster";

// Where mod panes stand. A pane docks in the side panel's own Mods section (under the
// Workbench, with its own tabs), sits over the composer as a dialog when its open asked for a
// size (rows), or floats as a small widget card at the composer's top right when it asked to
// start small or the person shrank it. Rows a mod places in the conversation ($.ui.place) are
// drawn by its "Placed" hook where they were put.

export interface ModLayout {
  /** Panes that dock in the Mods section, and the one in front there. */
  docked: ModPane[];
  dockTab: string | null;
  inline: ModPane[];
  widgets: ModPane[];
  /** The pane whose keyboard request Resonant honoured, until it takes the keyboard. */
  wantFocus: string | null;
  loaded: boolean;
  unavailable: string | null;
  setDockTab: (id: string) => void;
  move: (pane: ModPane, shape: PaneShape) => void;
  close: (pane: ModPane) => void;
  tookFocus: () => void;
}

/**
 * The session's panes and where each stands. onDock hears of a docked pane a mod opened or
 * brought forward, so the Mods section can show it. idle: no turn running and nothing asked
 * of the person, which with an empty composer is when a mod's request for the keyboard is honoured.
 */
export function useModLayout(socket: Socket, sessionId: string, live: boolean, idle: boolean, onDock: (paneId: string) => void): ModLayout {
  const [chosen, setChosen] = useState<Record<string, PaneShape>>({});
  const [dockTab, setDockTab] = useState<string | null>(null);
  const [raised, setRaised] = useState<{ id: string; focus: boolean; n: number } | null>(null);
  const [wantFocus, setWantFocus] = useState<string | null>(null);
  const { state, loaded } = useModPanes(socket, sessionId, live, (id, focus) => setRaised((r) => ({ id, focus, n: (r?.n ?? 0) + 1 })));

  useEffect(() => {
    setChosen({});
    setDockTab(null);
    setRaised(null);
    setWantFocus(null);
  }, [sessionId]);

  const shaped = state.panes.map((pane) => ({ pane, shape: shapeOf(pane, chosen) }));
  const docked = shaped.filter((s) => s.shape === "dock").map((s) => s.pane);
  const inline = shaped.filter((s) => s.shape === "inline").map((s) => s.pane);
  const widgets = shaped.filter((s) => s.shape === "widget").map((s) => s.pane);
  const front = dockTab && docked.some((p) => p.id === dockTab) ? dockTab : (docked[docked.length - 1]?.id ?? null);

  const later = useRef({ onDock, idle, chosen });
  later.current = { onDock, idle, chosen };
  useEffect(() => {
    if (!raised) return;
    const pane = state.panes.find((p) => p.id === raised.id);
    if (!pane) return;
    if (shapeOf(pane, later.current.chosen) === "dock") {
      setDockTab(pane.id);
      later.current.onDock(pane.id);
    }
    if (!raised.focus) return;
    // A mod asking for the keyboard gets it only when it would interrupt nothing.
    if (later.current.idle && !composerText()) setWantFocus(pane.id);
    else socket.send({ type: "pane_focus", sessionId, paneId: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [raised]);

  const move = useCallback((pane: ModPane, shape: PaneShape) => {
    setChosen((c) => ({ ...c, [pane.id]: shape }));
    if (shape === "dock") {
      setDockTab(pane.id);
      later.current.onDock(pane.id);
    }
  }, []);
  const close = useCallback((pane: ModPane) => socket.send({ type: "pane_close", sessionId, paneId: pane.id }), [socket, sessionId]);
  const tookFocus = useCallback(() => setWantFocus(null), []);

  return { docked, dockTab: front, inline, widgets, wantFocus, loaded, unavailable: state.unavailable, setDockTab, move, close, tookFocus };
}

function composerInput(): HTMLTextAreaElement | null {
  return document.querySelector<HTMLTextAreaElement>(".composer-wrap textarea");
}
function composerText(): string {
  return composerInput()?.value.trim() ?? "";
}

/**
 * A pane's own box: tells Claude Code when the keyboard goes in and out, takes the keyboard
 * when Resonant honoured a mod's request for it, and closes on Escape when the mod asked for that
 * (otherwise Escape hands the keyboard back to the composer).
 */
function PaneBox({
  pane,
  layout,
  className,
  label,
  role,
  children,
}: {
  pane: ModPane;
  layout: ModLayout;
  className: string;
  label: string;
  role?: string;
  children: (focused: boolean) => ReactNode;
}) {
  const ctx = useModSites();
  const ref = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState(false);
  const tell = (paneId: string | null) => ctx && ctx.socket.send({ type: "pane_focus", sessionId: ctx.sessionId, paneId });
  const wanted = layout.wantFocus === pane.id;
  useEffect(() => {
    if (!wanted) return;
    ref.current?.focus({ preventScroll: true });
    layout.tookFocus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted]);
  return (
    <div
      ref={ref}
      className={className}
      role={role ?? "region"}
      aria-label={label}
      tabIndex={-1}
      onFocus={() => {
        if (focused) return;
        setFocused(true);
        tell(pane.id);
      }}
      onBlur={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setFocused(false);
        tell(null);
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented) return;
        e.preventDefault();
        if (pane.closeOnEscape) layout.close(pane);
        composerInput()?.focus();
      }}
    >
      {children(focused)}
    </div>
  );
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button className="md-x" aria-label={label} title={label} onClick={onClick}>
      {children}
    </button>
  );
}

const SPLIT_KEY = "clod.mods.split";
function readSplit(): number {
  try {
    const n = Number(localStorage.getItem(SPLIT_KEY));
    return n >= 0.2 && n <= 0.8 ? n : 0.42;
  } catch {
    return 0.42;
  }
}

/**
 * The side panel's Mods section: the docked panes as tabs of their own. Under the Workbench it
 * takes a share of the column the person drags; on its own it fills the column.
 */
export function ModDock({ layout, underWorkbench, onHide }: { layout: ModLayout; underWorkbench: boolean; onHide: () => void }) {
  const ctx = useModSites();
  const [split, setSplit] = useState(readSplit);
  const own = useRef<HTMLElement>(null);
  const drag = useRef(false);
  const pane = layout.docked.find((p) => p.id === layout.dockTab) ?? null;
  if (!ctx) return null;

  const resize = (clientY: number) => {
    const col = own.current?.parentElement?.getBoundingClientRect();
    if (!col || col.height <= 0) return;
    setSplit(Math.min(0.8, Math.max(0.2, (col.bottom - clientY) / col.height)));
  };
  const save = (n: number | null) => {
    try {
      if (n === null) localStorage.removeItem(SPLIT_KEY);
      else localStorage.setItem(SPLIT_KEY, n.toFixed(3));
    } catch {
      // private window: the split lasts until the page closes
    }
  };

  return (
    <section
      ref={own}
      className={`mod-dock ${underWorkbench ? "split" : "alone"}`}
      style={underWorkbench ? { flexBasis: `${split * 100}%` } : undefined}
      aria-label="Mods"
    >
      {underWorkbench && (
        <div
          className="mod-dock-split"
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize the Mods section"
          aria-valuenow={Math.round(split * 100)}
          aria-valuemin={20}
          aria-valuemax={80}
          tabIndex={0}
          title="Drag to resize. Double-click to reset."
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = true;
            document.documentElement.classList.add("resizing-mods");
          }}
          onPointerMove={(e) => drag.current && resize(e.clientY)}
          onPointerUp={() => {
            if (!drag.current) return;
            drag.current = false;
            document.documentElement.classList.remove("resizing-mods");
            save(split);
          }}
          onDoubleClick={() => {
            setSplit(0.42);
            save(null);
          }}
          onKeyDown={(e) => {
            if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
            e.preventDefault();
            const next = Math.min(0.8, Math.max(0.2, split + (e.key === "ArrowUp" ? 0.05 : -0.05)));
            setSplit(next);
            save(next);
          }}
        />
      )}
      <div className="mod-dock-head">
        <span className="mod-dock-title">Mods</span>
        <div className="mod-dock-tabs" role="tablist" aria-label="Mod panes">
          {layout.docked.map((p) => {
            const on = p.id === layout.dockTab;
            return (
              <span key={p.id} className={`rp-tab closable ${on ? "on" : ""}`}>
                <button
                  className="rp-tab-main"
                  role="tab"
                  aria-selected={on}
                  title={p.plugin ? `${p.title} · from ${p.plugin}` : p.title}
                  onClick={() => layout.setDockTab(p.id)}
                >
                  <LayoutPanelLeft size={13} strokeWidth={1.75} aria-hidden="true" />
                  <span className="rp-tab-label">{p.title}</span>
                </button>
                <button className="rp-tab-x" aria-label={`Close ${p.title}`} title="Close" onClick={() => layout.close(p)}>
                  <X size={12} strokeWidth={2} aria-hidden="true" />
                </button>
              </span>
            );
          })}
        </div>
        {pane && (
          <IconButton label="Shrink to a widget" onClick={() => layout.move(pane, "widget")}>
            <Minimize2 size={13} strokeWidth={1.75} aria-hidden="true" />
          </IconButton>
        )}
        <IconButton label="Hide the Mods section" onClick={onHide}>
          <ChevronDown size={14} strokeWidth={1.75} aria-hidden="true" />
        </IconButton>
      </div>
      {pane ? (
        <PaneBox
          key={pane.id}
          pane={pane}
          layout={layout}
          className="mod-dock-body"
          label={`${pane.title}, a pane from ${pane.plugin || "a mod"}`}
          role="tabpanel"
        >
          {(focused) => <ModPaneView socket={ctx.socket} sessionId={ctx.sessionId} pane={pane} placement="dock" focused={focused} />}
        </PaneBox>
      ) : (
        <p className="panel-empty">No mod has a pane open here.</p>
      )}
    </section>
  );
}

/** The mod's name as a chip, so a dialog never passes for Resonant's own. */
function Source({ pane }: { pane: ModPane }) {
  return (
    <span className="md-src">
      <Puzzle size={11} strokeWidth={2} aria-hidden="true" />
      {pane.plugin || "mod"}
    </span>
  );
}

/** Panes seated over the composer as dialogs, each as tall as the rows its content asked for. */
export function ModDialogs({ layout }: { layout: ModLayout }) {
  const ctx = useModSites();
  if (!ctx || !layout.inline.length) return null;
  return (
    <div className="mod-dialogs">
      {layout.inline.map((pane) => (
        <PaneBox key={pane.id} pane={pane} layout={layout} className="md-dlg mod-dialog" role="dialog" label={`${pane.title}, from ${pane.plugin || "a mod"}`}>
          {(focused) => (
            <>
              <div className="md-head">
                <Source pane={pane} />
                <span className="md-title">{pane.title}</span>
                <span className="sp" />
                {pane.closeOnEscape && (
                  <span className="kh md-esc" aria-hidden="true">
                    <kbd>Esc</kbd> to close
                  </span>
                )}
                <IconButton label="Shrink to a widget" onClick={() => layout.move(pane, "widget")}>
                  <Minimize2 size={13} strokeWidth={1.75} aria-hidden="true" />
                </IconButton>
                <IconButton label={`Close ${pane.title}`} onClick={() => layout.close(pane)}>
                  <X size={13} strokeWidth={2} aria-hidden="true" />
                </IconButton>
              </div>
              <div className="md-body">
                <ModPaneView socket={ctx.socket} sessionId={ctx.sessionId} pane={pane} placement="inline" focused={focused} fixedRows={pane.rows ?? 6} />
              </div>
            </>
          )}
        </PaneBox>
      ))}
    </div>
  );
}

/** Small cards at the composer's top right: panes that asked to start small, or that the person shrank. */
export function ModWidgets({ layout }: { layout: ModLayout }) {
  const ctx = useModSites();
  if (!ctx || !layout.widgets.length) return null;
  const last = layout.widgets.length - 1;
  return (
    <div className="mod-widgets">
      {layout.widgets.map((pane, i) => (
        <PaneBox key={pane.id} pane={pane} layout={layout} className="md-float mod-widget" label={`${pane.title}, a widget from ${pane.plugin || "a mod"}`}>
          {(focused) => (
            <>
              <div className="md-head">
                <LayoutPanelLeft size={13} strokeWidth={1.75} aria-hidden="true" />
                <span className="md-title" title={pane.plugin ? `${pane.title} · from ${pane.plugin}` : pane.title}>
                  {pane.title}
                </span>
                <span className="sp" />
                <IconButton label={pane.rows ? "Open as a dialog" : "Open in the Mods section"} onClick={() => layout.move(pane, expandedShape(pane))}>
                  <Maximize2 size={12} strokeWidth={1.75} aria-hidden="true" />
                </IconButton>
                <IconButton label={`Close ${pane.title}`} onClick={() => layout.close(pane)}>
                  <X size={13} strokeWidth={2} aria-hidden="true" />
                </IconButton>
              </div>
              <div className="md-body">
                <ModPaneView
                  socket={ctx.socket}
                  sessionId={ctx.sessionId}
                  pane={pane}
                  placement="widget"
                  focused={focused}
                  anchoredEdges={i === last ? ["bottom", "right"] : ["right"]}
                  fixedRows={Math.min(pane.rows ?? 4, 8)}
                />
              </div>
            </>
          )}
        </PaneBox>
      ))}
    </div>
  );
}

/** Rows mods placed in the conversation, as Claude Code last listed them. */
export function useModPlaced(socket: Socket, sessionId: string, live: boolean): ModPlaced[] {
  const [rows, setRows] = useState<ModPlaced[]>([]);
  useEffect(() => {
    setRows([]);
    return socket.on((msg: ServerMessage) => {
      if (!("sessionId" in msg) || msg.sessionId !== sessionId) return;
      if (msg.type === "snapshot") setRows(msg.modPlaced ?? []);
      else if (msg.type === "mod_placed") setRows(msg.rows);
    });
  }, [socket, sessionId]);
  return useMemo(() => (live ? rows : []), [live, rows]);
}

/** One placed row, drawn by its mod's "Placed" hook. Takes no room until it draws something. */
export function ModPlacedRow({ row }: { row: ModPlaced }) {
  const ctx = useModSites();
  const box = useRef<HTMLDivElement>(null);
  const size = useCellSize(box, 8);
  const site = useMemo<ModSiteRef>(() => ({ component: "Placed", instanceId: row.requestId }), [row.requestId]);
  const props = useMemo(() => ({ id: row.id, plugin: row.plugin }), [row.id, row.plugin]);
  const { tree, error, act } = useModDrawing(site, props, size, Boolean(ctx?.live));
  const shown = !error && tree !== null && !isEngineNode(tree);
  return (
    <div ref={box} className={`mod-placed ${shown ? "" : "empty"}`} data-plugin={row.plugin}>
      {shown && <ModTree node={tree} act={act} site={site} />}
    </div>
  );
}

const OPEN_KEY = "clod.mods";
/** Whether the Mods section shows under the Workbench, saved per device. */
export function useModsOpen(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(OPEN_KEY) !== "off";
    } catch {
      return true;
    }
  });
  const set = useCallback((next: boolean) => {
    setOpen(next);
    try {
      if (next) localStorage.removeItem(OPEN_KEY);
      else localStorage.setItem(OPEN_KEY, "off");
    } catch {
      // private window: this visit only
    }
  }, []);
  return [open, set];
}
