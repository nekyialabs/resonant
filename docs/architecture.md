# How Resonant is built

[Resonant docs](README.md) › How Resonant is built

A map for someone about to change Resonant: how the parts fit together, where a change usually goes, and [every file](#every-file). To set up and run the checks, see [Contributing](../CONTRIBUTING.md).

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
2. **Opened.** The page asks for the saved messages over HTTP and subscribes to the session over the WebSocket. `server/transcript-items.ts` (which the page imports through `web/src/transcript.ts`) turns saved lines and live messages into the same list of things to show, so a reloaded page and a live one look alike. An app that would rather not read Claude Code's messages itself uses the ready-made message feed instead (`feed.ts`, see [The message feed](feed.md)).
3. **Resumed.** The first message sent creates a `Runner` (`runner.ts`). It starts Claude Code through the SDK with `resume`, keeps an input queue open so the process stays loaded between turns, and streams every SDK message to the hub. `RunnerRegistry` closes idle runners after `IDLE_CLOSE_MINUTES`.
4. **Asking.** When Claude Code wants to use a tool, the SDK calls `canUseTool`. The runner turns that into a permission request, the hub sends it to every page watching the session, and the first answer wins (`answers.ts` handles questions and "Allow always").
5. **Joining mid-turn.** A page that opens while Claude is working gets `turnMessages`, everything streamed since the turn began, so it catches up without reading the transcript again.

## Server areas

| Area                        | Files                                                                                  | Notes                                                                                                                                   |
| --------------------------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Sign-in                     | `auth.ts`, `passkeys.ts`                                                               | Password plus signed cookie; passkeys are optional. Every `/api` route but sign-in itself sits behind `requireAuth`.                    |
| Live sessions               | `hub.ts`, `runner.ts`, `protocol.ts`, `prompt.ts`                                      | The only place that starts Claude Code.                                                                                                 |
| The SDK                     | `sdk.ts`, `claude-code.ts`, `versions.ts`                                              | Always import SDK functions from `sdk.ts`, never from the package, so an update installed from Settings is the one that runs.           |
| Tools Resonant gives Claude | `artifacts.ts`, `gif-tool.ts`, `clod-tools.ts`, `routine-tools.ts`, `home-tools.ts`, `agent-space.ts` | In-process MCP servers added to every session. What Claude is told about them is in [agents.md](agents.md).                             |
| What the agent is told      | `agent-guide.ts`, `hud.ts`, `hud-parts.ts`, `plugin/`                                  | The room it reads once, the HUD that comes with a message, and the guide skill. See [agents.md](agents.md) and [hud.md](hud.md).        |
| Side panel                  | `workbench.ts`, `changes.ts`, `preview.ts`, `preview-check.ts`, `preview-network.ts`, `library.ts` | See [workbench.md](workbench.md).                                                                                                       |
| Mods                        | `mods.ts`, `surface.ts`                                                                | `surface.ts` is the only file that uses the SDK's undocumented display-surface protocol. Keep it that way.                              |
| Routines                    | `orchestrator.ts`, `conditions.ts`, `routines-routes.ts`                               | Timers and watchers that start sessions on their own.                                                                                   |
| Home                        | `home.ts`, `home-routes.ts`                                                            | See [home.md](home.md).                                                                                                                 |
| Other machines              | `machines.ts`, `peers.ts`, `pair.ts`                                                   | A paired machine is another Resonant; this one relays `/api/m/<id>/...` and `/ws?machine=<id>` to it. See [machines.md](machines.md).   |
| Hearing                     | `hearing.ts`, `listen/`, `voice-server-routes.ts`, `cloud-voice*.ts`, `cloud-audio.ts`, `cloud-song.ts`, `usual.ts` | Audio for Claude; models in a process that exits when idle, or a voice server first (`listen/remote.ts`), or OpenRouter first when the cloud is on (`listen/cloud.ts`). See [hearing.md](hearing.md). |
| Settings                    | `config.ts`, `clod-settings.ts`                                                        | `config.ts` reads `.env` at start; `clod-settings.ts` is what Settings changes while running.                                           |

## Where things are saved

Resonant never writes into `~/.claude` except through Claude Code itself. Its own state lives in `data/` next to the code, one file or folder per feature: `settings.json`, `pins.json`, `reactions.json`, `context.json`, `hud.json` (what the agent's HUD told already), `routines.json`, `home.json`, `passkeys.json`, `pairing.json`, `trusted-folders.json`, `voice-server.json`, `cloud-voice.json`, `gifs.json` (the KLIPY key), `usual.json`, and the folders `library/`, `sent-files/`, `backdrops/`, `chat-audio/`, `hearing/`, `cloud-voice/` (a voice sample, if one is set) and `claude-code/` (a Claude Code update made from Settings). `data/` is ignored by git and kept through updates.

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
- `test/fake-claude/claude.mjs`: a stand-in Claude Code that answers from a script ("You said: …" to anything, and it asks to run a command when the message says "permission"), so no test needs a sign-in or spends anything. Tests point Resonant at it with `RESONANT_CLAUDE_PATH`.

CI (`.github/workflows/ci.yml`) runs ESLint on the changed files, then the type check, server tests, build and page tests on Linux and Windows.

## Every file

The main files, and what each one is for.

```
server/
  index.ts           HTTP routes, static page, WebSocket upgrade
  compress.ts        sends text answers packed (gzip or brotli), but never files Claude sent
  config.ts          .env and defaults
  auth.ts            password gate and signed session cookie
  passkeys.ts        passkey sign-in (WebAuthn) and the list in Settings › General
  sdk.ts             the Agent SDK, loaded once: the repository's or an update (claude-code.ts)
  claude-code.ts     where the built-in Claude Code comes from, and the checks an update passes
  versions.ts        /api/versions: what each copy of Claude Code runs, and updating it
  sessions.ts        lists sessions and reads history through the Agent SDK
  transcripts.ts     reads Claude Code's JSONL transcripts
  transcript-events.ts  reads a transcript once, then only its new lines, skipping lines a reader doesn't need
  transcript-items.ts   turns saved and live messages into things to show; shared with the page, like
                     agent-view.ts (a subagent's state) and sent-ref.ts (a file Claude sent)
  feed.ts            the message feed: those things as ready-made rows for an app (docs/feed.md);
                     feed-routes.ts its history, feed-live.ts its live events
  runner.ts          one live Claude Code session: prompt queue, steering, streaming, permissions
  hub.ts             WebSocket routing between pages and live sessions
  protocol.ts        message types shared with the page
  prompt.ts          a message plus its files, as one prompt
  models.ts          the model list and session settings
  folders.ts         folders for New session: recent, search, browse, git branch
  pins.ts            pinned sessions
  usage.ts           tokens and cost per session
  search.ts          full-text search across transcripts
  extras.ts          /api/usage and /api/search
  workbench.ts       side panel routes: changes, revert, files, open in editor
  changes.ts         what a session changed, file by file, read incrementally
  artifacts.ts       the artifact, preview, react, send_file, background and gif tools every session gets
  backdrops.ts       each conversation's background picture (data/backdrops/); backdrop-routes.ts its /api routes
  sent-files.ts      files Claude sent: the copies in data/sent-files and /api/sent/:id
  gif-tool.ts        the gif tool: search, then send one; gif-search.ts asks an open page to do the
                     searching (KLIPY wants it done there), gif-ref.ts is how a GIF is written down,
                     shared with the page, and gifs.ts keeps the key (data/gifs.json, /api/gifs)
  reactions.ts       reactions to messages, both ways (data/reactions.json), and finding a prompt
  regenerate.ts      the last turn, for Regenerate
  aside.ts           /btw: a side question answered from the conversation, never added to it
  rewind.ts          Edit from here: where a message sits, waiting rewinds, copies for Undo
  context.ts         how full a session's context window and what fills it (data/context.json), its words in the HUD and the context tool's answer
  agent-guide.ts     what the agent is told once: the room, and a guide line for every tool
  agent-space.ts     the room as it reads on this machine, and the space tool's look around
  hud.ts             the agent's HUD: when it comes and what was told (data/hud.json, /api/hud)
  hud-parts.ts       what each line of the HUD says
  home-note.ts       when the agent's side of Home has gone stale, for the HUD
  keep-note.ts       door greetings, and whether the HUD has the day in Keep
  hidden-notes.ts    takes the HUD (and the lines before it) out of what a page is sent
  chat-routes.ts     /api routes for reactions, the context gauge and keeping a reply
  artifact-theme.ts  Resonant's colours and fonts for artifacts rendered on the server
  preview.ts         the preview port: tickets, the dev server proxy, session folders
  preview-check.ts   Claude's preview check: screenshot and errors from a headless browser
  preview-network.ts what a checked page may reach, and the proxy that holds it to that
  browser.ts         the shared headless browser (Playwright's, Chrome or Edge)
  library.ts         artifact library, pins and notes for Claude (data/library)
  library-routes.ts  /api routes for the library
  mods.ts            mod status lines, "/" command lists, and the plugins every session loads
  extensions.ts      MCP servers, skills, agents and plugins Claude Code would load, for Settings
  mcp-info.ts        what the page may see of an MCP server's config (no secrets)
  claude-cli.ts      runs the built-in Claude Code's `claude mcp` and `claude plugin` commands
  surface.ts         mod panes, dialogs, widgets, placed rows, bands, tool-row drawings and themes:
                     the only file using the SDK's internal surface protocol
  orchestrator.ts    routines, timers and watchers: scheduling, waiting, run log
  conditions.ts      what a watcher waits for (away, back, time window, days)
  routines-routes.ts /api/routines
  routine-tools.ts   the routines tools Claude gets in every session
  clod-settings.ts   this machine's settings (data/settings.json)
  machines.ts        paired machines: pairing, the relay to /api/m/<id>/ and /ws?machine=<id>
  peers.ts           this machine's side: pairing codes and peer keys other machines sign in with
  pair.ts            the `npm run pair` command
  push.ts            web push: notifications for approvals and finished turns, and the device list
  bark.ts            the same notifications for the iPhone app, encrypted and sent through the Bark app
web/src/
  App.tsx            sign-in, sidebar, new session, routing
  SessionView.tsx    a session: header, transcript, approvals, composer
  transcript.ts      the conversation as the timeline groups it (reading messages: server/transcript-items.ts)
  api.ts             calls to the server (any machine)
  components/        Composer, Timeline, ToolRow, SidePanel and its tabs, Mods, Routines, Usage,
                     CommandPalette, NewSession, Machines and more
  components/ui/     shared pieces: Tooltip, toast with Undo, Select, Skeleton, Empty, ActionSheet
  settings/          the Settings dialog, one file per section (sections.tsx lists them)
  workbench.ts       side panel state
  mobile.ts          phone keyboard, drawer swipe, long press
  passkeys.ts        passkey sign-in and management in the browser
  sessionActions.ts  palette actions the open session adds (pickers, Mods section)
  machines.ts        every machine's sessions, with offline machines' last list remembered
  shortcuts.ts       keyboard shortcuts
  tips.ts            paced one-time tips (one a day at most), as an explicit state machine
  places.ts          where you were in each session, so it opens there again
  pwa.ts             install, service worker and notifications on this device
web/public/
  sw.js              service worker: file cache and notifications
  manifest.webmanifest, icons/   what a phone needs to install Resonant
test/
  *.test.ts          server tests
  e2e/               page tests and the server they run against
  fake-claude/       the stand-in Claude Code
scripts/             installers for Linux and Windows, and the Windows logon task
docs/                the documentation; docs/README.md lists every page
```
