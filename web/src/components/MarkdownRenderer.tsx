import { Children, isValidElement, useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import ReactMarkdown, { type Options } from "react-markdown";
import remarkGfm from "remark-gfm";

// The real Markdown renderer, loaded on first use so the page itself starts small.
// Code colouring (highlight.js, the biggest library here) loads after that, once, and the
// messages pick it up when it arrives.

type Plugins = NonNullable<Options["rehypePlugins"]>;
let highlight: Plugins | null = null;
let loading: Promise<Plugins> | null = null;
function loadHighlight() {
  loading ??= import("rehype-highlight").then((m) => (highlight = [[m.default, { detect: true, ignoreMissing: true }]]));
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

const components: Options["components"] = {
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer noopener">
      {children}
    </a>
  ),
};

// Raw HTML in a message is shown as text, never rendered (react-markdown's default).
export default function MarkdownRenderer({ text }: { text: string }) {
  const [plugins, setPlugins] = useState<Plugins | null>(highlight);
  const hasCode = text.includes("```") || /\n {4}\S/.test(text);
  useEffect(() => {
    if (plugins || !hasCode) return;
    let live = true;
    loadHighlight().then((p) => live && setPlugins(p));
    return () => {
      live = false;
    };
  }, [plugins, hasCode]);
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={plugins ?? undefined} components={components}>
      {text}
    </ReactMarkdown>
  );
}
