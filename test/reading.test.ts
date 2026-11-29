import { test } from "node:test";
import assert from "node:assert/strict";
import { codeSpanFile, fileLabel, linkFile, panelPath } from "../web/src/filePaths";
import { loneDollars, mayHaveMath, normaliseMath } from "../web/src/markdownMath";
import { isPasteAsText, pasteGoesAsFile, pastedName, pasteSize, PASTE_ATTACH_BYTES } from "../web/src/pasteText";
import { cleanPrompt, PROMPT_LINK_MAX, promptLink, readPromptLink } from "../web/src/promptLink";
import { codeSpan, exportName, exportParts, toMarkdown } from "../web/src/exportSession";
import type { Item } from "../web/src/transcript";

// Reading and sharing (SOTA chunk 13): file paths in replies, maths detection, big pastes,
// prompt links and export.

test("a code span that is a path opens the file; words, commands and addresses don't", () => {
  assert.deepEqual(codeSpanFile("server/runner.ts:581"), { path: "server/runner.ts", line: 581 });
  assert.deepEqual(codeSpanFile("src/beds.ts:12:4"), { path: "src/beds.ts", line: 12, column: 4 });
  assert.deepEqual(codeSpanFile("web/src/App.tsx:10-20"), { path: "web/src/App.tsx", line: 10, endLine: 20 });
  assert.deepEqual(codeSpanFile("/home/me/notes.md"), { path: "/home/me/notes.md" });
  assert.deepEqual(codeSpanFile("C:\\AI\\clod\\README.md"), { path: "C:\\AI\\clod\\README.md" });
  assert.deepEqual(codeSpanFile("./scripts/install.ps1"), { path: "./scripts/install.ps1" });
  assert.deepEqual(codeSpanFile("runner.ts:581"), { path: "runner.ts", line: 581 });
  assert.deepEqual(codeSpanFile("docker/Dockerfile"), { path: "docker/Dockerfile" });
  for (const no of [
    "package.json", // no folder, no line: could be anywhere
    "res.json",
    "process.env",
    "npm run build",
    "src/",
    "https://example.com/a.js",
    "github.com/owner/repo.git",
    "a/.../b.ts",
    "v1.2.3",
    "x/y",
    "<div>",
    "a `b` c",
  ])
    assert.equal(codeSpanFile(no), null, no);
});

test("a Markdown link to a path opens the file; web links stay links", () => {
  assert.deepEqual(linkFile("src/beds.ts#L30"), { path: "src/beds.ts", line: 30 });
  assert.deepEqual(linkFile("server/runner.ts:12"), { path: "server/runner.ts", line: 12 });
  assert.deepEqual(linkFile("file:///home/me/x.ts"), { path: "/home/me/x.ts" });
  assert.deepEqual(linkFile("file:///C:/AI/clod/a.md"), { path: "C:/AI/clod/a.md" });
  assert.deepEqual(linkFile("docs/My%20Notes.md"), { path: "docs/My Notes.md" });
  for (const no of ["https://example.com/a.ts", "#heading", "mailto:me@example.com", "javascript:alert(1)", "//cdn.example.com/x.js", "?q=1", undefined])
    assert.equal(linkFile(no), null, String(no));
});

test("file chips show the name and line, and open paths inside the folder by their short path", () => {
  assert.equal(fileLabel({ path: "server/runner.ts", line: 581 }), "runner.ts:581");
  assert.equal(fileLabel({ path: "a/b.ts", line: 3, endLine: 9 }), "b.ts:3-9");
  assert.equal(panelPath({ path: "/home/me/app/src/x.ts" }, "/home/me/app"), "src/x.ts");
  assert.equal(panelPath({ path: "C:\\AI\\Resonant\\web\\a.ts" }, "C:\\AI\\Resonant"), "web/a.ts");
  assert.equal(panelPath({ path: "/etc/hosts" }, "/home/me/app"), "/etc/hosts");
  assert.equal(panelPath({ path: "./src/x.ts" }, "/home/me/app"), "src/x.ts");
});

test("maths loads only for text that may hold a formula", () => {
  assert.ok(mayHaveMath("where $x$ is"));
  assert.ok(mayHaveMath("$$\na\n$$"));
  assert.ok(mayHaveMath("so \\(x\\) and"));
  assert.ok(mayHaveMath("```math\nx\n```"));
  assert.ok(!mayHaveMath("It costs $5 or $10."));
  assert.ok(!mayHaveMath("no maths here"));
});

test("money stays money; \\( \\) and \\[ \\] become formulas; code is left alone", () => {
  assert.equal(loneDollars("Prices like $5 or $10 stay."), "Prices like \\$5 or \\$10 stay.");
  assert.equal(loneDollars("where $x$ and $n = 2$"), "where $x$ and $n = 2$");
  assert.equal(loneDollars("$$x$$ and $5"), "$$x$$ and \\$5");
  assert.equal(normaliseMath("so \\(a+b\\) is"), "so $a+b$ is");
  assert.equal(normaliseMath("\\[\nx^2\n\\]"), "$$\nx^2\n$$");
  assert.equal(normaliseMath("`$5 or $10` and ```"), "`$5 or $10` and ```");
  assert.equal(normaliseMath("```\nfoo $5 or $10\n```"), "```\nfoo $5 or $10\n```");
  assert.equal(normaliseMath("$$\na $b\n$$"), "$$\na $b\n$$");
});

test("a paste over 32 KB becomes pasted-text.txt, unless pasted as text", () => {
  assert.ok(!pasteGoesAsFile("short", false));
  assert.ok(pasteGoesAsFile("x".repeat(PASTE_ATTACH_BYTES), false));
  assert.ok(!pasteGoesAsFile("x".repeat(PASTE_ATTACH_BYTES), true));
  // Bytes, not characters: 11,000 three-byte characters are over.
  assert.ok(pasteGoesAsFile("語".repeat(11_000), false));
  assert.equal(pastedName([]), "pasted-text.txt");
  assert.equal(pastedName(["pasted-text.txt", "Pasted-Text-2.txt"]), "pasted-text-3.txt");
  assert.equal(pasteSize("a\nb\nc"), "3 lines · 1 KB");
  const key = { key: "V", code: "KeyV", shiftKey: true, altKey: false };
  assert.ok(isPasteAsText({ ...key, ctrlKey: true, metaKey: false }, false));
  assert.ok(isPasteAsText({ ...key, ctrlKey: false, metaKey: true }, true));
  assert.ok(!isPasteAsText({ ...key, ctrlKey: true, metaKey: false }, true));
  assert.ok(isPasteAsText({ key: "м", code: "KeyV", shiftKey: true, altKey: false, ctrlKey: true, metaKey: false }, false));
  assert.ok(!isPasteAsText({ key: "v", code: "KeyV", shiftKey: false, altKey: false, ctrlKey: true, metaKey: false }, false));
});

test("prompt links: read, cleaned of hidden characters, capped, and built", () => {
  const read = readPromptLink("?prompt=Fix%20the%20login%20page&folder=C%3A%5CAI%5Cclod");
  assert.deepEqual(read, { ok: true, prompt: { text: "Fix the login page", hidden: 0, folder: "C:\\AI\\clod", machine: null } });
  assert.equal(readPromptLink("?folder=x"), null);
  assert.equal(readPromptLink("?prompt=%20%20"), null);
  const long = readPromptLink(`?prompt=${"a".repeat(PROMPT_LINK_MAX + 1)}`);
  assert.equal(long?.ok, false);
  const onlyHidden = readPromptLink("?prompt=%E2%80%8B%E2%80%8B");
  assert.equal(onlyHidden?.ok, false);
  // Zero-width spaces, direction overrides and tag characters come out and are counted.
  assert.deepEqual(cleanPrompt("Say\u200B hi\u202E\u{E0041}"), { text: "Say hi", hidden: 3 });
  // Emoji keep their joiners and style marks.
  assert.deepEqual(cleanPrompt("👩‍💻 ❤️"), { text: "👩‍💻 ❤️", hidden: 0 });
  assert.deepEqual(cleanPrompt("a\u200Db"), { text: "ab", hidden: 1 });
  const url = new URL(promptLink("Plan the beds", "/home/me/garden", "https://clod.example"));
  assert.equal(url.pathname, "/new");
  assert.equal(url.searchParams.get("prompt"), "Plan the beds");
  assert.equal(url.searchParams.get("folder"), "/home/me/garden");
});

test("export: your messages, the replies and one line per step, as Markdown", () => {
  const items: Item[] = [
    { kind: "user", key: "1", text: "Plan the beds", images: [], files: ["/w/garden/notes.txt"], at: Date.UTC(2026, 10, 27, 14, 2) },
    { kind: "thinking", key: "2", text: "secret" },
    { kind: "tool", key: "3", id: "t1", name: "Bash", input: { command: "ls" }, result: { text: "", isError: false }, children: [] } as Item,
    {
      kind: "tool",
      key: "4",
      id: "t2",
      name: "Edit",
      input: { file_path: "/w/garden/src/beds.ts" },
      result: { text: "no", isError: true },
      children: [],
    } as Item,
    { kind: "assistant", key: "5", text: "Three beds, **45 cm** apart.", at: Date.UTC(2026, 10, 27, 14, 3) },
    { kind: "result", key: "6", ok: false, text: "Interrupted", durationMs: null },
  ];
  const meta = {
    title: "Plan: the beds?",
    cwd: "/w/garden",
    agent: "Claude",
    verb: (n: string) => (n === "Bash" ? "Ran" : "Edited"),
    at: new Date(Date.UTC(2026, 10, 27, 15)),
  };
  assert.deepEqual(
    exportParts(items, meta).map((p) => p.kind),
    ["you", "steps", "reply", "failed"],
  );
  const md = toMarkdown(items, meta);
  assert.match(md, /^# Plan: the beds\?\n/);
  assert.match(md, /folder `\/w\/garden`/);
  assert.match(md, /### You · 27 Nov 2026, \d\d:02\n\nPlan the beds\n\n\*Attached: `notes.txt`\*/);
  assert.match(md, /> Ran `ls` {2}\n> Edited `src\/beds.ts` \(failed\) {2}\n/);
  assert.match(md, /### Claude · .*\n\nThree beds, \*\*45 cm\*\* apart\./);
  assert.match(md, /> \*\*Stopped:\*\* Interrupted/);
  assert.ok(!md.includes("secret"), "thinking stays out");
  assert.equal(codeSpan("a `b` c"), "``a `b` c``");
  assert.equal(exportName('Plan: the "beds"?', "md"), "Plan the beds.md");
  assert.equal(exportName("", "html"), "Conversation.html");
});
