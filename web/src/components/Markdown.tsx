import { lazy, memo, Suspense } from "react";
import { splitBlocks } from "../markdownBlocks";

const load = () => import("./MarkdownRenderer");
const Renderer = lazy(load);

// Fetch the renderer as soon as the page is idle, so the first message rarely waits for it.
const idle = window.requestIdleCallback ?? ((fn: () => void) => window.setTimeout(fn, 1200));
idle(() => void load());

// Until the renderer has loaded (a moment, on the first message only), show the text as it is.
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      <Suspense fallback={<p className="md-plain">{text}</p>}>
        <Renderer text={text} />
      </Suspense>
    </div>
  );
});

/**
 * A reply as it streams in. Finished blocks (paragraphs, lists, code blocks with their closing
 * fence) are parsed once and kept; only the block still being written is parsed again as text
 * arrives, and its code is coloured only once its fence closes. The finished reply is drawn
 * with `Markdown` as a whole, so any difference while streaming lasts only until it ends.
 */
export const StreamingMarkdown = memo(function StreamingMarkdown({ text }: { text: string }) {
  const { done, open, openFence } = splitBlocks(text);
  return (
    <div className="md">
      {done.map((block, i) => (
        <MarkdownBlock key={i} text={block} />
      ))}
      {open && <MarkdownBlock key={done.length} text={open} plain={openFence} />}
    </div>
  );
});

const MarkdownBlock = memo(function MarkdownBlock({ text, plain }: { text: string; plain?: boolean }) {
  return (
    <Suspense fallback={<p className="md-plain">{text}</p>}>
      <Renderer text={text} plain={plain} />
    </Suspense>
  );
});
