import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";

// Claude Code's own Artifact tool: pages published to claude.ai (claude.ai/artifact/<id>).
//
// Claude Code has it built in, but switches it off when an app runs it through the Agent SDK,
// unless CLAUDE_CODE_ARTIFACT=1 is set. Resonant sets that for its sessions when Settings › General
// › "claude.ai artifacts" is on (runner.ts sessionEnv).
//
// claude.ai won't let its artifact pages load inside another site (frame-ancestors 'self'), so
// Resonant shows its own copy: the file Claude published, or the page Claude read back. The copy is
// taken the moment the tool answers (runner.ts), because Claude may change the file again later
// in the turn, and copied into the library at turn end (library.ts) like a kept artifact, with
// a link to the live page on claude.ai.

export const CLAUDE_ARTIFACT_TOOL = "Artifact";

/** The env var that turns the tool on under the Agent SDK. */
export const ARTIFACT_ENV = "CLAUDE_CODE_ARTIFACT";

const MAX_CONTENT = 500_000;
const URL_RE = /https:\/\/claude\.ai\/(?:code\/)?artifact\/([A-Za-z0-9_-]{6,80})/;
// A local page the result names, such as the saved file a read leaves: Windows or POSIX, ending .html/.md/.svg.
// Spaces are allowed (a Windows user folder can have one); the path ends at the first page extension.
const SAVED_RE = /(?<=^|[\s"'`(])((?:[A-Za-z]:[\\/]|\/(?!\/))[^"'`<>|*?\r\n]+?\.(?:html?|md|markdown|svg))(?=[\s"'`).,;:]|$)/gim;

export interface ClaudeArtifactCall {
  action: "publish" | "read";
  /** The live page on claude.ai. */
  url: string;
  /** The artifact's id in its claude.ai link. */
  key: string;
  /** The local file that holds the page, if there is one. */
  file: string | null;
}

/** An artifact's id in Resonant's library: one per claude.ai artifact, so publishes and reads become versions. */
export const libraryId = (key: string): string => `claude-${key.toLowerCase().replace(/[^a-z0-9-]/g, "-")}`.slice(0, 80);

/** Reads one Artifact tool call and its answer. Null for calls that don't make or fetch a page (list, delete, assets…). */
export function readCall(input: Record<string, unknown>, result: string): ClaudeArtifactCall | null {
  const action = typeof input.action === "string" ? input.action : "publish";
  const found = (typeof input.url === "string" && URL_RE.exec(input.url)) || URL_RE.exec(result);
  if (!found) return null;
  const url = `https://claude.ai/artifact/${found[1]}`;
  if (action === "publish") {
    if (input.asset === true || typeof input.file_path !== "string" || !pageFile(input.file_path)) return null;
    return { action, url, key: found[1], file: input.file_path };
  }
  if (action === "read") {
    // A read with path(s) fetches one of the artifact's other files, not the page.
    if (input.path !== undefined || input.paths !== undefined || input.type_url !== undefined) return null;
    return { action, url, key: found[1], file: savedFile(result) };
  }
  return null;
}

const pageFile = (file: string) => /\.(html?|md|markdown|svg)$/i.test(file);

/** The saved file a read's answer names, if it names one. */
export function savedFile(result: string): string | null {
  for (const m of result.matchAll(SAVED_RE)) if (path.isAbsolute(m[1]) || /^[A-Za-z]:[\\/]/.test(m[1])) return m[1];
  return null;
}

/** The page itself when a read answers with its HTML instead of naming a file. */
export function inlineHtml(result: string): string | null {
  const at = result.search(/<!doctype html|<html[\s>]/i);
  if (at < 0) return null;
  const end = result.search(/<\/html>/i);
  return result.slice(at, end > at ? end + "</html>".length : undefined);
}

export type PageType = "html" | "markdown" | "svg";
export const pageType = (file: string | null): PageType =>
  file && /\.(md|markdown)$/i.test(file) ? "markdown" : file && /\.svg$/i.test(file) ? "svg" : "html";

/** The page's <title>, or the first heading of a markdown page. */
export function pageTitle(content: string, type: PageType): string | null {
  const raw = type === "markdown" ? /^\s{0,3}#\s+(.+)$/m.exec(content)?.[1] : /<title[^>]*>([^<]*)<\/title>/i.exec(content)?.[1];
  const t = raw
    ?.replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  return t ? t.slice(0, 120) : null;
}

export interface Snapshot {
  url: string;
  key: string;
  action: "publish" | "read";
  type: PageType;
  title: string | null;
  content: string;
  at: number;
}

const snapDir = () => path.join(config.dataDir, "library", "claude-ai");
const TOOL_ID = /^[A-Za-z0-9_-]{1,120}$/;
const snapFile = (toolId: string) => path.join(snapDir(), `${toolId}.json`);

/** Takes the page from one call, from its file or its answer. Null when there's nothing to show. */
export async function takePage(call: ClaudeArtifactCall, result: string, cwd: string | null): Promise<Omit<Snapshot, "at"> | null> {
  let content: string | null = null;
  let type: PageType = "html";
  if (call.file) {
    const file = path.isAbsolute(call.file) || !cwd ? call.file : path.resolve(cwd, call.file);
    try {
      const st = await fs.promises.stat(file);
      if (st.isFile() && st.size <= MAX_CONTENT * 4) content = (await fs.promises.readFile(file, "utf8")).slice(0, MAX_CONTENT);
      type = pageType(file);
    } catch {
      content = null;
    }
  }
  if (content === null && call.action === "read") content = inlineHtml(result);
  if (!content?.trim()) return null;
  return { url: call.url, key: call.key, action: call.action, type, title: pageTitle(content, type), content };
}

/** Keeps a call's page as it is now, so a later change to the file doesn't change this version. */
export async function snapshot(toolId: string, input: Record<string, unknown>, result: string, cwd: string | null): Promise<void> {
  if (!TOOL_ID.test(toolId)) return;
  const call = readCall(input, result);
  if (!call) return;
  const page = await takePage(call, result, cwd);
  if (!page) return;
  await fs.promises.mkdir(snapDir(), { recursive: true });
  await fs.promises.writeFile(snapFile(toolId), JSON.stringify({ ...page, at: Date.now() } satisfies Snapshot));
}

export async function readSnapshot(toolId: string): Promise<Snapshot | null> {
  if (!TOOL_ID.test(toolId)) return null;
  try {
    return JSON.parse(await fs.promises.readFile(snapFile(toolId), "utf8")) as Snapshot;
  } catch {
    return null;
  }
}

/** The text of a tool result's content, however it came. */
export function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((c: { type?: string; text?: string }) => (c?.type === "text" ? c.text ?? "" : "")).join("\n");
  return "";
}
