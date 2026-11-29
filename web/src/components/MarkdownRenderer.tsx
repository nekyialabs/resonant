import { Children, createContext, isValidElement, lazy, Suspense, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Copy, ImageIcon } from "lucide-react";
import ReactMarkdown, { type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import { codeSpanFile, linkFile } from "../filePaths";
import { mayHaveMath, normaliseMath } from "../markdownMath";
import { FileChip } from "./FileLink";

// Diagrams load only when a reply has one.
const Diagram = lazy(() => import("./Diagram").then((m) => ({ default: m.Diagram })));

// The real Markdown renderer, loaded on first use so the page itself starts small.
// Code colouring (highlight.js, the biggest library here) loads after that, once, and the
// messages pick it up when it arrives.

type Plugins = NonNullable<Options["rehypePlugins"]>;
let highlight: Plugins | null = null;
let loading: Promise<Plugins> | null = null;
function loadHighlight() {
  loading ??= import("rehype-highlight").then((m) => {
    // rehype-highlight sets up all of its ~35 languages each time a message is parsed; set them up
    // once and share the result, since the settings never change.
    let shared: ReturnType<typeof m.default> | null = null;
    const once = () => (shared ??= m.default({ detect: true }));
    return (highlight = [once]);
  });
  return loading;
}

// Maths: remark-math and KaTeX, loaded the first time a message has a formula.
type MathPlugins = { remark: NonNullable<Options["remarkPlugins"]>; rehype: Plugins; exportRehype: Plugins };
let math: MathPlugins | null = null;
let mathLoading: Promise<MathPlugins> | null = null;
function loadMath() {
  mathLoading ??= import("./mathPlugins").then(
    (m) =>
      (math = {
        remark: m.remarkPlugins as unknown as MathPlugins["remark"],
        rehype: m.rehypePlugins as unknown as Plugins,
        exportRehype: m.exportRehypePlugins as unknown as Plugins,
      }),
  );
  return mathLoading;
}

/**
 * Drawing a reply for an exported page (exportFile.tsx): diagrams come in already drawn, keyed
 * by their source, and maths is MathML, which needs no styles or fonts.
 */
export const ExportRender = createContext<{ diagrams: Map<string, string> } | null>(null);

/** Load what these texts need (code colouring, maths) before drawing them all at once. */
export async function preload(texts: string[]): Promise<void> {
  const code = texts.some((t) => t.includes("```") || t.includes("~~~") || /(^|\n)( {4}|\t)\S/.test(t));
  await Promise.all([code ? loadHighlight() : null, texts.some(mayHaveMath) ? loadMath() : null]);
}

/** The text inside a hast node (a code block's source). */
type HastNode = { type: string; value?: string; children?: HastNode[] };
function hastText(node: HastNode | undefined): string {
  if (!node) return "";
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(hastText).join("");
}

// A code block gets a header with its language and a Copy button (polish #16).
function CodeBlock({ children }: { children?: ReactNode }) {
  const pre = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  const first = Children.toArray(children)[0];
  const cls = isValidElement<{ className?: string }>(first) ? (first.props.className ?? "") : "";
  const lang = /language-([\w+#.-]+)/.exec(cls)?.[1];
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(pre.current?.innerText.replace(/\n$/, "") ?? "");
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      /* no clipboard (an http page): the text can still be selected */
    }
  };
  return (
    <div className="code-block">
      <div className="code-head">
        <span className="code-lang">{lang ?? "code"}</span>
        <button type="button" className={`code-copy ${copied ? "done" : ""}`} onClick={copy} aria-label={copied ? "Copied" : "Copy code"}>
          {copied ? <Check size={13} strokeWidth={2} aria-hidden="true" /> : <Copy size={13} strokeWidth={1.75} aria-hidden="true" />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre ref={pre}>{children}</pre>
    </div>
  );
}

/** Where a Markdown picture would be fetched from, when that is somewhere other than Resonant itself. */
export function remoteHost(src: string | undefined): string | null {
  if (!src) return null;
  try {
    const url = new URL(src, window.location.href);
    if (url.protocol === "data:" || url.protocol === "blob:") return null;
    if (url.origin === window.location.origin) return null;
    return url.host || url.protocol;
  } catch {
    return null;
  }
}

// A picture in a reply that lives on another site waits for a tap. Loading it on its own would tell
// that site you read the reply (and anything written into its address), so text the agent copied from
// a web page or a file can't use it to send things out of the chat.
function MdImage({ src, alt }: { src?: string; alt?: string }) {
  const [shown, setShown] = useState(false);
  const host = remoteHost(src);
  if (!src) return null;
  if (!host || shown) return <img src={src} alt={alt ?? ""} loading="lazy" decoding="async" referrerPolicy="no-referrer" />;
  return (
    <button type="button" className="md-img-wait" onClick={() => setShown(true)} title={src}>
      <ImageIcon size={14} strokeWidth={1.75} aria-hidden="true" />
      <span className="md-img-alt">{alt || "Picture"}</span>
      <span className="md-img-host">Load from {host}</span>
    </button>
  );
}

function components(plain: boolean): Options["components"] {
  return {
    img: ({ src, alt }) => <MdImage src={typeof src === "string" ? src : undefined} alt={alt} />,
    pre: function Pre({ children, node }) {
      const exporting = useContext(ExportRender);
      // A finished ```mermaid block is drawn as a diagram; one still being written stays code.
      const code = node?.children[0];
      const cls = code && code.type === "element" ? String((code.properties?.className as string[] | undefined)?.join(" ") ?? "") : "";
      if (!plain && /\blanguage-mermaid\b/.test(cls)) {
        const source = hastText(code as HastNode);
        const drawn = exporting?.diagrams.get(source.trim());
        if (drawn) return <div className="diagram" role="img" aria-label="Diagram" dangerouslySetInnerHTML={{ __html: drawn }} />;
        return (
          <Suspense fallback={<CodeBlock>{children}</CodeBlock>}>
            <Diagram source={source} />
          </Suspense>
        );
      }
      return <CodeBlock>{children}</CodeBlock>;
    },
    // A code span that is just a file path opens the file. Block code always ends in a newline.
    code: ({ children, className, node }) => {
      // Only a short span with no language can be a path; code blocks skip the check.
      const text = className ? "" : typeof children === "string" ? children : hastText(node as HastNode | undefined);
      const file = text && text.length <= 400 && !text.includes("\n") ? codeSpanFile(text) : null;
      if (file) return <FileChip file={file} />;
      return <code className={className}>{children}</code>;
    },
    a: ({ href, children }) => {
      const file = linkFile(href);
      if (file) return <FileChip file={file}>{children}</FileChip>;
      return (
        <a href={href} target="_blank" rel="noreferrer noopener">
          {children}
        </a>
      );
    },
  };
}
const shown = components(false);
const plainShown = components(true);

// Raw HTML in a message is shown as text, never rendered (react-markdown's default).
// `plain`: leave code uncoloured (a code block still being streamed in).
export default function MarkdownRenderer({ text, plain }: { text: string; plain?: boolean }) {
  const [plugins, setPlugins] = useState<Plugins | null>(highlight);
  const [mathPlugins, setMath] = useState<MathPlugins | null>(math);
  const hasCode = !plain && (text.includes("```") || text.includes("~~~") || /(^|\n)( {4}|\t)\S/.test(text));
  const hasMath = !plain && mayHaveMath(text);
  useEffect(() => {
    if (plugins || !hasCode) return;
    let live = true;
    loadHighlight().then((p) => live && setPlugins(p));
    return () => {
      live = false;
    };
  }, [plugins, hasCode]);
  useEffect(() => {
    if (mathPlugins || !hasMath) return;
    let live = true;
    loadMath().then((m) => live && setMath(m));
    return () => {
      live = false;
    };
  }, [mathPlugins, hasMath]);
  const exporting = useContext(ExportRender) !== null;
  const withMath = hasMath && mathPlugins;
  const rehype: Plugins = [...(withMath ? (exporting ? mathPlugins.exportRehype : mathPlugins.rehype) : []), ...(hasCode && plugins ? plugins : [])];
  return (
    <ReactMarkdown
      remarkPlugins={withMath ? [remarkGfm, ...mathPlugins.remark] : [remarkGfm]}
      rehypePlugins={rehype.length ? rehype : undefined}
      components={plain ? plainShown : shown}
    >
      {withMath ? normaliseMath(text) : text}
    </ReactMarkdown>
  );
}
