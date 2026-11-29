#!/usr/bin/env node
// The speed bench (test/e2e/perf.spec.ts): runs it against the built Resonant and saves the numbers,
// or prints how two saved runs differ.
//
//   npm run build && npm run perf -- --label main      saves perf-results/main.json
//   npm run perf -- --label mine --compare main        saves perf-results/mine.json, then compares
//   npm run perf -- --compare main mine                only compares two saved runs
//   npm run perf -- --size small                       one size only (small or big)
//
// Numbers move with how busy the computer is: compare runs made on the same one, close together.
// Set RESONANT_BROWSER to use a Chromium other than Playwright's own, as with the page tests.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const dir = path.resolve("perf-results");
const fileFor = (label) => (label.endsWith(".json") ? path.resolve(label) : path.join(dir, `${label}.json`));
const label = opt("--label");
const compare = opt("--compare");
const size = opt("--size");

if (label) {
  const out = fileFor(label);
  fs.rmSync(out, { force: true });
  const grep = size ? ["--grep", `${size} conversation`] : [];
  const run = spawnSync("npx", ["playwright", "test", "test/e2e/perf.spec.ts", "--project=desktop", "--reporter=list", ...grep], {
    stdio: "inherit",
    shell: process.platform === "win32",
    env: { ...process.env, RESONANT_PERF: "1", RESONANT_PERF_OUT: out },
  });
  if (run.status !== 0) process.exit(run.status ?? 1);
  console.log(`\nSaved ${path.relative(process.cwd(), out)}`);
}

if (compare) {
  // --compare A [B]: B is this run's label, or the second name given.
  const rest = args.slice(args.indexOf("--compare") + 2).filter((a) => !a.startsWith("--"));
  const second = label ?? rest[0];
  if (!second) {
    console.error("Compare with what? Give --label for a new run, or a second saved run's name.");
    process.exit(1);
  }
  const a = JSON.parse(fs.readFileSync(fileFor(compare), "utf8"));
  const b = JSON.parse(fs.readFileSync(fileFor(second), "utf8"));
  const pad = (s, n) => String(s).padEnd(n);
  const lpad = (s, n) => String(s).padStart(n);
  for (const key of Object.keys(b)) {
    if (!a[key]) continue;
    console.log(`\n${key}`);
    console.log(`  ${pad("", 46)}${lpad(compare.replace(/\.json$/, ""), 12)}${lpad(second.replace(/\.json$/, ""), 12)}${lpad("change", 10)}`);
    for (const [name, after] of Object.entries(b[key])) {
      const before = a[key][name];
      if (typeof before !== "number") continue;
      const change = before ? `${after <= before ? "" : "+"}${Math.round(((after - before) / before) * 100)}%` : "";
      console.log(`  ${pad(name, 46)}${lpad(before, 12)}${lpad(after, 12)}${lpad(change, 10)}`);
    }
  }
}

if (!label && !compare) {
  console.log("Give --label <name> to run the bench, and/or --compare <name> to compare runs. See the top of scripts/perf.mjs.");
}
