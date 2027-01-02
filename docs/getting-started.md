# Getting started

[Resonant docs](README.md) › Getting started

Resonant is installed and you've signed in (if not, see [Install](install.md)). This page walks through your first few minutes.

- [What you see first](#what-you-see-first)
- [Pick up a session you already have](#pick-up-a-session-you-already-have)
- [Start a new session](#start-a-new-session)
- [When Claude asks before acting](#when-claude-asks-before-acting)
- [Home, Command and Keep](#home-command-and-keep)
- [Five settings worth a look](#five-settings-worth-a-look)
- [Where to next](#where-to-next)

## What you see first

On the left is the **session list**: every Claude Code session on this computer, grouped by folder, newest first. These are the same sessions you'd see with `claude --resume` in a terminal. Resonant found them in Claude Code's own folder; it didn't copy or change them.

On the right, Resonant says "Pick up where you left off", with buttons for your sessions and a new one.

At the top of the list are **Home** and **Command** (more on those below). At the bottom are Routines, Usage and **Settings** (the gear).

## Pick up a session you already have

Click any session in the list. Its conversation opens, as it was. Type a message and press Enter: Resonant picks the session up and Claude answers, with everything it knew before.

The session stays loaded between messages, and closes itself after 30 quiet minutes. You can open it again any time, here or in a terminal.

If a session changed in the last few minutes, it may still be open in a terminal somewhere. Two copies writing to the same session would overwrite each other, so Resonant offers to **continue in a fork** (a copy) instead. Leave that ticked unless you know the terminal is closed.

## Start a new session

Click **New session** (or press `Ctrl Shift O`). Choose the folder Claude should work in: a recent one, a search, a pasted path, or browse. Then write your first message.

Under the message box are three chips:

- **Model**: which Claude model answers.
- **Effort**: how hard it thinks before answering.
- **Mode**: how much Claude may do without asking. See below.

You can attach files and pictures with the paperclip, paste them, or drag them in. Type `@` to point Claude at a file in the folder, and `/` for commands and skills.

## When Claude asks before acting

By default, Claude asks before it runs a command or changes a file, the same as Claude Code in a terminal. The request shows in the conversation with **Allow** and **Deny**. Allow lets that one step run. You can also allow that kind of step for the rest of the session, or Deny and say why, so Claude can try something else.

The **mode** chip changes how much it asks:

| Mode | What it means |
| --- | --- |
| **Ask before acting** | Asks before commands and file changes. The default. |
| **Accept edits** | Changes files without asking; still asks before commands. |
| **Plan** | Looks around and writes a plan, but changes nothing. You choose how to carry on. |
| **Full access** | Does everything without asking. Resonant checks you mean it first. |

The mode is kept per session, on every device.

## Home, Command and Keep

- **Home** is a page for you and Claude, not for work: Claude's room with its orb, a note, how it feels, your own card, notes you leave each other, countdowns, and things Claude made for you. Claude changes it with its home tools. See [Home and Command](home.md).
- **Command** is the machine at a glance: approvals waiting in any session, what's running now, what's coming up, and how much of your plan's 5-hour window is used.
- **Keep** is for the small records of a shared day (care, routines, a win and a true thing, films and books, stickers). It's off until you turn it on in Settings › Keep. See [Keep](keep.md).

## Six settings worth a look

Open Settings with the gear, or `Ctrl ,`.

1. **General › Agent's name.** What the page calls Claude on this machine, if your Claude has a name of its own.
2. **General › [agent]'s HUD.** What your agent sees at a glance with your message, such as the time, how you are and what's in reach. Each line has a switch. See [The HUD](hud.md).
3. **Defaults.** The model, effort and mode new sessions and routines start with.
4. **Notifications and app.** Turn on notifications on this device, so you hear when Claude needs you. On a phone, see [Use Resonant on your phone](phone.md) first.
5. **General › Add a passkey.** Sign in with Face ID, Touch ID or Windows Hello instead of the password.
6. **Hearing › Speech to text.** Which model writes down your voice messages. "Best available" suits most English speakers; if your words come out wrong, [tune it to your voice](hearing.md#tuning-it-to-your-voice).

## Where to next

- [Using Resonant](using-resonant.md): everything you can do, day to day.
- [Use Resonant on your phone](phone.md), if you haven't yet.
- [For your agent](for-your-agent.md): a page to point your Claude at, so it can help you look after Resonant.
- [Troubleshooting](troubleshooting.md), if something isn't working.
