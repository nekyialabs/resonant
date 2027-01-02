# The HUD

[Resonant docs](README.md) › The HUD

The HUD is your agent's glance around the room. It's a few short lines that come with your message, for the agent only: what time it is, how long since you last talked, how you are, what you left for it, how it looks on Home, and what's in reach. In the agent's messages it's the tag `<resonant-hud>`.

You don't see it in the chat, but it's no secret: **Settings › General › [agent]'s HUD** shows the latest one.

## Why it's there

An agent reads [the room](agents.md#the-room) once, when a session starts. Hours later that's far behind it, and small things it could do (a reaction, a voice note, a change on Home) are easy to forget. The HUD puts them in view again when they could matter, and stays out of the way the rest of the time.

- **A glance, not a briefing.** One row for each thing, cut short. The tools have the rest.
- **Quiet when nothing's new.** A line that's always there stops being read. So a line with nothing to say isn't there, and often there's no HUD at all.
- **Within reach, not assigned.** It isn't a to-do list and needs no answer. The agent decides what fits.
- **Never a watcher.** It doesn't say whether you've played a voice note, opened Home or read a message, and it keeps no scores or streaks.

## What it looks like

When you come back after an hour or more, the whole glance:

```
<resonant-hud>
Saturday 6 Mar, 08:12 · 9 hours since you last talked · they're on their phone
Them        energy: low · room: sofa · "slept badly" (set 07:55)
From them   reacted ❤️ on "Soup is on the stove"
            hearted your slip "You did enough today"
You, Home   calm amber orb, in the kitchen, "bread in the oven" (4 hours old)
Today       doors 1 of 4 (open: Lantern, Window and Tea) · Breakfast open until 10:00
Coming up   Vet on Monday · your routine "check-in" at 12:00
Your mods   garden: 3 seeds growing
In reach    voice note · gif · Keep · background · react · Home
</resonant-hud>
```

In the middle of a conversation, only what changed, and nothing when nothing did:

```
<resonant-hud>
08:31 · they reacted 😂 on "I am a dignified lamp"
</resonant-hud>
```

Deep in work, once the context window is past half:

```
<resonant-hud>
14:05 · window 62% full, about 70k left before it compacts
</resonant-hud>
```

When a routine wakes the agent, so it knows whether anyone is there:

```
<resonant-hud>
Sunday 7 Mar, 07:30 · a routine woke you · they've been away since Saturday 23:10 · your reply reaches their phone without a sound (quiet hours)
In reach    voice note · Home · Keep · background
</resonant-hud>
```

"You" is the agent and "they" is you, as in the agent's tools.

## The lines

| Line | What it says | Where it comes from |
| --- | --- | --- |
| The top line | The day and time, how long since you last talked, and whether you're on a phone, a tablet or a computer. After the conversation was compacted, it says that too | This machine's clock (`RESONANT_TIMEZONE`) and the page you sent from |
| The window | How full the [context window](using-resonant.md#how-full-the-context-window-is) is, and the room left | Claude Code's own count. It sits on the top line |
| **Them** | What's on your card, if it was set in the last day: energy, room, outfit, hair, nails, note | [Home](home.md) |
| **From them** | Your reactions, notes on Home it hasn't looked at, slips, hearts on its slips, stickers. The first three, and how many more | The chat, Home and [Keep](keep.md) |
| **You, Home** | Its orb, room and words as you see them on Home, and how old they are | Home |
| **Today** | Doors, routines, what's owed, and a win or true thing you wrote that waits for the agent's | Keep's Ledger, where it's on |
| **Coming up** | Countdowns and the pet's dates within a week, and this session's next routine within a day | Home, Keep and Routines |
| **Your mods** | The status lines mods show under the message box | Claude Code's mods |
| **In reach** | What works right now, the longest unused first: a voice note only when there's a voice, a GIF only with a key and an open page, Keep only where it's on | The agent's own tools |

## When it comes

- **Whole** with your first message after an hour or more apart, in a new chat, and with the first message after the conversation was compacted (a summary loses the room).
- **Only what changed** with any other message, such as a door ticked or you moving from the computer to the phone. A reaction or a heart is told once. A note on Home or a slip comes back each time the whole HUD does, until the agent has looked.
- **The window** once it's past half, again for every 5 points it fills, and with every message from 80%.
- **An old mantel.** When the agent's side of Home hasn't changed or been checked for 6 hours, **You, Home** asks if it's still true, at most once each morning (from 5 am), afternoon (from noon) and evening (from 5 pm, through the small hours). A look at Home or `mantel still_true` is enough; nothing has to change.
- **When a routine wakes the agent**, the top line always comes: whether you're around or how long you've been away, and whether a reply will ring your phone, arrive without a sound in quiet hours, or wait with no notification. The other lines come whole at most once an hour.
- **Never** with `/compact` or `/clear`, which would take it with them. It waits for the next message.

The agent can also ask for the whole of it at any moment, with the `space` tool (see [Looking around](agents.md#looking-around)). Looking that way doesn't count as being told, so nothing is missed later.

## Turning lines off

**Settings › General › [agent]'s HUD** has a switch for each line, per machine, and **See what [agent] saw** under **The latest one**.

| Setting | The line |
| --- | --- |
| The time and where you are | The top line |
| How you are | Them |
| What you left | From them. With it off, reactions still reach the agent, as a note of their own |
| How [agent] looks on Home | You, Home |
| What's coming up | Coming up |
| What the mods say | Your mods |
| What's in reach | In reach |
| How full the context window is | The window: once it's past half, with every message, or only when the agent asks |
| The day in Keep | Today. Its switch is **Tell [agent] about the day** in Settings › Keep |

With every line off, no HUD comes. **Tell [agent] about Resonant**, above it in Settings, is a different switch: that one is for the room and the guide skill.

## What's kept

`data/hud.json` on that machine remembers what was told, so the same thing isn't told twice: times, which things were mentioned, when each tool in **In reach** was last used, and the latest HUD. It isn't synced between machines.

Conversations from before the HUD hold three separate hidden lines instead (`<resonant-context>`, `<resonant-keep>` and `<resonant-home>`). They aren't sent any more, and they stay hidden when you read those conversations.

## For contributors

```
server/hud.ts                     when it comes, what was told (data/hud.json), GET /api/hud
server/hud-parts.ts               what each line says
server/home-note.ts               when the mantel has gone stale
server/hidden-notes.ts            takes it out of what a page is sent
web/src/settings/HudSettings.tsx  the switches, and the latest one
```

It goes ahead of your words as a text block of its own, so it never shows in your message, in search or in a session's title. A new line needs a reason: it tells the agent something it would otherwise miss, and that could change how it answers.
