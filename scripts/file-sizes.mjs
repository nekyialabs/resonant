#!/usr/bin/env node
// Keeps source files small enough to read in one go. Part of `npm run lint`, and run by CI.
//
//   node scripts/file-sizes.mjs     (or npm run sizes)
//
// A file over 800 lines gets a warning: think about splitting it next time it's touched.
// A file over 1,500 lines fails, unless it's on the list in scripts/file-sizes.json, which
// gives each such file the most lines it may have. That list only ever shrinks:
//   - a listed file may not grow past its number;
//   - once a listed file is back under 1,500 lines (or gone), its entry must be taken off;
//   - nothing new may be added to the list, and no number may go up (checked against the
//     list where this branch left main, or --base=<ref>, or LINT_BASE).
// When a listed file shrinks, lower its number to match, so the space can't be used again.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const WARN = 800;
const FAIL = 1500;
const LIST = "scripts/file-sizes.json";
const SOURCE = /\.(ts|tsx|js|mjs|cjs|css)$/;
const FOLDERS = ["server/", "web/src/", "web/public/", "test/", "scripts/"];
// Files nobody writes by hand.
const SKIP = [/\.min\.(js|css)$/];

const args = process.argv.slice(2);
const base =
  args.find((a) => a.startsWith("--base="))?.slice("--base=".length) ||
  process.env.LINT_BASE ||
  (process.env.GITHUB_BASE_REF ? `origin/${process.env.GITHUB_BASE_REF}` : "origin/main");
const inCi = Boolean(process.env.GITHUB_ACTIONS);

const git = (...a) => execFileSync("git", a, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
const lineCount = (text) => (text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0));

const files = [...new Set([...git("ls-files").split("\n"), ...git("ls-files", "--others", "--exclude-standard").split("\n")])]
  .map((f) => f.trim())
  .filter((f) => f && SOURCE.test(f) && FOLDERS.some((d) => f.startsWith(d)) && !SKIP.some((r) => r.test(f)) && existsSync(f));

/** @type {Record<string, number>} */
const allowed = JSON.parse(readFileSync(LIST, "utf8")).files ?? {};

const errors = [];
const warnings = [];
const notes = [];
const note = (list, file, text) => list.push({ file, text });

const sizes = new Map(files.map((f) => [f, lineCount(readFileSync(f, "utf8"))]));
for (const [file, n] of [...sizes].sort((a, b) => b[1] - a[1])) {
  const cap = allowed[file];
  if (n > FAIL && cap === undefined)
    note(errors, file, `${n} lines, over the ${FAIL}-line limit. Split it (by what each part does) rather than add it to ${LIST}.`);
  else if (cap !== undefined && n > cap) note(errors, file, `${n} lines, but ${LIST} lets it have ${cap} at most. Put the new code in a file of its own.`);
  else if (cap !== undefined && n <= FAIL) note(errors, file, `${n} lines, back under ${FAIL}: take it off ${LIST}.`);
  else if (cap !== undefined && n < cap) note(notes, file, `${n} lines: lower its number in ${LIST} from ${cap} to ${n}.`);
  else if (n > WARN) note(warnings, file, `${n} lines, over ${WARN}. Worth splitting next time it's touched.`);
}
for (const file of Object.keys(allowed)) if (!sizes.has(file)) note(errors, file, `is on ${LIST} but isn't here any more: take it off the list.`);

// The list only shrinks: compare with the list where this branch started.
let before = null;
try {
  const from = git("merge-base", base, "HEAD").trim();
  before = JSON.parse(git("show", `${from}:${LIST}`)).files ?? {};
} catch {
  // No base to compare with (a new branch, a shallow clone, or the list is new): skip this part.
}
if (before)
  for (const [file, cap] of Object.entries(allowed)) {
    if (before[file] === undefined) note(errors, file, `was added to ${LIST}. The list only shrinks: split the file instead.`);
    else if (cap > before[file]) note(errors, file, `had its number in ${LIST} raised from ${before[file]} to ${cap}. The list only shrinks: split the file instead.`);
  }

for (const [list, label, level] of [
  [errors, "Too big", "error"],
  [warnings, "Getting big", "warning"],
  [notes, "Smaller now", "notice"],
]) {
  if (!list.length) continue;
  console.log(`\n${label}:`);
  for (const { file, text } of list) {
    console.log(`  ${file}: ${text}`);
    if (inCi) console.log(`::${level} file=${file},line=1::${text}`);
  }
}
console.log(`\nChecked ${files.length} source files: ${errors.length} too big, ${warnings.length} over ${WARN} lines.`);
if (errors.length) process.exit(1);
