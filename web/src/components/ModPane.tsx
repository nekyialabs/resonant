import { createElement, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { LayoutPanelLeft, type LucideIcon } from "lucide-react";
import type { Socket, ServerMessage } from "../api";
import type { ModElement, ModNode, ModPane, ModPanes, PaneAct } from "../../../server/protocol";
import { Markdown } from "./Markdown";

// Mod panes: a mod opens a pane with $.ui.open and draws it with a ui.render hook. Claude Code
// sends the drawing as a small tree of Box / Text / Button... elements, which this file draws
// with Hearth's own styles. Trees come from third-party plugin code, so everything is drawn as
// React elements from an allowlist: no HTML, no styles passed through, https: links only.

/** The side panel's tab shape (see SidePanel's extraTabs). */
export interface ModTab {
  id: string;
  label: string;
  title?: string;
  icon?: LucideIcon;
  count?: number;
  render: () => ReactNode;
}

/** Tab ids are "mod:<pane id>", so they never clash with the side panel's own tabs. */
export const modTabId = (paneId: string) => `mod:${paneId}`;

const EMPTY: ModPanes = { panes: [], shownId: null, unavailable: null };

/**
 * The session's mod panes as side panel tabs. Each tab asks the server to draw its pane when
 * shown, and again whenever Claude Code says something drawn changed.
 */
export function useModPanes(socket: Socket, sessionId: string, live: boolean): { tabs: ModTab[]; state: ModPanes } {
  const [state, setState] = useState<ModPanes>(EMPTY);
  // Bumped on every "something changed" push; panes on screen redraw when it moves.
  const [redraw, setRedraw] = useState(0);

  useEffect(() => {
    setState(EMPTY);
    return socket.on((msg: ServerMessage) => {
      if (!("sessionId" in msg) || msg.sessionId !== sessionId) return;
      if (msg.type === "snapshot") setState(msg.modPanes ?? EMPTY);
      else if (msg.type === "mod_panes") setState(msg.panes);
      else if (msg.type === "mod_redraw") setRedraw((n) => n + 1);
    });
  }, [socket, sessionId]);

  const shown = live ? state : EMPTY;
  const tabs = useMemo(
    () =>
      shown.panes.map(
        (pane): ModTab => ({
          id: modTabId(pane.id),
          label: pane.title,
          title: pane.plugin ? `${pane.title} · from ${pane.plugin}` : pane.title,
          icon: LayoutPanelLeft,
          render: () => <ModPaneView key={pane.id} socket={socket} sessionId={sessionId} pane={pane} redraw={redraw} />,
        }),
      ),
    [shown.panes, socket, sessionId, redraw],
  );
  return { tabs, state: shown };
}

/** One pane, drawn into the side panel body. */
export function ModPaneView({ socket, sessionId, pane, redraw }: { socket: Socket; sessionId: string; pane: ModPane; redraw: number }) {
  const [tree, setTree] = useState<ModNode | null>(null);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const seq = useRef(0);
  const size = useCellSize(box);

  // Tell Claude Code which pane is in front (mods may react to it).
  useEffect(() => socket.send({ type: "pane_show", sessionId, paneId: pane.id }), [socket, sessionId, pane.id]);

  useEffect(
    () =>
      socket.on((msg: ServerMessage) => {
        if (msg.type !== "pane_tree" || msg.sessionId !== sessionId || msg.paneId !== pane.id || msg.seq !== seq.current) return;
        setLoaded(true);
        setError(msg.error ?? "");
        if (!msg.error) setTree(msg.tree);
      }),
    [socket, sessionId, pane.id],
  );

  // Ask for a drawing when shown, resized, or told something changed. A burst of changes
  // (a mod updating several values) settles into one ask.
  useEffect(() => {
    if (!size) return;
    const id = setTimeout(() => {
      seq.current += 1;
      socket.send({ type: "pane_render", sessionId, paneId: pane.id, columns: size.columns, rows: size.rows, seq: seq.current });
    }, 60);
    return () => clearTimeout(id);
  }, [socket, sessionId, pane.id, size?.columns, size?.rows, redraw]);

  const act = useCallback((a: PaneAct) => socket.send({ type: "pane_act", sessionId, ...a }), [socket, sessionId]);

  return (
    <div className="mod-pane" ref={box} aria-label={`${pane.title}, a pane from ${pane.plugin || "a mod"}`} role="region">
      {error ? (
        <p className="panel-empty">This pane couldn't be drawn. {error}</p>
      ) : !loaded ? (
        <p className="panel-empty">Drawing…</p>
      ) : isEngineNode(tree) || tree === null ? (
        <p className="panel-empty">{pane.plugin || "The mod"} drew nothing Clod can show here.</p>
      ) : (
        <ModTree node={tree} act={act} />
      )}
      {pane.plugin && <p className="mod-pane-from">from {pane.plugin}</p>}
    </div>
  );
}

/** The pane's size in character cells, which is how mods size what they draw. */
function useCellSize(ref: React.RefObject<HTMLDivElement | null>) {
  const [size, setSize] = useState<{ columns: number; rows: number } | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setSize({ columns: Math.max(10, Math.floor(r.width / 8)), rows: Math.max(4, Math.floor((window.innerHeight - r.top) / 20)) });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

function isEngineNode(node: ModNode | null): boolean {
  return Boolean(node && typeof node === "object" && node.type === "engine");
}

// ── The tree ───────────────────────────────────────────────────────────────

type Act = (a: PaneAct) => void;

export function ModTree({ node, act }: { node: ModNode; act: Act }) {
  return <>{draw(node, act, "block", "0")}</>;
}

/** inline: the node sits inside a Text or a Button, so Text draws as a span in the line. */
function draw(node: ModNode | undefined, act: Act, flow: "block" | "inline", key: string): ReactNode {
  if (node === null || node === undefined || typeof node === "boolean") return null;
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (typeof node !== "object" || typeof node.type !== "string") return null;
  const p = (node.props ?? {}) as Record<string, unknown>;
  const kids = (f: "block" | "inline") => (Array.isArray(node.children) ? node.children.map((c, i) => draw(c, act, f, `${key}.${i}`)) : null);
  if (p.display === "none") return null;

  switch (node.type) {
    case "Box":
      return (
        <div key={key} className="mt-box" style={boxStyle(p)}>
          {kids("block")}
        </div>
      );
    case "Text":
      return createElement(flow === "inline" ? "span" : "div", { key, className: textClass(p), style: textStyle(p) }, kids("inline"));
    case "Button":
      return <ModButton key={key} node={node} act={act} label={kids("inline")} />;
    case "Link": {
      const href = typeof p.href === "string" ? safeHref(p.href) : null;
      const text = Array.isArray(node.children) && node.children.length ? kids("inline") : String(p.href ?? "");
      return href ? (
        <a key={key} className="mt-link" href={href} target="_blank" rel="noreferrer noopener">
          {text}
        </a>
      ) : (
        <span key={key}>{text}</span>
      );
    }
    case "Markdown":
      return (
        <div key={key} className="mt-md">
          <Markdown text={String(p.text ?? "")} />
        </div>
      );
    case "Code":
      return <ModCode key={key} source={String(p.source ?? "")} diff={p.format === "diff"} path={typeof p.path === "string" ? p.path : null} />;
    case "Progress":
      return <ModProgress key={key} p={p} />;
    case "Input":
      return <ModInput key={key} node={node} act={act} />;
    case "Select":
      return <ModSelect key={key} node={node} act={act} />;
    case "engine":
      return null;
    default:
      // Svg, Image, Raster, Client, Shader...: not drawn here (yet).
      return (
        <span key={key} className="mt-unknown" title={`Clod doesn't draw ${node.type} elements yet`}>
          [{node.type}]
        </span>
      );
  }
}

function ModButton({ node, act, label }: { node: ModElement; act: Act; label: ReactNode }) {
  const p = (node.props ?? {}) as Record<string, unknown>;
  const [busy, setBusy] = useState(false);
  // Re-enable when a new drawing arrives (or after a moment, if none does).
  useEffect(() => setBusy(false), [node.press?.handle]);
  useEffect(() => {
    if (!busy) return;
    const id = setTimeout(() => setBusy(false), 2000);
    return () => clearTimeout(id);
  }, [busy]);
  const text = typeof p.label === "string" && p.label ? p.label : label;
  const press = node.press;
  const cls = p.plain ? "mt-plain" : `btn xs ${p.variant === "primary" ? "primary" : ""}`;
  return (
    <button
      type="button"
      className={`${cls} mt-button${p.dimColor ? " dim" : ""}`}
      disabled={!press || busy}
      onClick={() => {
        if (!press) return;
        setBusy(true);
        act({ act: "press", plugin: press.plugin, handle: press.handle, key: typeof p.key === "string" ? p.key : undefined });
      }}
    >
      {text}
    </button>
  );
}

function ModInput({ node, act }: { node: ModElement; act: Act }) {
  const p = (node.props ?? {}) as Record<string, unknown>;
  const press = node.press;
  const [value, setValue] = useState(typeof p.value === "string" ? p.value : "");
  // A mod that sets value redraws with it; follow it.
  useEffect(() => {
    if (typeof p.value === "string") setValue(p.value);
  }, [p.value]);
  const key = typeof p.key === "string" ? p.key : undefined;
  const send = (kind: "change" | "submit", v: string) => {
    if (!press) return;
    act({ act: "input", plugin: press.plugin, handle: press.handle, key, kind, value: v });
    // A field the mod doesn't fill itself starts empty again after Enter, like a chat box.
    if (kind === "submit" && typeof p.value !== "string") setValue("");
  };
  const multi = typeof p.rows === "number" && p.rows > 1;
  const field = createElement(multi ? "textarea" : "input", {
    className: "mt-field",
    value,
    rows: multi ? Math.min(12, Number(p.rows)) : undefined,
    placeholder: typeof p.placeholder === "string" ? p.placeholder : undefined,
    disabled: !press,
    "aria-label": typeof p.label === "string" ? p.label : typeof p.placeholder === "string" ? p.placeholder : "Field",
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      setValue(e.target.value);
      send("change", e.target.value);
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === "Enter" && (!multi || !e.shiftKey) && !e.nativeEvent.isComposing) {
        e.preventDefault();
        send("submit", value);
      }
    },
  });
  return (
    <form
      className="mt-input"
      onSubmit={(e) => {
        e.preventDefault();
        send("submit", value);
      }}
    >
      {typeof p.label === "string" && <span className="mt-label">{p.label}</span>}
      <span className="mt-input-row">
        {field}
        {typeof p.submitLabel === "string" && (
          <button className="btn xs" disabled={!press}>
            {p.submitLabel}
          </button>
        )}
      </span>
    </form>
  );
}

function ModSelect({ node, act }: { node: ModElement; act: Act }) {
  const p = (node.props ?? {}) as Record<string, unknown>;
  const press = node.press;
  const options = Array.isArray(p.options) ? (p.options as { value?: unknown; label?: unknown }[]).filter((o) => typeof o?.value === "string") : [];
  const value = typeof p.value === "string" ? p.value : "";
  return (
    <label className="mt-input">
      {typeof p.label === "string" && <span className="mt-label">{p.label}</span>}
      <select
        className="mt-field"
        value={value}
        disabled={!press}
        onChange={(e) =>
          press && act({ act: "select", plugin: press.plugin, handle: press.handle, key: typeof p.key === "string" ? p.key : undefined, value: e.target.value })
        }
      >
        {!value && <option value="">Choose…</option>}
        {options.map((o) => (
          <option key={String(o.value)} value={String(o.value)}>
            {typeof o.label === "string" ? o.label : String(o.value)}
          </option>
        ))}
      </select>
    </label>
  );
}

function ModCode({ source, diff, path }: { source: string; diff: boolean; path: string | null }) {
  return (
    <div className="mt-code">
      {path && <div className="mt-code-path">{path}</div>}
      <pre>
        {diff
          ? source.split("\n").map((line, i) => (
              <div key={i} className={line.startsWith("+") && !line.startsWith("+++") ? "add" : line.startsWith("-") && !line.startsWith("---") ? "del" : line.startsWith("@@") ? "hunk" : undefined}>
                {line || " "}
              </div>
            ))
          : source}
      </pre>
    </div>
  );
}

function ModProgress({ p }: { p: Record<string, unknown> }) {
  const max = typeof p.max === "number" && p.max > 0 ? p.max : 1;
  const value = typeof p.value === "number" ? Math.min(1, Math.max(0, p.value / max)) : null;
  const label = typeof p.label === "string" ? p.label : "";
  return (
    <div className="mt-progress">
      <span>
        {label} {value !== null && <span className="dim">{Math.round(value * 100)}%</span>}
      </span>
      <span className={`bar ${value === null ? "indeterminate" : ""}`} role="progressbar" aria-label={label || "Progress"} aria-valuenow={value === null ? undefined : Math.round(value * 100)}>
        <span style={{ width: value === null ? undefined : `${value * 100}%` }} />
      </span>
    </div>
  );
}

// ── Styles from props ──────────────────────────────────────────────────────

/** Mods size in terminal cells: a column is about 8px, a row about 20px. */
const SPACE: Record<string, number> = { xs: 2, sm: 4, md: 8, lg: 12, xl: 16 };
function space(v: unknown, cell: number): string | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return `${Math.max(0, Math.min(v, 40)) * cell}px`;
  if (typeof v === "string" && v in SPACE) return `${SPACE[v]}px`;
  return undefined;
}
function length(v: unknown, cell: number): string | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return `${Math.max(0, Math.min(v, 400)) * cell}px`;
  if (typeof v === "string" && /^\d{1,3}(\.\d+)?%$/.test(v)) return v;
  return undefined;
}

const FLEX_DIR = new Set(["row", "column", "row-reverse", "column-reverse"]);
const ALIGN = new Set(["flex-start", "center", "flex-end", "stretch", "auto"]);
const JUSTIFY = new Set(["flex-start", "center", "flex-end", "space-between", "space-around", "space-evenly"]);
const pick = (v: unknown, allowed: Set<string>) => (typeof v === "string" && allowed.has(v) ? v : undefined);

function boxStyle(p: Record<string, unknown>): CSSProperties {
  const s: CSSProperties = {
    flexDirection: (pick(p.flexDirection, FLEX_DIR) as CSSProperties["flexDirection"]) ?? "column",
    alignItems: pick(p.alignItems, ALIGN),
    alignSelf: pick(p.alignSelf, ALIGN),
    justifyContent: pick(p.justifyContent, JUSTIFY),
    flexWrap: pick(p.flexWrap, new Set(["nowrap", "wrap", "wrap-reverse"])) as CSSProperties["flexWrap"],
    flexGrow: typeof p.flexGrow === "number" ? p.flexGrow : undefined,
    flexShrink: typeof p.flexShrink === "number" ? p.flexShrink : undefined,
    gap: space(p.gap, 8),
    columnGap: space(p.columnGap, 8),
    rowGap: space(p.rowGap, 8),
    width: length(p.width, 8),
    minWidth: length(p.minWidth, 8),
    height: length(p.height, 20),
    minHeight: length(p.minHeight, 20),
    backgroundColor: color(p.backgroundColor),
    fontFamily: p.mono ? "var(--mono)" : undefined,
    overflowX: p.overflowX === "scroll" ? "auto" : undefined,
    overflow: p.overflow === "hidden" ? "hidden" : undefined,
  };
  const pad = (v: unknown) => space(v, 8);
  const padY = (v: unknown) => space(v, 4);
  s.padding = p.padding !== undefined ? `${padY(p.padding) ?? 0} ${pad(p.padding) ?? 0}` : undefined;
  if (p.paddingX !== undefined) s.paddingLeft = s.paddingRight = pad(p.paddingX);
  if (p.paddingY !== undefined) s.paddingTop = s.paddingBottom = padY(p.paddingY);
  if (p.paddingTop !== undefined) s.paddingTop = padY(p.paddingTop);
  if (p.paddingBottom !== undefined) s.paddingBottom = padY(p.paddingBottom);
  if (p.paddingLeft !== undefined) s.paddingLeft = pad(p.paddingLeft);
  if (p.paddingRight !== undefined) s.paddingRight = pad(p.paddingRight);
  s.margin = p.margin !== undefined ? `${padY(p.margin) ?? 0} ${pad(p.margin) ?? 0}` : undefined;
  if (p.marginX !== undefined) s.marginLeft = s.marginRight = pad(p.marginX);
  if (p.marginY !== undefined) s.marginTop = s.marginBottom = padY(p.marginY);
  if (p.marginTop !== undefined) s.marginTop = padY(p.marginTop);
  if (p.marginBottom !== undefined) s.marginBottom = padY(p.marginBottom);
  if (p.marginLeft !== undefined) s.marginLeft = pad(p.marginLeft);
  if (p.marginRight !== undefined) s.marginRight = pad(p.marginRight);
  if (typeof p.borderStyle === "string" && p.borderStyle) {
    s.border = `1px ${p.borderStyle === "dashed" ? "dashed" : p.borderStyle === "double" ? "double" : "solid"} ${color(p.borderColor) ?? "var(--line-2)"}`;
    s.borderRadius = p.borderStyle === "round" ? "var(--r-control)" : "4px";
    if (p.borderDimColor) s.borderColor = "var(--line)";
    // A border in a terminal comes with a cell of breathing room inside it.
    if (s.padding === undefined) s.padding = "6px 10px";
  }
  return defined(s);
}

/** Drops unset keys: React writes "" for them, which would undo a shorthand such as gap. */
function defined(s: CSSProperties): CSSProperties {
  return Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined)) as CSSProperties;
}

const SIZES = new Set(["caption", "footnote", "body", "heading", "title"]);
function textClass(p: Record<string, unknown>): string {
  const c = ["mt-text"];
  if (p.dimColor) c.push("dim");
  if (typeof p.size === "string" && SIZES.has(p.size)) c.push(`size-${p.size}`);
  if (typeof p.maxLines === "number" || (typeof p.wrap === "string" && p.wrap.startsWith("truncate"))) c.push("clip");
  return c.join(" ");
}
function textStyle(p: Record<string, unknown>): CSSProperties {
  const weight = p.weight === "bold" || p.bold ? 650 : p.weight === "semibold" ? 600 : p.weight === "medium" ? 500 : undefined;
  const deco = [p.underline && "underline", p.strikethrough && "line-through"].filter(Boolean).join(" ");
  const s: CSSProperties = {
    color: color(p.color),
    backgroundColor: color(p.backgroundColor),
    fontWeight: weight,
    fontStyle: p.italic ? "italic" : undefined,
    textDecoration: deco || undefined,
    fontFamily: p.mono ? "var(--mono)" : undefined,
    fontVariantNumeric: p.tabular ? "tabular-nums" : undefined,
  };
  if (typeof p.maxLines === "number" && p.maxLines > 0) {
    s.WebkitLineClamp = Math.min(50, Math.floor(p.maxLines));
  }
  if (p.inverse) {
    s.backgroundColor = s.color ?? "var(--text)";
    s.color = "var(--bg)";
  }
  return defined(s);
}

// Claude Code's theme keys and the terminal's colour names, in Hearth's palette.
const THEME: Record<string, string> = {
  text: "var(--text)",
  inverseText: "var(--bg)",
  inactive: "var(--text-3)",
  subtle: "var(--text-3)",
  suggestion: "var(--amber)",
  remember: "var(--lavender)",
  success: "var(--st-done)",
  error: "var(--st-failed)",
  warning: "var(--st-approval)",
  merged: "var(--lavender)",
  claude: "var(--amber)",
  permission: "var(--st-approval)",
  planMode: "var(--st-input)",
  autoAccept: "var(--lavender)",
  promptBorder: "var(--line-2)",
  bashBorder: "var(--st-approval)",
  ide: "var(--lavender)",
  diffAdded: "var(--add-bg)",
  diffRemoved: "var(--del-bg)",
  diffAddedDimmed: "var(--add-bg)",
  diffRemovedDimmed: "var(--del-bg)",
  diffAddedWord: "var(--add)",
  diffRemovedWord: "var(--del)",
  userMessageBackground: "var(--bg-3)",
  black: "var(--bg)",
  red: "var(--del)",
  green: "var(--add)",
  yellow: "var(--st-working)",
  blue: "var(--st-input)",
  magenta: "var(--lavender)",
  cyan: "#8fc2c7",
  white: "var(--text)",
  gray: "var(--text-3)",
  grey: "var(--text-3)",
  blackBright: "var(--text-3)",
  redBright: "var(--st-failed)",
  greenBright: "var(--st-done)",
  yellowBright: "var(--amber-bright)",
  blueBright: "var(--lavender-bright)",
  magentaBright: "var(--lavender-bright)",
  cyanBright: "#a9d6da",
  whiteBright: "var(--text)",
};

/** A colour a mod asked for, or undefined. Only names, hex and rgb() pass. */
export function color(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  if (v in THEME) return THEME[v];
  if (/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v)) return v;
  const rgb = /^(?:ansi256|rgb)\((\d{1,3}),\s*(\d{1,3}),\s*(\d{1,3})\)$/.exec(v);
  if (rgb && v.startsWith("rgb")) return `rgb(${rgb[1]}, ${rgb[2]}, ${rgb[3]})`;
  return undefined;
}

/** Only https: links leave the page. */
export function safeHref(href: string): string | null {
  try {
    const u = new URL(href);
    return u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}
