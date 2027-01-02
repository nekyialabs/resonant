# Contributing to Resonant

Thanks for helping. This page covers setting up, the checks a pull request goes through, and the few house rules that keep Resonant consistent. For how the code fits together, read [docs/architecture.md](docs/architecture.md) first.

## Set up

You need Node.js 20.12 or newer and git. You don't need Claude Code signed in to work on Resonant: the tests use a stand-in.

```sh
npm install
cp .env.example .env      # set APP_PASSWORD to anything
npm run build
npx playwright install chromium   # once, for the page tests
```

Then, while working:

```sh
npm run dev        # the server, reloading on save (http://127.0.0.1:3199)
npm run dev:web    # the page with hot reload at http://localhost:5173, forwarding to the server
```

To try Resonant against a real Claude Code, sign in with `claude` once on the same computer. Resonant lists your real sessions from `~/.claude/projects`, so use a test folder when you start new ones.

## Before you open a pull request

Run what CI runs:

```sh
npm run lint:changed   # ESLint (and a Prettier note) on the files you changed
npm run sizes          # no source file too big
npm run check          # type check, server and page
npm test               # server tests
npm run build
npm run test:e2e       # page tests, against the build
```

To run one page test file: `npx playwright test test/e2e/chat.spec.ts`. To run one server test file: `node --import tsx --test test/chat.test.ts`.

The hearing and speech tests skip themselves unless their models are downloaded; CI downloads them, so you don't have to.

## Lint and formatting

- **File sizes** (`scripts/file-sizes.mjs`) warn at 800 lines and fail at 1,500. See "Small files" below.
- **ESLint** (`eslint.config.js`) checks TypeScript and the React hooks rules. CI runs it on the files a pull request changes, so older code is held to it once someone edits it. Errors fail the check; warnings show on the pull request but don't block it. `npm run lint` checks everything.
- **Prettier** (`.prettierrc.json`) is advisory for now: CI notes changed files it would format differently, and `npm run format:changed` tidies them. Please don't reformat files you aren't otherwise changing. The whole code base gets one formatting pass at a quiet moment, after which Prettier becomes a required check.

## House rules

**Words in the interface.** Write labels, notes and errors in plain, friendly English that someone who doesn't code would understand. Say what happened and what to do next. Avoid jargon, ids and stack traces in anything a person sees; put details behind a "Details" or in Diagnostics.

**Anything you can see gets screenshots.** A pull request that changes how Resonant looks includes screenshots in dark and light, on a desktop and on a phone-sized screen (Playwright's Pixel 7 is fine).

**Accessibility.** New screens must pass the axe scan in `test/e2e/a11y.spec.ts` and work from the keyboard. If you add a view, add it to that scan.

**Phones.** Every feature works on a phone. A new button in the session header must fit the phone rules (on a narrow screen it moves into the details sheet rather than crowding the bar).

**Speed.** Streaming must stay inside the budget in `test/e2e/streaming.spec.ts`. Don't make every message redraw when only the live reply changed: each row in the conversation redraws only when its items are new or were changed in place, so a change to an item that's already shown goes through `Transcript.touch` in `web/src/transcript.ts`. For a change that could make the page slower, run the speed bench on main and on your branch and put both in the pull request: `npm run build`, then `npm run perf -- --label main` on main and `npm run perf -- --label mine --compare main` on your branch (more at the top of `scripts/perf.mjs`).

**Small files.** A source file over 800 lines gets a warning, and one over 1,500 fails the check (`npm run sizes`, also part of `npm run lint`). The few files already past 1,500 are listed in `scripts/file-sizes.json` with the most lines each may have, and that list only shrinks: a listed file can't grow, and nothing new goes on it. When a file gets big, split it by what each part does, the way Keep is split by shelf (`server/keep-*.ts`, `web/src/components/Keep*.tsx`). `App.tsx`, `Home.tsx` and `SessionView.tsx` are already large: put new logic in its own file or hook and keep the change to them small.

**One state machine for anything with phases.** Sending, reconnecting, a sheet opening, an import: anything that moves through steps has one type listing its states, and one function `step(state, event)` that returns the next state and what to do because of it (its effects). No piles of `loading`, `pending` and `dismissed` flags that can contradict each other. The function does no work itself: it doesn't fetch, write or set timers. The code around it carries out the effects and feeds the results back in as events. That keeps every transition in one place and easy to test with plain server-style tests, no browser needed.

```ts
type State = { kind: "idle" } | { kind: "saving"; id: string } | { kind: "failed"; id: string; why: string };
type Event = { kind: "save"; id: string } | { kind: "saved" } | { kind: "error"; why: string } | { kind: "retry" };
type Effect = { kind: "send"; id: string };

export function step(s: State, e: Event): [State, Effect[]] {
  switch (e.kind) {
    case "save":
      return s.kind === "saving" ? [s, []] : [{ kind: "saving", id: e.id }, [{ kind: "send", id: e.id }]];
    case "saved":
      return [{ kind: "idle" }, []];
    case "error":
      return s.kind === "saving" ? [{ kind: "failed", id: s.id, why: e.why }, []] : [s, []];
    case "retry":
      return s.kind === "failed" ? [{ kind: "saving", id: s.id }, [{ kind: "send", id: s.id }]] : [s, []];
  }
}
```

In a component, `useReducer` holds the state, and an effect carries out what `step` asked for. New code follows this rule; older code moves to it when it's next reworked.

**Tell the agent too.** A new tool, or anything new the agent can see, comes with what the agent is told about it in the same pull request. Describe it by what the person gets: what they see, hear or find. See [Adding a tool or a feature](docs/agents.md#adding-a-tool-or-a-feature). The tests fail when a tool has no guide line.

**Claude Code, not the API.** Resonant drives Claude Code through the Claude Agent SDK and never calls the Claude API directly. Import SDK functions from `server/sdk.ts`, not from the package.

**Safety.** Everything under `/api` sits behind sign-in. Treat file paths, page content and anything from a session as untrusted. Don't log secrets, and don't send personal details to outside services.

**Dependencies.** Prefer none. If you need one, it must have a permissive licence (MIT, Apache-2.0, BSD or ISC). No GPL or AGPL code in the repository. A test-only tool under a file-level licence like MPL-2.0 is fine as long as it never ships in Resonant. Say in the pull request why the dependency is worth it.

**Tests.** A fix comes with a test that failed before it. A feature comes with server tests for its logic and a page test for the main path. Never skip or loosen a test to make CI pass.

## Pull requests

- One change per pull request. Keep unrelated tidying out; it makes review and merging harder.
- Title it by what changes for the person using Resonant ("Sidebar: one section per machine"), not by the code.
- Fill in the template: what changed, how you checked it, and screenshots for anything visible.
- Update the page in `docs/` that describes the feature ([Using Resonant](docs/using-resonant.md) for most of the app). A new page goes in the lists in [docs/README.md](docs/README.md), the README's Documentation section and the agent's guide (`plugin/skills/guide/SKILL.md`; a test checks that one).

## Reporting a problem

Open an issue with the bug template. Include your system, how Resonant runs (PM2, `npm start`, the installer), the Claude Code version from Settings › Claude Code, and what Settings › Diagnostics shows if it's there.

For a security problem, please don't open a public issue. Email the maintainers privately at [hello@nekyialabs.com](mailto:hello@nekyialabs.com) instead.
