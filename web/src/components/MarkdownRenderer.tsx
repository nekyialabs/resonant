import { Children, isValidElement, useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Copy, ImageIcon } from "lucide-react";
import ReactMarkdown, { type Options } from "react-markdown";
import remarkGfm from "remark-gfm";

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

/** Where a Markdown picture would be fetched from, when that is somewhere other than Clod itself. */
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

const components: Options["components"] = {
  img: ({ src, alt }) => <MdImage src={typeof src === "string" ? src : undefined} alt={alt} />,
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer noopener">
      {children}
    </a>
  ),
};

// Raw HTML in a message is shown as text, never rendered (react-markdown's default).
// `plain`: leave code uncoloured (a code block still being streamed in).
export default function MarkdownRenderer({ text, plain }: { text: string; plain?: boolean }) {
  const [plugins, setPlugins] = useState<Plugins | null>(highlight);
  const hasCode = !plain && (text.includes("```") || text.includes("~~~") || /(^|\n)( {4}|\t)\S/.test(text));
  useEffect(() => {
    if (plugins || !hasCode) return;
    let live = true;
    loadHighlight().then((p) => live && setPlugins(p));
    return () => {
      live = false;
    };
  }, [plugins, hasCode]);
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={hasCode ? (plugins ?? undefined) : undefined} components={components}>
      {text}
    </ReactMarkdown>
  );
}
