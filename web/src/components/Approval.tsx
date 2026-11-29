import { useEffect, useRef, useState } from "react";
import { Bot, MessageCircleQuestion, ShieldAlert } from "lucide-react";
import type { AlwaysScope, PermissionRequest, UserQuestion } from "../../../server/protocol";
import { toolSummary } from "../transcript";
import { withAgent } from "../agent";
import { Markdown } from "./Markdown";
import { Select } from "./ui/Select";
import "../answers.css";

// How the person answers Claude above the message box: an approval with Allow, Allow always
// (with what it covers and where it is kept), Deny, or Deny with words for Claude; and a card
// for Claude's own multiple-choice questions (AskUserQuestion), whose answers go back to it.

export interface ApprovalExtras {
  always?: AlwaysScope;
  message?: string;
  answers?: Record<string, string>;
}

export type Answer = (allow: boolean, extras?: ApprovalExtras) => void;

const SCOPE_LABEL: Record<AlwaysScope, string> = {
  session: "for this session",
  project: "in this project",
  user: "in every project",
};

/** "Explore subagent · Find the tests", for a request a subagent made. */
export function subagentLabel(agent: PermissionRequest["agent"]): string | null {
  if (!agent) return null;
  const kind = agent.type ? `${agent.type} subagent` : "A subagent";
  return agent.description ? `${kind} · ${agent.description}` : kind;
}

export function SubagentChip({ request }: { request: PermissionRequest }) {
  const label = subagentLabel(request.agent);
  if (!label) return null;
  return (
    <span className="subagent-chip" title="A subagent Claude started asked for this">
      <Bot size={12} strokeWidth={1.75} aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

export function ApprovalBanner({ request, agent, cwd, onAnswer }: { request: PermissionRequest; agent: string; cwd: string | null; onAnswer: Answer }) {
  const [saying, setSaying] = useState(false);
  const [why, setWhy] = useState("");
  const [scope, setScope] = useState<AlwaysScope>(request.always?.scope ?? "session");
  const [sent, setSent] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (saying) field.current?.focus();
  }, [saying]);
  const answer: Answer = (allow, extras) => {
    if (sent) return;
    setSent(true);
    onAnswer(allow, extras);
  };
  const always = request.always;

  return (
    <div className="banner approval-banner" role="group" aria-label="Approval">
      {request.agent && (
        <div className="approval-who">
          <SubagentChip request={request} />
        </div>
      )}
      <span className="what">
        <ShieldAlert size={16} strokeWidth={1.75} aria-hidden="true" />
        <span>{request.title ? withAgent(request.title, agent) : `${agent} wants to use ${request.toolName}`}</span>
        <code>{toolSummary(request.toolName, request.input, cwd)}</code>
      </span>
      {request.description && <p className="approval-desc">{withAgent(request.description, agent)}</p>}
      {saying ? (
        <form
          className="approval-say"
          onSubmit={(e) => {
            e.preventDefault();
            answer(false, { message: why });
          }}
        >
          <input
            ref={field}
            className="field"
            aria-label={`What ${agent} should do instead`}
            placeholder={`Tell ${agent} what to do instead`}
            value={why}
            onChange={(e) => setWhy(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                setSaying(false);
              }
            }}
          />
          <span className="acts">
            <button type="button" className="btn sm muted" onClick={() => setSaying(false)}>
              Back
            </button>
            <button type="submit" className="btn sm danger" disabled={sent}>
              {why.trim() ? "Deny and send" : "Deny"}
            </button>
          </span>
        </form>
      ) : (
        <span className="acts">
          <button className="btn sm danger" disabled={sent} onClick={() => answer(false)}>
            Deny
          </button>
          <button className="btn sm muted" disabled={sent} onClick={() => setSaying(true)} title={`Deny, and tell ${agent} why or what to do instead`}>
            Deny and say why
          </button>
          {always && (
            <button className="btn sm" disabled={sent} onClick={() => answer(true, { always: scope })} title={`Allow, and don't ask again ${SCOPE_LABEL[scope]}`}>
              Allow always
            </button>
          )}
          <button className="btn sm primary" disabled={sent} onClick={() => answer(true)}>
            Allow
          </button>
        </span>
      )}
      {always && !saying && (
        <p className="approval-always">
          <span className="lbl">Always covers</span>
          <span className="covers">
            {always.what.map((w, i) => (
              <span key={i}>
                {i > 0 && ", "}
                <InlineCode text={w} />
              </span>
            ))}
          </span>
          {always.scopes.length > 1 ? (
            <Select
              variant="bare"
              label="Where Allow always applies"
              value={scope}
              onChange={(v) => setScope(v as AlwaysScope)}
              options={always.scopes.map((s) => ({ value: s, label: SCOPE_LABEL[s], sub: s === always.scope ? "suggested" : undefined }))}
            />
          ) : (
            <span className="scope">{SCOPE_LABEL[always.scopes[0] ?? "session"]}</span>
          )}
        </p>
      )}
    </div>
  );
}

/** Backticks in a rule's words become code. */
function InlineCode({ text }: { text: string }) {
  const parts = text.split("`");
  return (
    <>
      {parts.map((p, i) => (i % 2 ? <code key={i}>{p}</code> : <span key={i}>{p}</span>))}
    </>
  );
}

interface Draft {
  picks: string[];
  other: string;
}

/** The answer text for one question: the choices' labels, comma-separated, then any typed answer. */
export function answerText(q: UserQuestion, d: Draft | undefined): string {
  if (!d) return "";
  const other = d.other.trim();
  if (!q.multiSelect) return other || d.picks[0] || "";
  const picked = q.options.map((o) => o.label).filter((l) => d.picks.includes(l));
  return [...picked, ...(other ? [other] : [])].join(", ");
}

export function QuestionCard({ request, agent, onAnswer }: { request: PermissionRequest; agent: string; onAnswer: Answer }) {
  const questions = request.questions ?? [];
  const [index, setIndex] = useState(0);
  const [drafts, setDrafts] = useState<Record<number, Draft>>({});
  const [sent, setSent] = useState(false);
  const advance = useRef<number | null>(null);
  const q = questions[index];
  const draft = drafts[index] ?? { picks: [], other: "" };
  const last = index >= questions.length - 1;
  const ready = questions.every((qq, i) => answerText(qq, drafts[i]));
  const canNext = Boolean(q && answerText(q, draft));

  useEffect(() => () => {
    if (advance.current !== null) window.clearTimeout(advance.current);
  }, []);

  const setDraft = (d: Draft) => setDrafts((all) => ({ ...all, [index]: d }));
  const pick = (label: string) => {
    if (!q || sent) return;
    if (q.multiSelect) {
      setDraft({ ...draft, picks: draft.picks.includes(label) ? draft.picks.filter((p) => p !== label) : [...draft.picks, label] });
      return;
    }
    setDraft({ picks: [label], other: "" });
    // One choice per question: move on by itself, except on the last one, where Send stays a
    // separate tap so a slip can be put right.
    if (!last) {
      if (advance.current !== null) window.clearTimeout(advance.current);
      advance.current = window.setTimeout(() => {
        advance.current = null;
        setIndex((i) => Math.min(i + 1, questions.length - 1));
      }, 220);
    }
  };
  const send = () => {
    if (sent || !ready) return;
    setSent(true);
    const answers: Record<string, string> = {};
    questions.forEach((qq, i) => (answers[qq.question] = answerText(qq, drafts[i])));
    onAnswer(true, { answers });
  };

  // 1-9 choose an option while the card is up, unless typing somewhere.
  const pickRef = useRef(pick);
  pickRef.current = pick;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.closest('[role="dialog"], [role="listbox"], [role="menu"]'))) return;
      const n = Number.parseInt(e.key, 10);
      const opt = q?.options[n - 1];
      if (!opt) return;
      e.preventDefault();
      pickRef.current(opt.label);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [q]);

  if (!q) return null;
  const preview = q.options.find((o) => draft.picks.includes(o.label) && o.preview)?.preview;
  const hasPreviews = q.options.some((o) => o.preview);

  return (
    <form
      className="banner approval-banner question-banner"
      aria-label={`${agent} asks`}
      onSubmit={(e) => {
        e.preventDefault();
        if (last) send();
        else if (canNext) setIndex(index + 1);
      }}
    >
      <div className="q-head">
        <MessageCircleQuestion size={16} strokeWidth={1.75} aria-hidden="true" />
        <span>{agent} asks</span>
        {q.header && <span className="q-chip">{q.header}</span>}
        {questions.length > 1 && (
          <span className="q-count" aria-label={`Question ${index + 1} of ${questions.length}`}>
            {index + 1} of {questions.length}
          </span>
        )}
        <SubagentChip request={request} />
      </div>
      <p className="q-text" id={`q-${request.requestId}-${index}`}>
        {q.question}
      </p>
      <div className="q-options" role="group" aria-labelledby={`q-${request.requestId}-${index}`}>
        {q.options.map((o, i) => {
          const on = draft.picks.includes(o.label) && !(draft.other.trim() && !q.multiSelect);
          return (
            <button
              type="button"
              key={`${index}:${o.label}`}
              className={`q-opt ${on ? "on" : ""}`}
              role={q.multiSelect ? "checkbox" : "radio"}
              aria-checked={on}
              disabled={sent}
              onClick={() => pick(o.label)}
            >
              <span className={`q-mark ${q.multiSelect ? "box" : "dot"}`} aria-hidden="true" />
              <span className="q-body">
                <span className="q-label">{o.label}</span>
                {o.description && o.description !== o.label && <span className="q-desc">{o.description}</span>}
              </span>
              {i < 9 && (
                <kbd className="q-key" aria-hidden="true">
                  {i + 1}
                </kbd>
              )}
            </button>
          );
        })}
        <label className={`q-opt other ${draft.other.trim() ? "on" : ""}`}>
          <span className={`q-mark ${q.multiSelect ? "box" : "dot"}`} aria-hidden="true" />
          <input
            className="q-other"
            placeholder={q.multiSelect ? "Something else (optional)" : "Something else: type your answer"}
            aria-label="Your own answer"
            value={draft.other}
            disabled={sent}
            onChange={(e) => setDraft({ picks: q.multiSelect ? draft.picks : e.target.value.trim() ? [] : draft.picks, other: e.target.value })}
          />
        </label>
      </div>
      {hasPreviews && preview && (
        <div className="q-preview a-prose">
          <Markdown text={preview} />
        </div>
      )}
      <span className="acts">
        <button type="button" className="btn sm muted" disabled={sent} onClick={() => !sent && (setSent(true), onAnswer(false))} title={`Let ${agent} carry on without an answer`}>
          Skip
        </button>
        <span className="grow" />
        {index > 0 && (
          <button type="button" className="btn sm" disabled={sent} onClick={() => setIndex(index - 1)}>
            Back
          </button>
        )}
        {last ? (
          <button type="submit" className="btn sm primary" disabled={sent || !ready}>
            {questions.length > 1 ? "Send answers" : "Send answer"}
          </button>
        ) : (
          <button type="submit" className="btn sm primary" disabled={!canNext}>
            Next
          </button>
        )}
      </span>
    </form>
  );
}

/** A short line for lists (Home, the timeline, the screen reader): what Claude wants or asks. */
export function requestLine(request: PermissionRequest, agent: string, cwd?: string | null): string {
  if (request.questions?.length) return request.questions[0].question;
  if (request.title) return withAgent(request.title, agent);
  return toolSummary(request.toolName, request.input, cwd) || request.toolName;
}
