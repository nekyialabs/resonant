#!/usr/bin/env node
// A stand-in for the GitHub command line (gh), for tests. Resonant uses it when RESONANT_GH_PATH names it
// ("node test/fake-gh.mjs"). Pull requests live in a JSON file (FAKE_GH_STATE), keyed by branch:
//   gh auth status ...                 succeeds, unless FAKE_GH_SIGNED_OUT is set
//   gh pr view <branch> --json ...     prints the branch's pull request, or fails if there is none
//   gh pr create --title --body --base --head [--draft]
//                                      records one (number 57 and up) with two checks running and
//                                      one passed, and prints its URL
import fs from "node:fs";

const args = process.argv.slice(2);
const state = process.env.FAKE_GH_STATE;
const read = () => {
  try {
    return JSON.parse(fs.readFileSync(state, "utf8"));
  } catch {
    return {};
  }
};
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

if (args[0] === "auth" && args[1] === "status") {
  if (process.env.FAKE_GH_SIGNED_OUT) {
    console.error("You are not logged into any GitHub hosts. To log in, run: gh auth login");
    process.exit(1);
  }
  console.log("github.com\n  ✓ Logged in to github.com account seed-gardener");
  process.exit(0);
}

if (args[0] === "pr" && args[1] === "view") {
  const pr = read()[args[2]];
  if (!pr) {
    console.error(`no pull requests found for branch "${args[2]}"`);
    process.exit(1);
  }
  console.log(JSON.stringify(pr));
  process.exit(0);
}

if (args[0] === "pr" && args[1] === "create") {
  const all = read();
  const head = flag("--head");
  if (all[head]) {
    console.error(`a pull request for branch "${head}" into branch "${flag("--base")}" already exists:\n${all[head].url}`);
    process.exit(1);
  }
  const number = 57 + Object.keys(all).length;
  all[head] = {
    number,
    url: `https://github.com/seed-gardener/seed-shop/pull/${number}`,
    title: flag("--title"),
    state: "OPEN",
    isDraft: args.includes("--draft"),
    baseRefName: flag("--base"),
    statusCheckRollup: [
      { __typename: "CheckRun", name: "check (Linux)", status: "IN_PROGRESS", conclusion: "", detailsUrl: "https://github.com/seed-gardener/seed-shop/actions/runs/1" },
      { __typename: "CheckRun", name: "check (Windows)", status: "QUEUED", conclusion: "", detailsUrl: "https://github.com/seed-gardener/seed-shop/actions/runs/2" },
      { __typename: "StatusContext", context: "licence/cla", state: "SUCCESS", targetUrl: "https://example.com/cla" },
    ],
  };
  fs.writeFileSync(state, JSON.stringify(all, null, 2));
  console.log(all[head].url);
  process.exit(0);
}

console.error(`fake gh: unknown command: ${args.join(" ")}`);
process.exit(1);
