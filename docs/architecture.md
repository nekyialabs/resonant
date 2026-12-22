# How Resonant is built

A map for someone about to change Resonant. The README's Layout section lists every file; this page explains how the parts fit together and where a change usually goes.

## The big picture

```
 browser or phone                       this computer
┌──────────────────┐   HTTP /api/...   ┌───────────────────────────────────────────────┐
│ web/src (React)  │ ────────────────▶ │ server/index.ts   Express routes, sign-in     │
│                  │                   │                                               │
│ api.ts           │   WebSocket /ws   │ hub.ts            pages ⇄ live sessions        │
│ App.tsx          │ ◀═══════════════▶ │   └ runner.ts     one live Claude Code session │
│ SessionView.tsx  │                   │       └ sdk.ts    the Claude Agent SDK         │
└──────────────────┘                   │            └ Claude Code process               │
                                       │                                               │
                                       │ ~/.claude/projects   Claude Code's transcripts │
                                       │ data/                Resonant's own files          │
                                       └───────────────────────────────────────────────┘
```

Resonant is one Node process. It serves the built page, answers `/api/...` requests, and keeps one WebSocket per open page. It never talks to the Claude API itself: it runs Claude Code through the Claude Agent SDK, so sessions get the same system prompt, settings, CLAUDE.md files, MCP servers and plugins as the `claude` command.

## Two ways the page talks to the server

**HTTP for things that are read once.** The session list, a session's saved messages, settings, usage, search, the side panel's files and diffs. Each area registers its own routes from `server/index.ts` (`registerWorkbench(app)`, `registerHome(app, ...)` and so on), so a new area is usually a new `*-routes.ts` file plus one line there. On the page, `web/src/api.ts` wraps these calls.

**The WebSocket for anything live.** Sending a message, streaming Claude's reply, approvals, questions, queued messages, mod panes. Every message type on that socket is in `server/protocol.ts`: `ClientMessage` is what the page sends, `ServerMessage` is what the server sends. The page imports the same file, so both sides agree on the shapes at type-check time. A new live feature almost always starts with a new message type there.

## A session's life

1. **Listed.** `sessions.ts` and `transcripts.ts` read Claude Code's JSONL transcripts under `~/.claude/projects`. Nothing is running yet.
2. **Opened.** The page asks for the saved messages over HTTP and subscribes to the session over the WebSocket. `web/src/transcript.ts` turns saved lines and live messages into the same list of things to show, so a reloaded page and a live one look alike.
3. **Resumed.** The first message sent creates a `Runner` (`runner.ts`). It starts Claude Code through the SDK with `resume`, keeps an input queue open so the process stays loaded between turns, and streams every SDK message to the hub. `RunnerRegistry` closes idle runners after `IDLE_CLOSE_MINUTES`.
4. **Asking.** When Claude Code wants to use a tool, the SDK calls `canUseTool`. The runner turns that into a permission request, the hub sends it to every page watching the session, and the first answer wins (`answers.ts` handles questions and "Allow always").
5. **Joining mid-turn.** A page that opens while Claude is working gets `turnMessages`, everything streamed since the turn began, so it catches up without reading the transcript again.

## Server areas

| Area                        | Files                                                                                  | Notes                                                                                                                                 |
| --------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Sign-in                     | `auth.ts`, `passkeys.ts`                                                               | Password plus signed cookie; passkeys are optional. Every `/api` route but sign-in itself sits behind `requireAuth`.                  |
| Live sessions               | `hub.ts`, `runner.ts`, `protocol.ts`, `prompt.ts`                                      | The only place that starts Claude Code.                                                                                               |
| The SDK                     | `sdk.ts`, `claude-code.ts`, `versions.ts`                                              | Always import SDK functions from `sdk.ts`, never from the package, so an update installed from Settings is the one that runs.         |
| Tools Resonant gives Claude | `artifacts.ts`, `clod-tools.ts`, `routine-tools.ts`, `home-tools.ts`, `agent-space.ts` | In-process MCP servers added to every session. What Claude is told about them is in [agents.md](agents.md).                           |
| Side panel                  | `workbench.ts`, `changes.ts`, `preview.ts`, `preview-check.ts`, `preview-network.ts`, `library.ts`           | See [workbench.md](workbench.md).                                                                                                     |
| Mods                        | `mods.ts`, `surface.ts`                                                                | `surface.ts` is the only file that uses the SDK's undocumented display-surface protocol. Keep it that way.                            |
| Routines                    | `orchestrator.ts`, `conditions.ts`, `routines-routes.ts`                               | Timers and watchers that start sessions on their own.                                                                                 |
| Home                        | `home.ts`, `home-routes.ts`                                                            | See [home.md](home.md).                                                                                                               |
| Other machines              | `machines.ts`, `peers.ts`, `pair.ts`                                                   | A paired machine is another Resonant; this one relays `/api/m/<id>/...` and `/ws?machine=<id>` to it. See [machines.md](machines.md). |
| Hearing                     | `hearing.ts`, `listen/`                                                                | Audio for Claude; models in a process that exits when idle. See [hearing.md](hearing.md).                                             |
| Settings                    | `config.ts`, `clod-settings.ts`                                                        | `config.ts` reads `.env` at start; `clod-settings.ts` is what Settings changes while running.                                         |

## Where things are saved

Resonant never writes into `~/.claude` except through Claude Code itself. Its own state lives in `data/` next to the code, one file or folder per feature: `settings.json`, `pins.json`, `reactions.json`, `context.json`, `routines.json`, `home.json`, `passkeys.json`, `pairing.json`, `trusted-folders.json`, and the folders `library/`, `sent-files/`, `chat-audio/`, `hearing/` and `claude-code/` (a Claude Code update made from Settings). `data/` is ignored by git and kept through updates.

## The page

- `main.tsx` mounts `App.tsx`, which handles sign-in, the sidebar, routing between Home, a session and the other views, and the keyboard shortcuts.
- `SessionView.tsx` is one open session: header, conversation, approvals, composer and side panel.
- `components/` holds the larger parts (Composer, Timeline, ToolRow, SidePanel and its tabs, Home, Routines, Usage, CommandPalette). `components/ui/` holds small shared pieces (Tooltip, toast, Select, ActionSheet, RowMenu). `settings/` has one file per Settings section.
- Styles are plain CSS files with design tokens (`--text-2`, `--st-approval` and so on) defined in `styles.css` for dark and light. `server/artifact-theme.ts` mirrors the tokens for pages drawn on the server.
- The conversation (`components/Timeline.tsx`) is built from `transcript.ts`, which turns Claude Code's messages into items. Each row redraws only when its items are new or were changed in place (`revOf`), and rows off screen aren't drawn (`content-visibility` in `ui.css`), so a long conversation stays quick while Claude works at the end of it.
- Phones get the same app. `mobile.ts`, `mobile.css` and `topbar.css` handle the narrow screen; any new header button must fit the phone rules described in those files.

`App.tsx` and `SessionView.tsx` are large and many changes touch them. They are due to be split into smaller parts; until then, keep additions to them small and put new logic in its own file.

## Tests

- `test/*.test.ts`: server tests with `node:test`, run on a made-up `~/.claude` and `data/` in a temp folder (`test/helpers.ts`).
- `test/e2e/*.spec.ts`: page tests with Playwright against the built Resonant (`test/e2e/serve.mjs`), on a desktop and a phone-sized screen. They include an accessibility scan with axe and a streaming speed budget.
- `test/e2e/perf.spec.ts`: the speed bench, run by hand with `npm run perf` (`scripts/perf.mjs`). It times named moments as a session opens (`web/src/perfMarks.ts`), pressing "Show earlier", and the page's work during a working turn, at a small and a big conversation size, and compares two runs.
- `test/fake-claude/claude.mjs`: a stand-in Claude Code that answers from a script, so no test needs a sign-in or spends anything.

CI (`.github/workflows/ci.yml`) runs ESLint on the changed files, then the type check, server tests, build and page tests on Linux and Windows.
