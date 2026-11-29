import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";

// Maths in replies, loaded only when a message holds some ($x$, $$x$$, \(x\), \[x\] or a ```math
// block). KaTeX is MIT. Its fonts load from Resonant itself, and only the ones a formula uses.

export const remarkPlugins = [[remarkMath, { singleDollarTextMath: true }]] as const;

const options = {
  // A formula KaTeX can't read stays as its source, in red, rather than failing the message.
  throwOnError: false,
  errorColor: "var(--st-failed, #e58a9b)",
  // No \href, \url, \htmlClass or anything else that makes live HTML.
  trust: false,
  strict: "ignore",
  maxSize: 20,
  maxExpand: 1000,
} as const;

export const rehypePlugins = [[rehypeKatex, { ...options, output: "htmlAndMathml" }]] as const;
/** For an exported page: MathML only, which browsers draw without KaTeX's styles and fonts. */
export const exportRehypePlugins = [[rehypeKatex, { ...options, output: "mathml" }]] as const;
