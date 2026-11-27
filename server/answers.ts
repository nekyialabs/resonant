import type { PermissionResult, PermissionUpdate, PermissionUpdateDestination } from "@anthropic-ai/claude-agent-sdk";
import type { AlwaysOffer, AlwaysScope, PermissionMode, PermissionRequest, UserQuestion } from "./protocol.js";

// How the person answers Claude: a plain Allow or Deny, "Allow always" built from the rules
// Claude Code suggests, "Deny and say why", and answers to Claude's own multiple-choice
// questions (the AskUserQuestion tool), which Claude Code takes back in the tool's input.

export const QUESTION_TOOL = "AskUserQuestion";

/** What the page sends back besides yes or no. */
export interface AnswerExtras {
  /** Allow, and keep allowing this kind of thing here. */
  always?: AlwaysScope;
  /** Deny, and tell Claude why or what to do instead. */
  message?: string;
  /** Answers to an AskUserQuestion, by question text. Multi-select answers are comma-separated. */
  answers?: Record<string, string>;
}

const SCOPE_OF: Record<PermissionUpdateDestination, AlwaysScope> = {
  session: "session",
  cliArg: "session",
  localSettings: "project",
  projectSettings: "project",
  userSettings: "user",
};
// "This project" is kept in .claude/settings.local.json: the person's own, not committed.
const DESTINATION_OF: Record<AlwaysScope, PermissionUpdateDestination> = {
  session: "session",
  project: "localSettings",
  user: "userSettings",
};

const MAX_WHAT = 4;

/**
 * What "Allow always" would cover, from the suggestions Claude Code sent with the request.
 * Null when there is nothing to offer, or Claude Code says this ask mustn't be made permanent.
 */
export function alwaysOffer(suggestions: PermissionUpdate[] | undefined, suppress: boolean | undefined, cwd?: string): AlwaysOffer | null {
  if (suppress || !suggestions?.length) return null;
  const useful = suggestions.filter((s) => (s.type === "addRules" && s.behavior === "allow") || s.type === "setMode" || s.type === "addDirectories");
  if (!useful.length) return null;
  const what: string[] = [];
  for (const s of useful) {
    if (s.type === "addRules") for (const r of s.rules) what.push(describeRule(r.toolName, r.ruleContent, cwd));
    else if (s.type === "setMode") what.push(describeMode(s.mode));
    else if (s.type === "addDirectories") for (const d of s.directories) what.push(`work in ${shortDir(d, cwd)}`);
  }
  // Rules and folders can go anywhere; a mode switch only lasts the session.
  const movable = useful.every((s) => s.type !== "setMode");
  const first = useful.find((s) => s.type !== "setMode") ?? useful[0];
  const unique = [...new Set(what)];
  return {
    what: unique.length > MAX_WHAT ? [...unique.slice(0, MAX_WHAT - 1), `${unique.length - MAX_WHAT + 1} more`] : unique,
    scope: SCOPE_OF[first.destination] ?? "session",
    scopes: movable ? ["session", "project", "user"] : ["session"],
  };
}

/** The suggestions to send back for "Allow always", moved to the place the person picked. */
export function alwaysUpdates(suggestions: PermissionUpdate[] | undefined, scope: AlwaysScope): PermissionUpdate[] {
  const out: PermissionUpdate[] = [];
  for (const s of suggestions ?? []) {
    if (s.type === "setMode") out.push(s);
    else if ((s.type === "addRules" && s.behavior === "allow") || s.type === "addDirectories") out.push({ ...s, destination: DESTINATION_OF[scope] });
  }
  return out;
}

/** A rule like Bash(npm test:*), in words. */
export function describeRule(toolName: string, content: string | undefined, cwd?: string): string {
  const c = (content ?? "").trim();
  if (toolName === "Bash" || toolName === "PowerShell") {
    if (!c) return "any command";
    if (c.endsWith(":*")) return `commands starting \`${c.slice(0, -2)}\``;
    if (c.endsWith(" *")) return `commands starting \`${c.slice(0, -2)}\``;
    return `\`${c}\``;
  }
  if (toolName === "WebFetch") return c.startsWith("domain:") ? `fetching pages from ${c.slice(7)}` : c ? `fetching ${c}` : "fetching any page";
  if (toolName === "WebSearch") return "web searches";
  if (["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(toolName)) return c ? `editing ${shortPattern(c, cwd)}` : "editing files";
  if (["Read", "Glob", "Grep"].includes(toolName)) return c ? `reading ${shortPattern(c, cwd)}` : "reading files";
  const mcp = /^mcp__(.+?)__(.+)$/.exec(toolName);
  if (mcp) return `${mcp[2].replace(/_/g, " ")} (${mcp[1]})`;
  const mcpServer = /^mcp__(.+)$/.exec(toolName);
  if (mcpServer) return `every tool from ${mcpServer[1]}`;
  return c ? `${toolName} ${c}` : toolName;
}

function describeMode(mode: string): string {
  if (mode === "acceptEdits") return "file edits, for the rest of this session";
  if (mode === "bypassPermissions") return "everything, for the rest of this session";
  if (mode === "plan") return "planning only";
  return "asking first";
}

/** Path rules start with // for an absolute path, ~/ for home, or are relative to the project. */
function shortPattern(p: string, cwd?: string): string {
  let s = p.startsWith("//") ? p.slice(1) : p;
  if (cwd && s.startsWith(cwd)) s = s.slice(cwd.length).replace(/^[\\/]/, "") || ".";
  if (s.endsWith("/**")) return `files in ${s.slice(0, -3) || "/"}`;
  return s;
}

function shortDir(d: string, cwd?: string): string {
  if (cwd && d.startsWith(cwd)) return d.slice(cwd.length).replace(/^[\\/]/, "") || "this folder";
  return d;
}

/** AskUserQuestion's questions, checked: the page draws them, so nothing odd gets through. */
export function questionsOf(input: Record<string, unknown>): UserQuestion[] | null {
  const list = input.questions;
  if (!Array.isArray(list) || !list.length) return null;
  const out: UserQuestion[] = [];
  for (const q of list.slice(0, 8)) {
    if (!q || typeof q !== "object") return null;
    const { question, header, options, multiSelect } = q as Record<string, unknown>;
    if (typeof question !== "string" || !question.trim() || !Array.isArray(options)) return null;
    out.push({
      question,
      header: typeof header === "string" ? header : "",
      multiSelect: multiSelect === true,
      options: options
        .filter((o): o is Record<string, unknown> => Boolean(o) && typeof o === "object" && typeof (o as { label?: unknown }).label === "string")
        .slice(0, 12)
        .map((o) => ({
          label: String(o.label),
          description: typeof o.description === "string" ? o.description : "",
          ...(typeof o.preview === "string" && o.preview.trim() ? { preview: o.preview } : {}),
        })),
    });
  }
  return out;
}

/**
 * The SDK's answer for a request, or null when the page's answer doesn't fit it (a question
 * allowed with no answers, say, which would let the tool run with nothing chosen).
 */
export function toResult(
  request: PermissionRequest,
  input: Record<string, unknown>,
  suggestions: PermissionUpdate[] | undefined,
  allow: boolean,
  mode: PermissionMode | undefined,
  extras: AnswerExtras = {},
): PermissionResult | null {
  const said = cleanText(extras.message, 4000);
  if (request.toolName === QUESTION_TOOL) {
    if (!allow) {
      return {
        behavior: "deny",
        message: said ? `The user didn't pick an answer. They said: ${said}` : "The user chose not to answer these questions right now.",
        decisionClassification: "user_reject",
      };
    }
    const qs = request.questions ?? [];
    const answers: Record<string, string> = {};
    for (const q of qs) {
      const a = cleanText(extras.answers?.[q.question], 4000);
      if (a) answers[q.question] = a;
    }
    if (!qs.length || Object.keys(answers).length === 0) return null;
    return { behavior: "allow", updatedInput: { ...input, answers }, decisionClassification: "user_temporary" };
  }
  if (!allow) {
    return {
      behavior: "deny",
      message: said
        ? `The user declined this action and said what to do instead: ${said}`
        : "The user declined this action.",
      decisionClassification: "user_reject",
    };
  }
  const updates: PermissionUpdate[] = [];
  if (mode) updates.push({ type: "setMode", mode, destination: "session" });
  if (extras.always && request.always) {
    const scope = request.always.scopes.includes(extras.always) ? extras.always : request.always.scope;
    updates.push(...alwaysUpdates(suggestions, scope));
  }
  return {
    behavior: "allow",
    updatedInput: input,
    ...(updates.length ? { updatedPermissions: updates } : {}),
    decisionClassification: extras.always && request.always ? "user_permanent" : "user_temporary",
  };
}

function cleanText(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  const t = v.trim();
  return t.length > max ? t.slice(0, max) : t;
}

/** The page's extras, checked: anything else in the message is ignored. */
export function readExtras(msg: { always?: unknown; message?: unknown; answers?: unknown }): AnswerExtras {
  const out: AnswerExtras = {};
  if (msg.always === "session" || msg.always === "project" || msg.always === "user") out.always = msg.always;
  if (typeof msg.message === "string" && msg.message.trim()) out.message = msg.message;
  if (msg.answers && typeof msg.answers === "object" && !Array.isArray(msg.answers)) {
    const a: Record<string, string> = {};
    for (const [k, v] of Object.entries(msg.answers as Record<string, unknown>)) if (typeof v === "string") a[k] = v;
    out.answers = a;
  }
  return out;
}
