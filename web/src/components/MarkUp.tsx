import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { MoveUpRight, PenLine, SquareDashed, Undo2, X } from "lucide-react";

// Mark up a picture of the page in Preview: boxes, arrows and free lines, then the picture
// goes in the message box. Marks are kept in the picture's own pixels, so they land in the
// same place however big the picture shows here, and are drawn into it when it's added.

type Tool = "box" | "arrow" | "pen";
type Mark = { tool: Tool; pts: [number, number][] };

/** Bright enough to read on any page, with a pale halo for dark ones. */
const INK = "#f0542d";
const HALO = "rgba(255,255,255,0.9)";

const TOOLS: { id: Tool; label: string; Icon: typeof SquareDashed }[] = [
  { id: "box", label: "Box", Icon: SquareDashed },
  { id: "arrow", label: "Arrow", Icon: MoveUpRight },
  { id: "pen", label: "Pen", Icon: PenLine },
];

export function MarkUp({
  src,
  width,
  height,
  where,
  onCancel,
  onDone,
}: {
  src: string;
  width: number;
  height: number;
  where: string;
  onCancel: () => void;
  onDone: (jpeg: string) => void;
}) {
  const [tool, setTool] = useState<Tool>("box");
  const [marks, setMarks] = useState<Mark[]>([]);
  const [drawing, setDrawing] = useState<Mark | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const stroke = Math.max(4, Math.round(width / 220));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        setMarks((m) => m.slice(0, -1));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  const point = (e: ReactPointerEvent): [number, number] => {
    // The picture is letterboxed to fit, and the drawing layer with it (same viewBox, "meet").
    const el = svg.current!;
    const pt = el.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const q = pt.matrixTransform(el.getScreenCTM()!.inverse());
    return [Math.round(Math.min(width, Math.max(0, q.x))), Math.round(Math.min(height, Math.max(0, q.y)))];
  };
  const down = (e: ReactPointerEvent<SVGSVGElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = point(e);
    setDrawing({ tool, pts: [p, p] });
  };
  const move = (e: ReactPointerEvent) => {
    if (!drawing) return;
    const p = point(e);
    setDrawing(drawing.tool === "pen" ? { ...drawing, pts: [...drawing.pts, p] } : { ...drawing, pts: [drawing.pts[0]!, p] });
  };
  const up = () => {
    if (!drawing) return;
    const [a, b] = [drawing.pts[0]!, drawing.pts[drawing.pts.length - 1]!];
    // A tap isn't a mark.
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) > stroke * 2 || drawing.pts.length > 4) setMarks((m) => [...m, drawing]);
    setDrawing(null);
  };

  const finish = () => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = width;
      c.height = height;
      const g = c.getContext("2d")!;
      g.drawImage(img, 0, 0, width, height);
      for (const m of marks) paint(g, m, stroke);
      onDone(c.toDataURL("image/jpeg", 0.88));
    };
    img.src = src;
  };

  const all = drawing ? [...marks, drawing] : marks;
  return (
    <div className="markup" role="dialog" aria-label="Mark up the page">
      <div className="markup-bar">
        <div className="markup-tools" role="radiogroup" aria-label="Draw">
          {TOOLS.map(({ id, label, Icon }) => (
            <button key={id} type="button" role="radio" aria-checked={tool === id} className="btn xs muted" title={label} onClick={() => setTool(id)}>
              <Icon size={13} strokeWidth={1.75} aria-hidden="true" />
              <span className="markup-tool-label">{label}</span>
            </button>
          ))}
        </div>
        <button
          type="button"
          className="btn icon xs muted"
          aria-label="Undo"
          title="Undo (Ctrl+Z)"
          disabled={!marks.length}
          onClick={() => setMarks((m) => m.slice(0, -1))}
        >
          <Undo2 size={13} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <span className="push">
          <button type="button" className="btn xs muted" onClick={onCancel}>
            <X size={13} strokeWidth={1.75} aria-hidden="true" />
            Cancel
          </button>
          <button type="button" className="btn xs primary" onClick={finish}>
            Add to message
          </button>
        </span>
      </div>
      <p className="markup-hint">
        Draw on the picture to show what you mean. A fresh load of <span className="mono">{where}</span>: anything you opened or typed in the page since isn't
        in it.
      </p>
      <div className="markup-stage">
        <div className="markup-pic">
          <img src={src} alt={`The page at ${where}`} draggable={false} />
          <svg
            ref={svg}
            viewBox={`0 0 ${width} ${height}`}
            preserveAspectRatio="xMidYMid meet"
            className={`markup-ink tool-${tool}`}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={() => setDrawing(null)}
            aria-hidden="true"
          >
            {all.map((m, i) => (
              <MarkShape key={i} mark={m} stroke={stroke} />
            ))}
          </svg>
        </div>
      </div>
    </div>
  );
}

function arrowHead(a: [number, number], b: [number, number], size: number): [number, number][] {
  const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const at = (d: number): [number, number] => [b[0] - size * Math.cos(ang + d), b[1] - size * Math.sin(ang + d)];
  return [at(0.45), b, at(-0.45)];
}

function MarkShape({ mark, stroke }: { mark: Mark; stroke: number }) {
  const a = mark.pts[0]!;
  const b = mark.pts[mark.pts.length - 1]!;
  const common = { fill: "none", strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  const shape = (color: string, w: number) => {
    if (mark.tool === "box") {
      return (
        <rect
          x={Math.min(a[0], b[0])}
          y={Math.min(a[1], b[1])}
          width={Math.abs(b[0] - a[0])}
          height={Math.abs(b[1] - a[1])}
          rx={stroke}
          stroke={color}
          strokeWidth={w}
          {...common}
        />
      );
    }
    if (mark.tool === "arrow") {
      const head = arrowHead(a, b, stroke * 4.5);
      return <path d={`M${a[0]},${a[1]} L${b[0]},${b[1]} M${head.map((p) => p.join(",")).join(" L")}`} stroke={color} strokeWidth={w} {...common} />;
    }
    return <polyline points={mark.pts.map((p) => p.join(",")).join(" ")} stroke={color} strokeWidth={w} {...common} />;
  };
  return (
    <g>
      {shape(HALO, stroke + Math.max(3, stroke * 0.6))}
      {shape(INK, stroke)}
    </g>
  );
}

/** The same marks, drawn into the picture that goes to Claude. */
function paint(g: CanvasRenderingContext2D, m: Mark, stroke: number) {
  const a = m.pts[0]!;
  const b = m.pts[m.pts.length - 1]!;
  const trace = () => {
    g.beginPath();
    if (m.tool === "box") {
      const x = Math.min(a[0], b[0]);
      const y = Math.min(a[1], b[1]);
      g.roundRect(x, y, Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]), stroke);
    } else if (m.tool === "arrow") {
      g.moveTo(a[0], a[1]);
      g.lineTo(b[0], b[1]);
      const head = arrowHead(a, b, stroke * 4.5);
      g.moveTo(head[0]![0], head[0]![1]);
      for (const p of head.slice(1)) g.lineTo(p[0], p[1]);
    } else {
      g.moveTo(a[0], a[1]);
      for (const p of m.pts.slice(1)) g.lineTo(p[0], p[1]);
    }
  };
  g.lineCap = "round";
  g.lineJoin = "round";
  trace();
  g.strokeStyle = HALO;
  g.lineWidth = stroke + Math.max(3, stroke * 0.6);
  g.stroke();
  trace();
  g.strokeStyle = INK;
  g.lineWidth = stroke;
  g.stroke();
}
