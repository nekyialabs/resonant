import { renderToStaticMarkup } from "react-dom/server";
import type { MachineApi } from "./api";
import { Transcript } from "./transcript";
import { verbFor } from "./components/ToolRow";
import MarkdownRenderer, { ExportRender, preload } from "./components/MarkdownRenderer";
import { exportName, exportParts, stamp, toMarkdown, type ExportMeta } from "./exportSession";

// Export a conversation (loaded only when you ask): every message, read again from the
// saved history, as a Markdown file or as one web page that needs nothing else to open.

export type ExportFormat = "md" | "html";

interface Options {
  api: MachineApi;
  sessionId: string;
  title: string;
  cwd: string | null;
  agent: string;
  format: ExportFormat;
}

export async function exportConversation({ api, sessionId, title, cwd, agent, format }: Options): Promise<string> {
  const h = await api.history(sessionId, "all");
  const t = new Transcript();
  for (const m of h.messages) t.add(m, false);
  for (const m of h.subagents ?? []) t.add(m, false);
  const meta: ExportMeta = { title, cwd: cwd ?? h.info?.cwd ?? null, agent, verb: (name) => verbFor(name, false), at: new Date() };
  const name = exportName(title, format);
  if (format === "md") download(name, toMarkdown(t.items, meta), "text/markdown");
  else download(name, await toHtml(t, meta), "text/html");
  return name;
}

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.rel = "noopener";
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Mermaid blocks drawn ahead, since the page is made in one go. */
async function drawDiagrams(texts: string[]): Promise<Map<string, string>> {
  const sources = new Set<string>();
  for (const text of texts)
    for (const m of text.matchAll(/(^|\n) {0,3}(`{3,}|~{3,})\s*mermaid[^\n]*\n([\s\S]*?)\n {0,3}\2[ \t]*(?=\n|$)/g)) sources.add(m[3].trim());
  const out = new Map<string, string>();
  if (!sources.size) return out;
  const [pele, { default: DOMPurify }] = await Promise.all([import("pele/lazy"), import("dompurify")]);
  const purify = DOMPurify(window);
  for (const source of sources) {
    try {
      const { svg } = await pele.renderAsync(source, { links: false, images: false });
      out.set(
        source,
        purify.sanitize(svg, {
          USE_PROFILES: { svg: true, svgFilters: true },
          FORBID_TAGS: ["a", "image", "foreignObject", "script"],
          FORBID_ATTR: ["href", "xlink:href", "src", "srcset"],
        }),
      );
    } catch {
      /* stays as its source, in a code block */
    }
  }
  return out;
}

async function toHtml(t: Transcript, meta: ExportMeta): Promise<string> {
  const parts = exportParts(t.items, meta);
  const replies = parts.flatMap((p) => (p.kind === "reply" ? [p.text] : []));
  const [diagrams] = await Promise.all([drawDiagrams(replies), preload(replies)]);
  const md = (text: string) =>
    renderToStaticMarkup(
      <ExportRender.Provider value={{ diagrams }}>
        <MarkdownRenderer text={text} />
      </ExportRender.Provider>,
    );
  const body: string[] = [];
  for (const p of parts) {
    if (p.kind === "you") {
      const files = p.files.map((f) => `<li>${esc(f.split(/[\\/]/).pop() || f)}</li>`).join("");
      const pics = p.pictures
        .filter((src) => src.startsWith("data:image/"))
        .map((src) => `<img src="${esc(src)}" alt="Picture you sent">`)
        .join("");
      body.push(
        `<section class="you"><p class="who">You${p.at ? ` · <time>${esc(stamp(p.at))}</time>` : ""}</p>${pics ? `<div class="pics">${pics}</div>` : ""}${
          p.text.trim() ? `<div class="bubble">${esc(p.text.trim())}</div>` : ""
        }${files ? `<ul class="files" aria-label="Files you sent">${files}</ul>` : ""}</section>`,
      );
    } else if (p.kind === "wake") {
      body.push(`<section class="wake"><p class="who">${esc(p.title)}${p.at ? ` · <time>${esc(stamp(p.at))}</time>` : ""}</p>${p.text.trim() ? `<div class="bubble">${esc(p.text.trim())}</div>` : ""}</section>`);
    } else if (p.kind === "reply") {
      body.push(
        `<section class="reply"><p class="who">${esc(meta.agent)}${p.at ? ` · <time>${esc(stamp(p.at))}</time>` : ""}</p><div class="md">${md(p.text)}</div></section>`,
      );
    } else if (p.kind === "steps") {
      const n = p.steps.length;
      const rows = p.steps
        .map(
          (s) =>
            `<li${s.failed ? ' class="failed"' : ""}><b>${esc(s.verb)}</b> ${s.what ? `<code>${esc(s.what)}</code>` : ""}${s.failed ? " <em>failed</em>" : ""}</li>`,
        )
        .join("");
      body.push(`<details class="steps"><summary>${n} ${n === 1 ? "step" : "steps"}</summary><ul>${rows}</ul></details>`);
    } else {
      body.push(`<p class="stopped">Stopped: ${esc(p.text)}</p>`);
    }
  }
  const about = [`Exported from Resonant on ${stamp(meta.at ?? new Date())}`, meta.cwd ? `<code>${esc(meta.cwd)}</code>` : ""].filter(Boolean).join(" · ");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="Resonant">
<title>${esc(meta.title)}</title>
<style>${PAGE_CSS}</style>
</head>
<body>
<main>
<header><h1>${esc(meta.title)}</h1><p class="about">${about}</p></header>
${body.join("\n")}
</main>
</body>
</html>
`;
}

// Hearth's colours, dark and light by the reader's own setting, with the fonts left to the
// reader's computer so the page stays one small file.
const PAGE_CSS = `
:root{color-scheme:dark;--bg:#0c0b09;--bg-2:#131210;--bg-3:#1a1815;--text:#e2dbd0;--text-2:#a09689;--text-3:#8a8175;--line:rgba(255,255,255,.08);--line-2:rgba(255,255,255,.14);--amber:#c9a87c;--amber-bright:#e3c49a;--lavender:#a893c0;--lavender-bright:#c4b5e3;--lavender-wash:rgba(168,147,192,.08);--lavender-line:rgba(168,147,192,.18);--add:#8fc79e;--failed:#e58a9b;--done:#7fc597;--ember:#e4936a;
--serif:Lora,Georgia,"Times New Roman",serif;--sans:Inter,-apple-system,"Segoe UI",system-ui,sans-serif;--mono:"JetBrains Mono",ui-monospace,"Cascadia Code",Consolas,monospace}
@media (prefers-color-scheme:light){:root{color-scheme:light;--bg:#f6f1e9;--bg-2:#efe8dd;--bg-3:#e8dfd1;--text:#2b241c;--text-2:#5e5245;--text-3:#6c6053;--line:rgba(60,40,20,.1);--line-2:rgba(60,40,20,.18);--amber:#8a6a3c;--amber-bright:#74572d;--lavender:#6b5a86;--lavender-bright:#574672;--lavender-wash:rgba(107,90,134,.08);--lavender-line:rgba(107,90,134,.22);--add:#2a6b42;--failed:#a8354f;--done:#2a6d43;--ember:#9d4a25}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:15px/1.6 var(--sans)}
main{max-width:46rem;margin:0 auto;padding:40px 16px 80px}
header{border-bottom:1px solid var(--line-2);padding-bottom:16px;margin-bottom:28px}
h1{font:500 26px/1.25 var(--serif);margin:0 0 6px}
.about{margin:0;color:var(--text-3);font-size:13px}
.about code{font:12px var(--mono)}
section{margin:0 0 22px}
.who{margin:0 0 6px;font-size:12px;color:var(--text-3)}
.you{display:flex;flex-direction:column;align-items:flex-end}
.bubble{max-width:85%;background:var(--lavender-wash);border:1px solid var(--lavender-line);border-radius:18px;padding:9px 14px;white-space:pre-wrap;word-break:break-word}
.pics{display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-end;margin-bottom:6px}
.pics img{max-width:220px;max-height:220px;border-radius:8px;border:1px solid var(--line)}
.files{list-style:none;margin:6px 0 0;padding:0;display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-end}
.files li{font:12px var(--mono);color:var(--text-2);border:1px solid var(--line-2);border-radius:6px;padding:2px 8px}
.reply .md{font:15.5px/1.7 var(--serif);word-break:break-word}
.wake{text-align:center}
.wake .bubble{max-width:none;text-align:left;background:var(--bg-2);border-color:var(--line);border-radius:10px;color:var(--text-2);font-size:14px}
.steps{margin:0 0 18px;color:var(--text-3);font-size:13px}
.steps summary{cursor:pointer;width:max-content}
.steps ul{list-style:none;margin:6px 0 0;padding:0 0 0 12px}
.steps li{margin:2px 0}
.steps b{font-weight:500;color:var(--text-2)}
.steps code{font:12px var(--mono)}
.steps .failed em{color:var(--failed);font-style:normal}
.stopped{color:var(--failed);font-size:13px}
.md>:first-child{margin-top:0}.md>:last-child{margin-bottom:0}
.md p,.md ul,.md ol,.md table,.md pre,.md blockquote{margin:0 0 .75em}
.md h1,.md h2,.md h3,.md h4{font-family:var(--serif);font-weight:500;margin:1.1em 0 .4em;line-height:1.3}
.md h1{font-size:1.35em}.md h2{font-size:1.2em}.md h3{font-size:1.05em}
.md a{color:var(--amber-bright)}
.md code{font:.8em var(--mono);background:var(--bg-3);color:var(--amber-bright);padding:1px 5px;border-radius:4px}
.md pre{background:var(--bg-2);border:1px solid var(--line);border-radius:8px;padding:12px 14px;overflow-x:auto}
.md pre code{background:none;padding:0;color:var(--text);font-size:12px;line-height:1.6}
.md .code-block{margin:0 0 .75em;border:1px solid var(--line);border-radius:8px;background:var(--bg-2);overflow:hidden}
.md .code-block pre{margin:0;border:0;border-radius:0;background:none}
.md .code-head{display:flex;align-items:center;height:28px;padding:0 12px;border-bottom:1px solid var(--line);font:11px var(--mono);color:var(--text-3)}
.md .code-copy{display:none}
.md blockquote{padding:8px 14px;border-radius:8px;background:var(--bg-2);color:var(--text-2)}
.md table{border-collapse:collapse;font:13px/1.5 var(--sans);display:block;max-width:100%;overflow-x:auto}
.md th,.md td{padding:6px 12px;border:1px solid var(--line);text-align:left}
.md th{background:var(--bg-2);font-weight:500;color:var(--text-3)}
.md img{max-width:100%}
.md math[display=block]{display:block;overflow-x:auto;margin:.6em 0 .9em}
.hljs-keyword,.hljs-selector-tag,.hljs-built_in,.hljs-type{color:var(--lavender-bright)}
.hljs-string,.hljs-attr,.hljs-template-tag{color:var(--add)}
.hljs-number,.hljs-literal,.hljs-symbol,.hljs-title,.hljs-section{color:var(--amber-bright)}
.hljs-comment,.hljs-quote{color:var(--text-3);font-style:italic}
.diagram{display:flex;justify-content:center;margin:0 0 .75em;padding:14px;border:1px solid var(--line);border-radius:8px;background:var(--bg-2);overflow-x:auto;
--pele-bg:transparent;--pele-fg:var(--text);--pele-muted:var(--text-2);--pele-line:var(--text-3);--pele-surface:var(--bg-3);--pele-surface-alt:var(--bg-2);--pele-border:var(--line-2);--pele-accent:var(--amber);--pele-critical:var(--failed);--pele-font:var(--sans);--pele-font-mono:var(--mono);--pele-radius:6px;
--pele-series-1:var(--amber);--pele-series-2:var(--lavender);--pele-series-3:var(--done);--pele-series-4:var(--ember);--pele-series-5:var(--failed);--pele-series-6:var(--amber-bright);--pele-series-7:var(--lavender-bright);--pele-series-8:var(--text-2)}
.diagram svg{max-width:100%;height:auto}
@media print{body{background:#fff;color:#000}.steps{display:none}}
`;
