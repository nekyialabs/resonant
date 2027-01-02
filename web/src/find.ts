import { EDIT_TOOLS, toBlocks, toolSummary, type Item, type ToolCalls, type ToolItem } from "./transcript";

// Find in this conversation (Ctrl+F). The browser's own find only sees what's drawn, so it
// misses a turn's folded work and a row's folded output. This searches the transcript itself,
// as the conversation shows it, and says which folded group and row each match sits in, so the
// page can unfold just that one. Matches are counted here; the page then marks them in the text.

/** One searchable thing in the conversation: a message, a thought, a tool row. */
export interface FindEntry {
  /** The item's key, which its element carries as data-find-key. */
  key: string;
  /** The folded work group it sits in, if any. */
  group: string | null;
  /** What it shows: the part always in view (a row's label), then what opening it shows. */
  head: string;
  body: string;
}

/** One match: which entry, and whether the row must open to show it. */
export interface FindMatch {
  entry: FindEntry;
  /** Its place among this entry's matches, in reading order. */
  nth: number;
  /** In the folded part of a row (thought, tool output): the row opens. */
  inBody: boolean;
}

/** Long outputs are clipped where they're shown; search the same stretch. */
const CLIP = 6000;

/** Markdown as it reads: no stars, backticks, link targets or heading marks. */
export function plainMarkdown(text: string): string {
  return text
    .replace(/^```[^\n]*$/gm, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]{0,3}(#{1,6}|>)[ \t]?/gm, "")
    .replace(/(\*\*|__|~~)(?=\S)([\s\S]*?\S)\1/g, "$2")
    .replace(/(^|[^\w*])[*_](?=\S)([^*_\n]*?\S)[*_](?![\w*])/g, "$1$2")
    .replace(/`+([^`\n]+)`+/g, "$1");
}

function clip(text: string, n = CLIP) {
  return text.length > n ? text.slice(0, n) : text;
}

/** What a tool row shows when it's opened (ToolRow's ToolBody), roughly. */
function toolBody(tool: ToolItem): string {
  const r = tool.result;
  const input = tool.input;
  if (r?.blocked) return typeof input.command === "string" ? input.command : JSON.stringify(input, null, 2);
  if (EDIT_TOOLS.has(tool.name)) {
    const parts = [input.old_string, input.new_string, input.content, input.new_source];
    for (const e of Array.isArray(input.edits) ? (input.edits as Record<string, unknown>[]) : []) parts.push(e.old_string, e.new_string);
    return parts.filter((p): p is string => typeof p === "string").join("\n");
  }
  if (tool.name === "Bash" || tool.name === "PowerShell") return [String(input.command ?? ""), r?.text.split("\n").slice(-200).join("\n") ?? ""].join("\n");
  if (tool.name === "Read") return r ? clip(r.text) : "";
  if (tool.name === "Agent" || tool.name === "Task") return [typeof input.prompt === "string" ? input.prompt : "", r && !r.isError ? clip(r.text) : ""].join("\n");
  return [JSON.stringify(input, null, 2), r ? clip(r.text) : ""].join("\n");
}

function entryFor(item: Item, group: string | null, cwd: string | null): FindEntry | null {
  switch (item.kind) {
    case "user":
      return { key: item.key, group, head: [item.text, ...(item.files ?? []), ...(item.gifs ?? []).map((g) => g.title)].join("\n"), body: "" };
    case "assistant":
      return { key: item.key, group, head: plainMarkdown(item.text), body: "" };
    case "thinking":
      // The row shows its first line; opened, the whole thought (that line again included).
      return { key: item.key, group, head: (item.text.trim().split("\n").find((l) => l.trim()) ?? "").replace(/[*_`#]/g, ""), body: item.text };
    case "tool": {
      if (item.name === "Agent" || item.name === "Task") return { key: item.key, group, head: String(item.input.description ?? ""), body: toolBody(item) };
      // The row's label: its verb ("Ran", "Read") is left out, as the page leaves it out (.w-verb).
      return { key: item.key, group, head: toolSummary(item.name, item.input, cwd), body: toolBody(item) };
    }
    case "notice":
    case "result":
      return { key: item.key, group, head: item.text, body: "" };
    default:
      return null;
  }
}

/** Everything the conversation shows that can be searched, in reading order. */
export function findEntries(items: Item[], opts: { busy: boolean; hideThinking?: boolean; toolCalls?: ToolCalls; cwd: string | null }): FindEntry[] {
  const out: FindEntry[] = [];
  const add = (item: Item, group: string | null) => {
    const e = entryFor(item, group, opts.cwd);
    if (e) out.push(e);
  };
  for (const b of toBlocks(items, opts.busy, { hideThinking: opts.hideThinking, toolCalls: opts.toolCalls })) {
    if (b.kind === "work") for (const i of b.items) add(i, b.live ? null : b.key);
    else add(b.item, null);
  }
  return out;
}

/** Lower case, one character for one, so offsets in the lowered text match the original. */
export function fold(text: string): string {
  const lower = text.toLowerCase();
  if (lower.length === text.length) return lower;
  let out = "";
  for (const c of text) {
    const l = c.toLowerCase();
    out += l.length === c.length ? l : c;
  }
  return out;
}

/** How many times `q` (already folded) appears in `text`, not overlapping. */
export function countIn(text: string, q: string): number {
  if (!q) return 0;
  const t = fold(text);
  let n = 0;
  for (let at = t.indexOf(q); at !== -1; at = t.indexOf(q, at + q.length)) n++;
  return n;
}

/** Every match of `query` in the entries, in reading order. Case doesn't matter. */
export function findMatches(entries: FindEntry[], query: string): FindMatch[] {
  const q = fold(query.trim());
  if (!q) return [];
  const out: FindMatch[] = [];
  for (const entry of entries) {
    const inHead = countIn(entry.head, q);
    const inBody = countIn(entry.body, q);
    for (let i = 0; i < inHead; i++) out.push({ entry, nth: i, inBody: false });
    for (let i = 0; i < inBody; i++) out.push({ entry, nth: inHead + i, inBody: true });
  }
  return out;
}

// ---- Marking matches on the page ----

/** Parts of a message that aren't its words: its buttons row, screen-reader extras, icons. */
const SKIP = ".w-verb, .msg-tools, .sr-only, [aria-hidden='true'], .reaction-chips, .reply-quote, .chev, .w-time, .w-out";

/** Ranges of `q` (folded) in an element's own text, leaving out nested entries and controls. */
export function rangesIn(el: Element, q: string): Range[] {
  if (!q) return [];
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode(node) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const e = node as Element;
        if (e !== el && (e.hasAttribute("data-find-key") || e.matches(SKIP))) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_SKIP;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
  // One string for the element, so a match across bold or a link is found too.
  let text = "";
  const starts: number[] = [];
  for (const n of nodes) {
    starts.push(text.length);
    text += n.data;
  }
  const t = fold(text);
  const out: Range[] = [];
  const at = (offset: number, end: boolean) => {
    // The text node holding this offset (for an end, the one it closes).
    let i = 0;
    while (i + 1 < nodes.length && (end ? starts[i + 1] < offset : starts[i + 1] <= offset)) i++;
    return { node: nodes[i], offset: offset - starts[i] };
  };
  for (let i = t.indexOf(q); i !== -1; i = t.indexOf(q, i + q.length)) {
    const a = at(i, false);
    const b = at(i + q.length, true);
    const r = document.createRange();
    r.setStart(a.node, a.offset);
    r.setEnd(b.node, b.offset);
    out.push(r);
  }
  return out;
}

/** The CSS Custom Highlight API: marks text without touching the page. Missing on older browsers. */
export function canHighlight(): boolean {
  return typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight !== "undefined";
}

export function setHighlights(all: Range[], current: Range | null) {
  if (!canHighlight()) return;
  CSS.highlights.set("clod-find", new Highlight(...all));
  if (current) CSS.highlights.set("clod-find-current", new Highlight(current));
  else CSS.highlights.delete("clod-find-current");
}

export function clearHighlights() {
  if (!canHighlight()) return;
  CSS.highlights.delete("clod-find");
  CSS.highlights.delete("clod-find-current");
}
