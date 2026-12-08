# What the agent knows about Resonant

[Resonant docs](README.md) › What the agent knows

A session Resonant starts is Claude Code with its own system prompt, settings and CLAUDE.md files, as in the terminal. On top of that, Resonant tells the agent where it is and what it has, so it can find its way without being told each time. Nothing here runs per turn, and nothing touches `~/.claude` or any CLAUDE.md: who the agent is stays in its own files.

## Your space

When a session starts, Resonant adds a short guide to the end of Claude Code's system prompt (the Agent SDK's `append`). It says:

- which machine this is, what the page calls the agent there (Settings › General › Agent's name), and which other machines Resonant can reach
- how the person sees the chat: on a computer or a phone, with reactions, replies, the side panel, Home and Command
- what Resonant's notes in a message mean: `<resonant-note>`, `<resonant-reply>`, `[Resonant · "name" · why]` from a routine, "What Resonant heard" for audio, and reactions
- which of Resonant's tools to reach for when, by their full names, so the agent can load one with tool search when its details are hidden
- where Resonant keeps its files

It holds nothing that changes during a session (no clock, no Home state), so the prompt cache keeps working. It is about 650 words.

**Settings › General › Tell [agent] about Resonant** turns it off for that machine. **See what [agent] reads** there shows the text as a session on that machine would get it. A change applies to sessions that start afterwards; open ones keep what they started with ("Restart Claude Code" in the session's details picks it up).

## Tool guides

Each of Resonant's three tool servers (`resonant`, `home`, `routines`) gives Claude Code an `instructions` text: what the server is for and one line per tool on when to use it. Claude Code shows these under "MCP Server Instructions" in the system prompt, even while the tools themselves wait behind tool search.

The guide lines live in `server/agent-guide.ts`, and "Reach for this when" in Your space is built from them. `test/agent-guide.test.ts` fails when a tool Resonant allows has no guide line, or a guide line names a tool that isn't there, so a new tool can't ship without telling the agent when to use it.

## The space tool

`mcp__resonant__space` answers "what's here right now", worked out when it's called:

- this machine, the agent's name here, the other machines and whether they're up
- this session's id, folder, permission mode and model
- every MCP server with its state (connected, failed, needs sign-in) and tool count
- the person's and this folder's skills and commands, and the plugins and mods that added theirs
- Home and routines at a glance
- where Resonant keeps sent files, kept artifacts, chat audio and Home's files

It's allowed without asking, like Resonant's other tools, and shows in the chat as "Looked around".

## Code

```
server/agent-guide.ts   the guide lines, server instructions, and the orientation text
server/agent-space.ts   the orientation for this machine, GET /api/agent-orientation, the space report
server/clod-tools.ts    every tool Resonant allows (each needs a guide line)
```
