# The HUD

[Resonant docs](README.md) › The HUD

The HUD is your agent's glance around the room. It's a few short lines that come with your message, for the agent only: what time it is, how long since you last talked, how you are, what you did meanwhile, how the agent looks on Home, and what's in reach. In the conversation's text it's the tag `<resonant-hud>`.

You don't see it in the chat. It's never a secret, though: TODO-SEE.

## Why it's there

An agent reads [about its place](agents.md) once, when a session starts. Hours later that's far behind it, and things it could do for you (a reaction, a voice note, a change on Home) are easy to forget. The HUD puts them in view again at the moment they could matter, and leaves them out the rest of the time.

It's built on a few rules:

- **A glance, not a briefing.** TODO-CAP
- **Quiet when nothing's new.** A line that's always there stops being read, so a line with nothing to say isn't there, and often there's no HUD at all.
- **Within reach, not assigned.** It isn't a to-do list and needs no answer. The agent decides what fits.
- **Never a watcher.** It doesn't say whether you've played a voice note, opened Home or read a message, and it keeps no scores or streaks.

## What it looks like

TODO-EXAMPLES

## The lines

TODO-TABLE

## When it comes

TODO-TIMING

## Turning lines off

TODO-SETTINGS

## For contributors

TODO-CODE
