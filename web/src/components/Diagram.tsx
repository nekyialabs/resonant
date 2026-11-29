import { useEffect, useRef, useState } from "react";
import { Check, Code, Copy, Network } from "lucide-react";
import type { DiagramType } from "pele/lazy";

// A Mermaid diagram in a reply, drawn by Pele (Obsidian's small Mermaid renderer, MIT; T3 Code
// uses it too). Nothing loads until a reply has a ```mermaid block, and then only the parser for
// that kind of diagram. Colours come from Hearth's tokens through CSS variables (see reading.css),
// so the diagram follows dark and light without being drawn again.

type Pele = typeof import("pele/lazy");
let core: Promise<Pele | null> | null = null;
const types = new Map<DiagramType, Promise<boolean>>();
let purify: Promise<(svg: string) => Node> | null = null;

const loadCore = () => (core ??= import("pele/lazy").catch(() => ((core = null), null)));
function loadType(pele: Pele, type: DiagramType) {
  let p = types.get(type);
  if (!p) {
    p = pele.load(type).catch(() => (types.delete(type), false));
    types.set(type, p);
  }
  return p;
}
// Pele escapes labels and drops links and pictures already; this is a second line of defence,
// since a diagram may hold text Claude copied from a web page.
function loadPurify() {
  purify ??= import("dompurify").then(({ default: DOMPurify }) => {
    const p = DOMPurify(window);
    return (svg: string) =>
      p.sanitize(svg, {
        USE_PROFILES: { svg: true, svgFilters: true },
        FORBID_TAGS: ["a", "image", "foreignObject", "style", "script"],
        FORBID_ATTR: ["href", "xlink:href", "src", "srcset"],
        RETURN_DOM_FRAGMENT: true,
      });
  });
  return purify;
}

type State = { kind: "loading" } | { kind: "drawn" } | { kind: "failed"; why: string };

export function Diagram({ source }: { source: string }) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [showSource, setShowSource] = useState(false);
  const [copied, setCopied] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const text = source.trim();

  useEffect(() => {
    let live = true;
    let destroy: (() => void) | undefined;
    setState({ kind: "loading" });
    (async () => {
      const pele = await loadCore();
      if (!live) return;
      if (!pele) return setState({ kind: "failed", why: "The diagram drawer didn't load." });
      let type: DiagramType | null;
      try {
        type = pele.detectType(text);
      } catch {
        type = null;
      }
      if (!type) return setState({ kind: "failed", why: "This isn't a kind of diagram Resonant knows." });
      const [ok, sanitize] = await Promise.all([loadType(pele, type), loadPurify()]);
      if (!live || !box.current) return;
      if (!ok) return setState({ kind: "failed", why: "The diagram drawer didn't load." });
      const mounted = pele.mount(box.current, text, {
        links: false,
        images: false,
        zoom: false,
        autoDirection: false,
        sanitize,
        onRender: () => live && setState({ kind: "drawn" }),
        onError: (err) => live && setState({ kind: "failed", why: err instanceof Error ? err.message : "It couldn't be drawn." }),
      });
      destroy = () => mounted.destroy();
    })();
    return () => {
      live = false;
      destroy?.();
    };
  }, [text]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      /* no clipboard on an http page */
    }
  };

  const failed = state.kind === "failed";
  return (
    <div className="code-block diagram-block">
      <div className="code-head">
        <span className="code-lang">
          <Network size={12} strokeWidth={1.75} aria-hidden="true" />
          diagram
        </span>
        {!failed && (
          <button
            type="button"
            className="code-copy"
            aria-label={showSource ? "Show the diagram" : "Show the diagram's source"}
            onClick={() => setShowSource(!showSource)}
          >
            <Code size={13} strokeWidth={1.75} aria-hidden="true" />
            {showSource ? "Diagram" : "Source"}
          </button>
        )}
        <button type="button" className={`code-copy ${copied ? "done" : ""}`} onClick={copy} aria-label={copied ? "Copied" : "Copy diagram source"}>
          {copied ? <Check size={13} strokeWidth={2} aria-hidden="true" /> : <Copy size={13} strokeWidth={1.75} aria-hidden="true" />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      {failed && <p className="diagram-note">Couldn't draw this diagram: {state.why}</p>}
      <div className="diagram" ref={box} role="img" aria-label="Diagram" hidden={showSource || failed} data-state={state.kind} />
      {(showSource || failed) && <pre className="diagram-source">{text}</pre>}
    </div>
  );
}
