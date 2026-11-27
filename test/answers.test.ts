import { test } from "node:test";
import assert from "node:assert/strict";
import type { PermissionUpdate } from "@anthropic-ai/claude-agent-sdk";
import { alwaysOffer, alwaysUpdates, describeRule, questionsOf, readExtras, toResult } from "../server/answers.ts";
import type { PermissionRequest } from "../server/protocol.ts";

// Answering Claude: "Allow always" from Claude Code's suggestions, Deny with words, and
// answers to AskUserQuestion going back in the tool's input.

const bashRule: PermissionUpdate = { type: "addRules", rules: [{ toolName: "Bash", ruleContent: "npm test:*" }], behavior: "allow", destination: "localSettings" };

test("rules read as words", () => {
  assert.equal(describeRule("Bash", "npm test:*"), "commands starting `npm test`");
  assert.equal(describeRule("Bash", "git status"), "`git status`");
  assert.equal(describeRule("WebFetch", "domain:example.com"), "fetching pages from example.com");
  assert.equal(describeRule("Edit", "//home/me/proj/src/**", "/home/me/proj"), "editing files in src");
  assert.equal(describeRule("Read", "//etc/**"), "reading files in /etc");
  assert.equal(describeRule("mcp__github__create_issue", undefined), "create issue (github)");
});

test("Allow always is offered from suggestions, and not when Claude Code says not to", () => {
  assert.deepEqual(alwaysOffer([bashRule], false), { what: ["commands starting `npm test`"], scope: "project", scopes: ["session", "project", "user"] });
  assert.equal(alwaysOffer([bashRule], true), null);
  assert.equal(alwaysOffer([], false), null);
  assert.equal(alwaysOffer(undefined, false), null);
  // A mode switch only lasts the session, so the place can't change.
  const edits = alwaysOffer([{ type: "setMode", mode: "acceptEdits", destination: "session" }], false);
  assert.deepEqual(edits, { what: ["file edits, for the rest of this session"], scope: "session", scopes: ["session"] });
  // Deny rules are never part of an Allow.
  assert.equal(alwaysOffer([{ ...bashRule, behavior: "deny" }], false), null);
});

test("the rule goes where the person picked", () => {
  assert.deepEqual(alwaysUpdates([bashRule], "session"), [{ ...bashRule, destination: "session" }]);
  assert.deepEqual(alwaysUpdates([bashRule], "user"), [{ ...bashRule, destination: "userSettings" }]);
  assert.deepEqual(alwaysUpdates([bashRule], "project"), [{ ...bashRule, destination: "localSettings" }]);
});

const approval = (always = alwaysOffer([bashRule], false)): PermissionRequest => ({
  requestId: "r1",
  toolName: "Bash",
  input: { command: "npm test" },
  title: null,
  reason: null,
  always,
});

test("Allow, Allow always and Deny with words become the SDK's answers", () => {
  assert.deepEqual(toResult(approval(), { command: "npm test" }, [bashRule], true, undefined), {
    behavior: "allow",
    updatedInput: { command: "npm test" },
    decisionClassification: "user_temporary",
  });
  const always = toResult(approval(), { command: "npm test" }, [bashRule], true, undefined, { always: "session" });
  assert.deepEqual(always, {
    behavior: "allow",
    updatedInput: { command: "npm test" },
    updatedPermissions: [{ ...bashRule, destination: "session" }],
    decisionClassification: "user_permanent",
  });
  // No offer, no rule: a page can't make one up.
  const none = toResult(approval(null), { command: "npm test" }, [bashRule], true, undefined, { always: "user" });
  assert.equal((none as { updatedPermissions?: unknown }).updatedPermissions, undefined);
  const denied = toResult(approval(), {}, [bashRule], false, undefined, { message: "  run it with pnpm  " });
  assert.equal(denied?.behavior, "deny");
  assert.match((denied as { message: string }).message, /said what to do instead: run it with pnpm$/);
  assert.equal((toResult(approval(), {}, [], false, undefined) as { message: string }).message, "The user declined this action.");
});

const questionInput = {
  questions: [
    { question: "Which library?", header: "Library", multiSelect: false, options: [{ label: "date-fns", description: "Small" }, { label: "Luxon", description: "Zones" }] },
    { question: "Which features?", header: "Features", multiSelect: true, options: [{ label: "Parse", description: "" }, { label: "Format", description: "", preview: "```ts\nformat(d)\n```" }] },
  ],
};

test("questions are read from AskUserQuestion's input, and odd input is refused", () => {
  const qs = questionsOf(questionInput);
  assert.equal(qs?.length, 2);
  assert.equal(qs?.[1].options[1].preview, "```ts\nformat(d)\n```");
  assert.equal(qs?.[0].options[0].preview, undefined);
  assert.equal(questionsOf({}), null);
  assert.equal(questionsOf({ questions: [{ header: "x" }] }), null);
});

test("answers go back in the tool's input; an empty Allow is refused", () => {
  const request: PermissionRequest = { requestId: "q1", toolName: "AskUserQuestion", input: questionInput, title: null, reason: null, questions: questionsOf(questionInput) };
  assert.equal(toResult(request, questionInput, undefined, true, undefined), null);
  assert.equal(toResult(request, questionInput, undefined, true, undefined, { answers: { "Which library?": "   " } }), null);
  const r = toResult(request, questionInput, undefined, true, undefined, { answers: { "Which library?": "Luxon", "Which features?": "Parse, Format", "Not asked": "x" } });
  assert.deepEqual(r, {
    behavior: "allow",
    updatedInput: { ...questionInput, answers: { "Which library?": "Luxon", "Which features?": "Parse, Format" } },
    decisionClassification: "user_temporary",
  });
  const skipped = toResult(request, questionInput, undefined, false, undefined);
  assert.equal(skipped?.behavior, "deny");
});

test("only known extras are read from the page's message", () => {
  assert.deepEqual(readExtras({ always: "everywhere", message: 3, answers: ["x"] }), {});
  assert.deepEqual(readExtras({ always: "user", message: "no", answers: { a: "b", c: 1 } }), { always: "user", message: "no", answers: { a: "b" } });
});
