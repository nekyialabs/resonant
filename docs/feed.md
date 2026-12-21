# The message feed

[Resonant docs](README.md) › The message feed

The web page reads Claude Code's own messages and works out what to show. An app (the iPhone app, say) doesn't have to: Resonant serves each conversation as **ready-made rows**, one per thing to draw, for the saved history and live. The rows come from the same code the page uses (`server/transcript-items.ts`), so the two never disagree, and when Claude Code changes how it writes messages, the fix goes in once, on the server.

Every route and event below sits behind the same sign-in as the rest of `/api`. For a paired machine, put `/api/m/<machine>` where this page says `/api`, and open the socket at `/ws?machine=<machine>`.

## Version

Every answer and event carries `v: 1`. Adding a field or a new kind of row doesn't change the number: an app skips row kinds it doesn't know and fields it doesn't use. A change an older app couldn't read raises it.

## History

```
GET /api/sessions/<id>/feed                       the newest page
GET /api/sessions/<id>/feed?before=<from>         the page above one already shown
                         &limit=<n>               saved messages read for a page (300 unless asked, 2000 at most)
```

The answer:

| Field       | What it is                                                                                   |
| ----------- | -------------------------------------------------------------------------------------------- |
| `rows`      | The rows, oldest first                                                                       |
| `from`      | Where this page starts, counted in saved messages. Pass it as `before` to get the page above |
| `more`      | There are earlier pages                                                                      |
| `total`     | How many saved messages the conversation has                                                 |
| `busy`      | The session is working now                                                                   |
| `cwd`       | The folder it works in                                                                       |
| `backdrop`  | The conversation's background picture, or null. The picture is at `/api/backdrops/<file>`    |
| `reactions` | Reactions on its messages, by message uuid (the `uuid` of a `you` or `agent` row)            |

A tool call whose result falls on the next page down shows as running on its own page: the newer page has the same row, finished, under the same id.

## Live

Subscribe on the socket with `feed: 1`:

```json
{ "type": "subscribe", "sessionId": "<id>", "feed": 1 }
```

That socket then gets `feed` events in place of the raw `sdk` ones (and a `snapshot` without its `messages`). Everything else on the socket is as the page gets it: `status`, `permission_request`, `backdrop`, `reactions`, `agents`, `queue` and the rest, from `server/protocol.ts`. Straight after subscribing comes a `feed` event with every row of the turn so far, and in `draft` the reply being written at that moment (`reset` with an `append` when there is one).

```json
{ "type": "feed", "sessionId": "<id>", "v": 1, "rows": [ ... ], "removed": [ ... ], "draft": { "append": "..." }, "reload": true }
```

Each part is there only when it has something:

- **`rows`**: new rows and changed ones. Replace a row you have with the same `id`; add the others at the end, in order. A tool call is sent again each time it changes (its result came, it waits on you, a subagent took a step).
- **`removed`**: ids to take away (Regenerate dropped the last turn).
- **`draft`**: Claude's reply as it is written, before its row arrives. `append` adds text; `reset: true` clears it (the reply's row has come, or the turn ended). With both, clear first, then add.
- **`reload`**: fetch the history again (the conversation carried on from an earlier message after Edit from here).

Rows from the history and from the socket share ids for the same message, so an app merges them by id.

## Rows

Every row has `id`, `kind`, `turn` (the id of the row that opened its turn: a prompt, a wake, a "reported back" line) and, when known, `at` (ms since 1970). Paths are under the machine's API base (`/api` or `/api/m/<machine>`).

| `kind`       | What it is                         | Fields                                                                                                                                                                                                                     |
| ------------ | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `you`        | The person's message               | `text`, `pictures` (data: URLs), `files` (names), `heard` (audio as Resonant heard it: `summary`, `words`, `seconds`, `voice`, `path` to play it), `replyTo`, `uuid`                                                       |
| `agent`      | Something Claude said              | `text` (Markdown), `model`, `modelName` ("Opus 5.5"), `uuid`                                                                                                                                                               |
| `thinking`   | Claude's thinking, folded          | `line` (its first line), `text`                                                                                                                                                                                            |
| `tool`       | A tool call, folded to one line    | `toolId`, `name`, `summary` ("npm test"), `state` (`running`, `waiting`, `done`, `failed`, `blocked`), `startedAt`, `endedAt`, `output` (the first 2,000 characters; `cut` when there was more), `blocked`, `ask`, `agent` |
| `question`   | Claude's multiple-choice questions | `toolId`, `questions`, `state`, `ask`, `answer` once answered                                                                                                                                                              |
| `plan`       | Claude's plan (its to-do list)     | `toolId`, `todos` (`content`, `status`)                                                                                                                                                                                    |
| `file`       | A file or voice note Claude sent   | `toolId`, `name`, `mime`, `bytes`, `fileKind` (`image`, `audio`, `video`, `pdf`, `text`, `other`), `path` (`/sent/<id>/<name>`), `voice`, `note`                                                                           |
| `artifact`   | An artifact Claude showed or kept  | `toolId`, `artifactId`, `title`, `type`, `mode`. Its content and versions are at `/api/sessions/<id>/artifacts`                                                                                                            |
| `page`       | A claude.ai page Claude published  | `toolId`, `url`, `action`                                                                                                                                                                                                  |
| `wake`       | A turn nobody typed here           | `source` (`routine`, `task`, `command`, `unseen`), `name`, `why`, `prompt`                                                                                                                                                 |
| `notice`     | A dim line                         | `text`, `source` (a mod's name), `warning`                                                                                                                                                                                 |
| `compact`    | The conversation was compacted     | `before`, `after` (tokens), `auto`, `active` (still compacting), `failed`                                                                                                                                                  |
| `agent_back` | A background agent reported back   | `toolId`, `description`, `status`                                                                                                                                                                                          |
| `end`        | A turn ended (live only)           | `ok`, `text` ("42s · $0.12", or what went wrong), `durationMs`                                                                                                                                                             |

### Approvals and questions

When Claude asks to use a tool, the socket's `permission_request` says which call it's for in `request.toolUseId`, and that call's row turns to `state: "waiting"` with `ask` set to the request's id. Draw the card on that row and answer it with the usual `permission` message. A row's `ask` goes once it's answered.

### Subagents

An Agent call's row has `agent`: `description`, `type`, `model`, `background`, `state`, `steps`, `durationMs`, `tokens`. Its steps stay folded in it; `output` is its report once it has one. For its steps one by one: `GET /api/sessions/<id>/agents/<toolId>`. While it works, the socket's `agents` events say what it's doing now.
