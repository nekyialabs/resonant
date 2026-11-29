#!/usr/bin/env node
// Lint and format check for the files a change touches, so older code is held to the rules
// only once someone edits it. CI runs this on every pull request (see .github/workflows/ci.yml).
//
//   npm run lint:changed            ESLint on the changed files; Prettier only warns
//   npm run lint:changed -- --fix   also apply ESLint's safe fixes
//   npm run format:changed          rewrite the changed files the way Prettier would
//
// "Changed" means different from where this branch left main (or from --base=<ref>, or from
// LINT_BASE), including edits not committed yet. ESLint errors fail; ESLint warnings don't.
// Prettier fails only with --strict-format, which CI turns on once the whole code base has had
// its one formatting pass (see CONTRIBUTING.md).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { ESLint } from "eslint";
import * as prettier from "prettier";

const args = process.argv.slice(2);
const fix = args.includes("--fix");
const write = args.includes("--write");
const strictFormat = args.includes("--strict-format") || process.env.RESONANT_STRICT_FORMAT === "1";
const base =
  args.find((a) => a.startsWith("--base="))?.slice("--base=".length) ||
  process.env.LINT_BASE ||
  (process.env.GITHUB_BASE_REF ? `origin/${process.env.GITHUB_BASE_REF}` : "origin/main");
const inCi = Boolean(process.env.GITHUB_ACTIONS);

const git = (...a) => execFileSync("git", a, { encoding: "utf8" }).trim();
const lines = (s) =>
  s
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

let files;
try {
  const from = git("merge-base", base, "HEAD");
  files = [...new Set([...lines(git("diff", "--name-only", "--diff-filter=ACMR", from)), ...lines(git("ls-files", "--others", "--exclude-standard"))])];
  console.log(`Checking the files changed since ${base} (${from.slice(0, 7)}): ${files.length}`);
} catch {
  // No base to compare with (a new branch, a shallow clone): ESLint on everything, no Prettier.
  console.log(`Couldn't find ${base}; running ESLint on everything instead.`);
  files = null;
}
files = files?.filter((f) => existsSync(f));

// ESLint
const eslint = new ESLint({ fix, warnIgnored: false });
const lintable = files ? files.filter((f) => /\.(ts|tsx|js|mjs|cjs)$/.test(f)) : ["."];
let eslintErrors = 0;
if (lintable.length) {
  const results = await eslint.lintFiles(lintable);
  if (fix) await ESLint.outputFixes(results);
  eslintErrors = results.reduce((n, r) => n + r.errorCount, 0);
  const out = (await eslint.loadFormatter("stylish")).format(results);
  if (out) console.log(out);
  if (inCi)
    for (const r of results)
      for (const m of r.messages)
        console.log(
          `::${m.severity === 2 ? "error" : "warning"} file=${r.filePath},line=${m.line ?? 1},col=${m.column ?? 1}::${m.message} (${m.ruleId ?? "eslint"})`,
        );
}

// Prettier
const unformatted = [];
if (files) {
  for (const f of files) {
    const info = await prettier.getFileInfo(f, { ignorePath: ".prettierignore" });
    if (info.ignored || !info.inferredParser) continue;
    const options = { ...(await prettier.resolveConfig(f)), filepath: f };
    const text = readFileSync(f, "utf8");
    if (await prettier.check(text, options)) continue;
    if (write) writeFileSync(f, await prettier.format(text, options));
    else unformatted.push(f);
  }
  if (write) console.log("Formatted the changed files with Prettier.");
  else if (unformatted.length) {
    const how = strictFormat ? "Fix with `npm run format:changed`." : "Not blocking yet; `npm run format:changed` tidies them.";
    console.log(`\nPrettier would format ${unformatted.length} changed file(s) differently. ${how}`);
    for (const f of unformatted) {
      console.log(`  ${f}`);
      if (inCi) console.log(`::${strictFormat ? "error" : "warning"} file=${f}::Prettier would format this file differently`);
    }
  }
}

const failed = eslintErrors > 0 || (strictFormat && unformatted.length > 0);
console.log(failed ? "\nLint failed." : "\nLint passed.");
process.exit(failed ? 1 : 0);
