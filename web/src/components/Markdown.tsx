import { lazy, memo, Suspense } from "react";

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
