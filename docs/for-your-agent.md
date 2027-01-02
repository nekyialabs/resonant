# For your agent

[Resonant docs](README.md) › For your agent

This page is written for the Claude (or other agent) that helps you look after Resonant. Point it here: "Read docs/for-your-agent.md in Resonant's folder." It covers where things are, the jobs it can do for you, and the few things it must not do.

A session Resonant starts already knows the room it's in, gets a [HUD](hud.md) with the person's messages, and has the `/resonant:guide` skill, which leads to this page (see [What the agent knows about Resonant](agents.md)). This page is the practical side: running, updating and tuning Resonant itself.

## Where things are

| What | Where |
| --- | --- |
| Resonant's folder | In a Resonant session, `mcp__resonant__space` names it, with the version. Otherwise it's wherever it was cloned, often `C:\resonant` or `~/resonant`. The folder with `ecosystem.config.cjs` and `package.json` named `resonant` |
| Settings that need a restart | `.env` in that folder (`.env.example` explains every one). Holds `APP_PASSWORD`: don't repeat it in chat unless the person asks |
| Settings changed from the page | `data/settings.json`, one per machine. Prefer Settings in the page over editing it |
| Everything else Resonant keeps | `data/`: `routines.json`, `home.json`, `keep/`, `hud.json` (what the [HUD](hud.md) told already), `library/`, `sent-files/`, `chat-audio/` (voice messages and audio sent in chat), `hearing/` (models), `claude-code/` (a Claude Code update made from Settings), `logs/server.log` |
| Claude Code's sessions | `~/.claude/projects/`, owned by Claude Code. Read them, never edit them |
| How the code fits together | [How Resonant is built](architecture.md) |

Resonant writes its `data/` files while it runs. Change things through Resonant's own tools or the page where there is one; if you must edit a file by hand, stop Resonant first (`pm2 stop resonant`) and start it after (`pm2 start resonant`).

## Jobs you can do

**Check it's running.** `pm2 status` should show `resonant` as `online`. `curl -s http://127.0.0.1:3199/api/me` answers when it's up (use the `PORT` from `.env` if it's set). `pm2 logs resonant --lines 100 --nostream` shows recent output, and `data/logs/server.log` keeps the server's log.

**Update it.** In Resonant's folder: `git pull`, `npm ci`, `npm run build`, `pm2 restart resonant`. On Windows, if `npm ci` fails with EPERM or EBUSY, stop Resonant first (`pm2 stop resonant`), run `npm ci` and `npm run build`, then `pm2 start resonant`. If you're running inside Resonant, the restart ends your turn: that's expected. Tell the person before you restart, since their open sessions close too. More in [Updating](updating.md).

**Tune hearing to their voice.** If voice messages come out with the wrong words, find the speech model that understands them best:

```
npm run try-speech -- data/chat-audio/<one of their voice messages>
```

It writes the recording down with every speech model already on the machine, plus the recommended one, side by side with how long each took. Name models to try others (`tiny`, `base`, `small`, `small.en`, `turbo`, `parakeet`), for example `npm run try-speech -- <file> small.en turbo`; models not on the machine download first. `--all` tries every one (a few GB the first time). Show the person the results, and let them pick in Settings › Hearing › Speech to text. More in [Hearing audio](hearing.md#tuning-it-to-your-voice).

**Pair another machine.** On the machine to be reached, `npm run pair` prints a link that works once, for 10 minutes. The person pastes it into Settings › Machines on their main Resonant. `npm run pair -- list` and `npm run pair -- revoke <id>` manage who holds a key. See [More than one machine](machines.md).

**Back up Keep.** `npm run keep -- export <folder>` writes Keep's records as plain files; `npm run keep -- import <folder>` reads them back and never overwrites a record. See [Keep](keep.md).

**Help with a bug report.** Settings › Diagnostics › Copy report gathers versions, how Resonant last stopped and recent errors. Issues go to [github.com/nekyialabs/resonant/issues](https://github.com/nekyialabs/resonant/issues).

## Things not to do

- **Never start the PM2 daemon yourself** (`pm2 start`, `pm2 resurrect`) when PM2 isn't already running, and never `pm2 kill` it. PM2 would then belong to your app's process, and Resonant would stop when that app closes. Restarting the `resonant` app inside a running PM2 is fine. If PM2 is down, start it the way the system does at log-in: on Windows `Start-ScheduledTask -TaskName Resonant`, on Linux `sudo systemctl start pm2-$USER`.
- **Don't edit Claude Code's transcripts** in `~/.claude/projects/`. Resonant reads them as they are.
- **Don't commit or share `.env`.** It holds the password and any keys.
- **Don't open Resonant to the internet.** It listens on `127.0.0.1` by design; Tailscale is how other devices reach it. Leave `HOST=127.0.0.1` unless the person knows why not.
- **Don't delete `data/`** or anything in it without the person's clear yes. It's their Home, Keep, routines and files.
