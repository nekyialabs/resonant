import { shortPath, toolSummary, type Item, type ToolItem, type WakeItem } from "./transcript";
import { gifLabel, gifOf } from "../../server/gif-ref";

/** What a wake line says: the routine's name, the task's summary, the command, or "Wren woke up". */
export function wakeTitle(item: WakeItem, agent = "Claude"): string {
  if (item.source === "routine") return [item.name || "A routine", item.why].filter(Boolean).join(" · ");
  if (item.source === "task") return item.name || "A background task finished";
  if (item.source === "command") return item.name || "A command";
  return `${agent} woke up`;
}

// A conversation as one document, for keeping or passing on: your messages, the replies, and
// one line per step Claude took (commands it ran, files it edited). Thinking stays out, and a
// subagent's own steps stay under its one line. The web page is built from these same parts.

export interface ExportMeta {
  title: string;
  cwd: string | null;
  /** What Claude is called on that machine. */
  agent: string;
  /** "Ran", "Edited"… for a tool's name. */
  verb: (tool: string) => string;
  /** When the export was made. */
  at?: Date;
}

export type Part =
  | { kind: "you"; text: string; at?: number; files: string[]; pictures: string[] }
  | { kind: "reply"; text: string; at?: number }
  /** A turn nobody typed here: a routine's run, a wake-up, a task's notice. */
  | { kind: "wake"; title: string; text: string; at?: number }
  | { kind: "steps"; steps: { verb: string; what: string; failed: boolean }[] }
  | { kind: "failed"; text: string };

/** The conversation in order, folded into what an export shows. */
export function exportParts(items: Item[], meta: Pick<ExportMeta, "cwd" | "verb"> & { agent?: string }): Part[] {
  const parts: Part[] = [];
  let steps: Extract<Part, { kind: "steps" }> | null = null;
  const step = (t: ToolItem) => {
    if (!steps) parts.push((steps = { kind: "steps", steps: [] }));
    steps.steps.push({ verb: meta.verb(t.name), what: gifOf(t)?.title ?? toolSummary(t.name, t.input, meta.cwd), failed: Boolean(t.result?.isError) });
  };
  for (const item of items) {
    if (item.kind === "tool") {
      step(item);
      continue;
    }
    if (item.kind === "user") {
      steps = null;
      if (!item.text.trim() && !item.files?.length && !item.images.length && !item.gifs?.length) continue;
      parts.push({ kind: "you", text: item.text, at: item.at, files: [...(item.files ?? []), ...(item.gifs ?? []).map((g) => gifLabel(g).replace(/[\\/]+/g, " "))], pictures: item.images });
    } else if (item.kind === "wake") {
      steps = null;
      parts.push({ kind: "wake", title: wakeTitle(item, meta.agent), text: item.prompt ?? "", at: item.at });
    } else if (item.kind === "assistant") {
      steps = null;
      if (item.text.trim()) parts.push({ kind: "reply", text: item.text, at: item.at });
    } else if (item.kind === "result" && !item.ok) {
      steps = null;
      parts.push({ kind: "failed", text: item.text });
    }
  }
  return parts;
}

const pad = (n: number) => String(n).padStart(2, "0");
/** "27 Nov 2026, 14:02" in the reader's own time zone. */
export function stamp(ms: number | Date): string {
  const d = new Date(ms);
  const month = d.toLocaleString("en-GB", { month: "short" });
  return `${d.getDate()} ${month} ${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** A code span that holds any backticks in the text. */
export function codeSpan(text: string): string {
  const runs = text.match(/`+/g) ?? [];
  const fence = "`".repeat(Math.max(0, ...runs.map((r) => r.length)) + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

/** The whole conversation as Markdown. */
export function toMarkdown(items: Item[], meta: ExportMeta): string {
  const parts = exportParts(items, meta);
  const out: string[] = [`# ${meta.title.replace(/\n/g, " ")}`, ""];
  const about = [`Exported from Resonant on ${stamp(meta.at ?? new Date())}`];
  if (meta.cwd) about.push(`folder ${codeSpan(meta.cwd)}`);
  out.push(about.join(" · "), "", "---", "");
  for (const p of parts) {
    if (p.kind === "you") {
      out.push(`### You${p.at ? ` · ${stamp(p.at)}` : ""}`, "");
      if (p.text.trim()) out.push(p.text.trim(), "");
      const extra = [
        ...p.files.map((f) => codeSpan(shortPath(f, meta.cwd))),
        ...(p.pictures.length ? [`${p.pictures.length} ${p.pictures.length === 1 ? "picture" : "pictures"}`] : []),
      ];
      if (extra.length) out.push(`*Attached: ${extra.join(", ")}*`, "");
    } else if (p.kind === "wake") {
      out.push(`### ${p.title}${p.at ? ` · ${stamp(p.at)}` : ""}`, "");
      if (p.text.trim()) out.push(p.text.trim().split("\n").map((l) => `> ${l}`.trimEnd()).join("\n"), "");
    } else if (p.kind === "reply") {
      out.push(`### ${meta.agent}${p.at ? ` · ${stamp(p.at)}` : ""}`, "", p.text.trim(), "");
    } else if (p.kind === "steps") {
      for (const s of p.steps) out.push(`> ${s.verb}${s.what ? ` ${codeSpan(s.what)}` : ""}${s.failed ? " (failed)" : ""}  `);
      out.push("");
    } else {
      out.push(`> **Stopped:** ${p.text}`, "");
    }
  }
  return (
    out
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trimEnd() + "\n"
  );
}

/** A file name from the title: "Fix the login page.md". */
export function exportName(title: string, ext: "md" | "html"): string {
  const base =
    title
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80) || "Conversation";
  return `${base}.${ext}`;
}
