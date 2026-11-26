import { useEffect, useState } from "react";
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

const components: Options["components"] = {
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
