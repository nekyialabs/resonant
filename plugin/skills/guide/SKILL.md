---
name: guide
description: How to look after Resonant, the web page the person uses to talk to you (run it, check it, update it, fix it, tune its hearing, pair a machine, find its files) and how its code fits together. Use when something in Resonant isn't working, when they ask what Resonant can do or how a part of it works (the HUD, Home, Keep, routines, voice), or before you change its code or its settings.
---

# Looking after Resonant

Resonant is the page the person talks to you through, running on their own computer. You already know how to live in it: the room you read when a session starts, and the HUD that comes with their messages. This guide is for the other job, which is keeping it running and helping it change.

The details are in Resonant's own docs, so this page only says where to look. Read the one page the job needs, not all of them.

## Find Resonant's folder first

Every path below starts from Resonant's folder: the one with `ecosystem.config.cjs` and a `package.json` named `resonant`.

- **In a Resonant session**, `mcp__resonant__space` names it, with the version and where its data is.
- **Anywhere else** (a terminal, or when Resonant is down), it's usually `C:\resonant` or `~/resonant`. `pm2 describe resonant` shows it as the script path, if PM2 is running.

The docs in that folder match the version running there. Trust them over this page, and over what you remember. If something seems impossible, check the code before you tell the person so.

## Where to look

| The job | Read |
| --- | --- |
| Check it's running, update it, restart it, tune hearing to their voice, back up Keep | [docs/for-your-agent.md](../../../docs/for-your-agent.md) |
| The page won't open, a phone can't connect, sessions fail, notifications don't come | [docs/troubleshooting.md](../../../docs/troubleshooting.md) |
| Install it, or move from an older version | [docs/install.md](../../../docs/install.md), [docs/updating.md](../../../docs/updating.md) |
| What you're told about Resonant: the room, the tool guides, `space` | [docs/agents.md](../../../docs/agents.md) |
| The HUD (`<resonant-hud>`): what a line means, when it comes, turning one off | [docs/hud.md](../../../docs/hud.md) |
| What the page can do, day to day | [docs/using-resonant.md](../../../docs/using-resonant.md), [docs/getting-started.md](../../../docs/getting-started.md) |
| Home and Command, and your tools for them | [docs/home.md](../../../docs/home.md) |
| Keep: the Ledger, the Shelf, the Sticker book | [docs/keep.md](../../../docs/keep.md) |
| The side panel, artifacts, Preview | [docs/workbench.md](../../../docs/workbench.md) |
| Voice messages, songs, your voice, the voice server | [docs/hearing.md](../../../docs/hearing.md) |
| Another computer or a server | [docs/machines.md](../../../docs/machines.md) |
| Their phone, and the iPhone app | [docs/phone.md](../../../docs/phone.md), [docs/iphone-app.md](../../../docs/iphone-app.md) |
| Change the code | [docs/architecture.md](../../../docs/architecture.md), then [CONTRIBUTING.md](../../../CONTRIBUTING.md) |
| Build an app on its message feed | [docs/feed.md](../../../docs/feed.md) |
| A setting that needs a restart | [.env.example](../../../.env.example) |

## Rules that hold everywhere

- **Never start, resurrect or kill the PM2 daemon from a session.** Restarting the `resonant` app inside a PM2 that's already running is fine. If PM2 is down, `docs/for-your-agent.md` says how the system starts it.
- **Tell the person before you restart Resonant.** It closes their open sessions, yours too if you're in one.
- **Never edit Claude Code's transcripts** in `~/.claude/projects/`.
- **Never show, commit or share `.env`.** It holds the password and keys.
- **Never open Resonant to the internet.** Tailscale is how other devices reach it.
- **Never delete anything in `data/` without their clear yes.** It's their Home, Keep, routines and files.
- **Change things through Resonant's tools or its Settings page**, not by editing files in `data/` while it runs.
- **Leave this skill's own files alone.** An edit here gets in the way of the next update.
