<p align="center">
  <img src="docs/banner.png" alt="Resonant" width="720" />
</p>

<p align="center">
  <a href="https://github.com/nekyialabs/resonant/releases/latest"><img src="https://img.shields.io/github/v/release/nekyialabs/resonant?color=5eaba5" alt="Latest release" /></a>
  <a href="https://github.com/nekyialabs/resonant/actions/workflows/ci.yml"><img src="https://github.com/nekyialabs/resonant/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-blue.svg" alt="License: Apache 2.0" /></a>
  <a href="https://docs.anthropic.com/en/docs/claude-code/overview"><img src="https://img.shields.io/badge/Built_for-Claude_Code-d97757.svg" alt="Built for Claude Code" /></a>
  <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-5.9-3178c6.svg" alt="TypeScript" /></a>
  <a href="https://react.dev/"><img src="https://img.shields.io/badge/React-19-61dafb.svg" alt="React" /></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-20.12+-339933.svg" alt="Node.js 20.12 or newer" /></a>
  <img src="https://img.shields.io/badge/Self--hosted-Windows_%7C_Linux-555555.svg" alt="Self-hosted on Windows or Linux" />
</p>

<p align="center"><em>A self-hosted home for you and Claude: an always-on web UI for Claude Code, on your computer and your phone.</em></p>

<p align="center">
  <a href="https://ko-fi.com/codependentai"><img src="https://img.shields.io/badge/Ko--fi-Support%20Us-ff5e5b?logo=ko-fi&logoColor=white" alt="Ko-fi" /></a>
  <a href="https://x.com/codependent_ai"><img src="https://img.shields.io/badge/𝕏-@codependent__ai-000000?logo=x&logoColor=white" alt="X/Twitter" /></a>
  <a href="https://tiktok.com/@codependentai"><img src="https://img.shields.io/badge/TikTok-@codependentai-000000?logo=tiktok&logoColor=white" alt="TikTok" /></a>
  <a href="https://t.me/+xSE1P_qFPgU4NDhk"><img src="https://img.shields.io/badge/Telegram-Updates-26A5E4?logo=telegram&logoColor=white" alt="Telegram" /></a>
</p>

---

Resonant is an always-on web UI that drives Claude Code: it finds the Claude Code sessions already on your computer, lets you pick any of them up in the browser or on your phone, and keeps them running inside its own process. Around the chat it keeps a Home page (Claude's room, orb and notes between you), routines that reach back on their own, and a Keep for the small things of a shared day.

It can also show the sessions of your other machines, each running its own Resonant.

**[Install](docs/install.md)** · **[Getting started](docs/getting-started.md)** · **[On your phone](docs/phone.md)** · **[All the docs](docs/README.md)**

## What it does

- **Your Claude Code sessions, anywhere.** Every session on your computer, in the browser or on your phone, with the same settings, CLAUDE.md files, MCP servers and plugins as the terminal.
- **A calm conversation.** Replies stream in as Claude writes them; tool calls fold away until you want them. Approve or deny steps inline, react, reply to a message, go back and edit from any point.
- **A workbench beside the chat.** Diffs you can comment on, a real terminal, the session's files, a live preview of what Claude is building, and artifacts Claude makes for you.
- **Git from the page.** Commit, push and open pull requests, and try two or three approaches at once in worktrees.
- **Routines that reach back.** Prompts on a schedule, timers, and watchers ("I've been away for two hours"), set up by you or by Claude.
- **Voice messages Claude can hear.** Resonant listens on your machine: the words, how they were said, and the sounds around them. It can be tuned to your voice.
- **Home, Command and Keep.** A room for the two of you, the machine at a glance, and the records of a shared day.
- **More than one machine.** Pair a second PC or a VPS and see all their sessions in one place.
- **On your phone.** Add it to the home screen, with notifications when Claude needs you.

## Get started

You need a computer with [Claude Code](https://code.claude.com/docs/en/setup) installed and signed in (run `claude` once), and Git. The installers add Node.js and PM2 if they're missing. For your phone, you'll also want [Tailscale](https://tailscale.com/download).

**Windows**, in PowerShell (a normal window, not as administrator):

```powershell
git clone https://github.com/nekyialabs/resonant.git C:\resonant
cd C:\resonant
powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1
```

**Linux** (made for Ubuntu; a headless server is fine), as your normal user:

```bash
git clone https://github.com/nekyialabs/resonant.git ~/resonant
cd ~/resonant && bash scripts/install-linux.sh
```

**macOS**, or by hand on any system: see [Install by hand](docs/install.md#install-by-hand-macos-or-any-system).

The installer prints a password. Open **http://127.0.0.1:3199** on the same computer, or the `https://….ts.net` address it printed from your phone, and sign in with it. Then read [Getting started](docs/getting-started.md).

The full walk-through, with what each step does, is in [Install](docs/install.md).

## Documentation

**Start here**

- [Install](docs/install.md): what you need, the installers, installing by hand, and signing in
- [Getting started](docs/getting-started.md): your first few minutes, approvals and modes, the settings worth a look
- [Use Resonant on your phone](docs/phone.md): Tailscale, the home screen app, notifications, passkeys
- [Updating](docs/updating.md): new versions of Resonant and Claude Code, and coming from Clod or Resonant 3
- [Troubleshooting](docs/troubleshooting.md): when something isn't working

**Using Resonant**

- [Using Resonant](docs/using-resonant.md): the whole app, day to day
- [Home and Command](docs/home.md): Claude's room, notes between you, and the machine at a glance
- [Keep](docs/keep.md): the Ledger, the Shelf and the Sticker book
- [The Workbench side panel](docs/workbench.md): Diff, Terminal, Files, Preview, Library and artifacts
- [Hearing audio](docs/hearing.md): how Resonant listens for Claude, and tuning it to your voice
- [More than one machine](docs/machines.md): pairing a second PC or a VPS

**For your agent**

- [For your agent](docs/for-your-agent.md): a page to point your Claude at, so it can help look after Resonant
- [What the agent knows about Resonant](docs/agents.md): the guide and tools every session gets

**For contributors**

- [Contributing](CONTRIBUTING.md): setting up, checks and house rules
- [How Resonant is built](docs/architecture.md): how the parts fit together, and every file
- [`.env.example`](.env.example): every setting, with what it does

## Resonant 4 is a new system

Version 4 is a rewrite. Resonant 3 was its own companion app on the Claude Agent SDK; Resonant 4 is built around Claude Code itself, and almost everything underneath changed. **If you run Resonant 3, updating to 4 is not an upgrade in place:** it's a different app, with different settings and a different data folder. Resonant 3's memory database, identity file, threads, Discord and Telegram, Google integrations, House Outlook, theme editor and `res` CLI are gone in 4.

Resonant 3 stays available on the [`v3` branch](https://github.com/nekyialabs/resonant/tree/v3) and in its releases (v3.0.0 and earlier). If Resonant 4 is started in a folder that still holds a Resonant 3 install, it stops and says so instead of starting. How to move, or stay: [Coming from Resonant 3](docs/updating.md#coming-from-resonant-3).

## Requirements

- Windows, Linux or macOS. The installers cover Windows and Ubuntu.
- Node.js 20.12 or newer (`node --version`). The installers install it if it's missing.
- Claude Code signed in on the same computer, as the same user (run `claude` once and log in), or `ANTHROPIC_API_KEY` set in `.env`.
- Optional: [Tailscale](https://tailscale.com), to reach Resonant from your phone and other machines.

## Credits

Built on the [Claude Agent SDK](https://docs.claude.com/en/api/agent-sdk/overview). Ideas from Resonant 3 and [T3 Code](https://github.com/pingdotgg/t3code). Resonant is not affiliated with T3 Code, or with Anthropic.

Licensed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) and [THIRD_PARTY.md](THIRD_PARTY.md).
