# What the agent knows about Resonant

[Resonant docs](README.md) › What the agent knows

A session Resonant starts is Claude Code with its own system prompt, settings and CLAUDE.md files, as in the terminal. On top of that, Resonant tells the agent where it is and what it has, so it can find its way without being told each time. Who the agent is stays in its own files: nothing here touches `~/.claude` or any CLAUDE.md, or says how to talk.

It comes in five parts, each at the moment it's needed:

| Part | What it is | When the agent gets it |
| --- | --- | --- |
| [The room](#the-room) | The place it lives in, how it comes across, and what you get from each of its tools | Once, when a session starts |
| [The HUD](hud.md) | `<resonant-hud>`: a glance at what's going on and what's in reach | With your message, when there's something to say, and when a routine wakes it |
| [Tool guides](#tool-guides) | How to use each tool | Once, when a session starts |
| [Looking around](#looking-around) | The `space` tool: everything that's here right now | When it asks |
| [The guide skill](#the-guide-skill) | `/resonant:guide`: how to look after Resonant itself | When a job needs it |

## The room

When a session starts, Resonant adds a short text to the end of Claude Code's system prompt (the Agent SDK's `append`), headed "Your space in Resonant". It says:

- which machine this is, and what the page calls the agent there (Settings › General › Agent's name)
- how the agent comes across: its replies stay while its steps fold away, a phone is narrow, and a notification shows the first line of a reply
- what the HUD is, and which of its lines are on here
- what's in reach: every tool, by what you see, hear or find, and whether it reaches you in the chat or waits on Home or in Keep
- what Resonant's notes in a message mean: `<resonant-note>`, `<resonant-reply>`, `<resonant-gif>`, `[Resonant · "name" · why]` from a routine, and "What Resonant heard" for audio

It holds nothing that changes during a session (no clock, no Home state), so the prompt cache keeps working. What changes is the HUD's job.

**Settings › General › Tell [agent] about Resonant** turns it off for that machine, and the guide skill with it. (The HUD has [its own switches](hud.md#turning-lines-off).) **See what [agent] reads** there shows the text as a session on that machine would get it. A change applies to sessions that start afterwards; open ones keep what they started with ("Restart Claude Code" in the session's details picks it up).

## Tool guides

Each of Resonant's tool servers (`resonant`, `home`, `routines`, and `keep` where Keep is on) gives Claude Code an `instructions` text: what the server is for and one line per tool on when to use it. Claude Code shows these under "MCP Server Instructions" in the system prompt, even while the tools themselves wait behind tool search.

The guide lines live in `server/agent-guide.ts`. `test/agent-guide.test.ts` fails when a tool Resonant allows has no guide line, or a guide line names a tool that isn't there, so a new tool can't ship without telling the agent when to use it.

## Looking around

The HUD is a glance; `mcp__resonant__space` is a proper look around. It answers "what's here right now", worked out when it's called:

- its whole HUD, and which lines are off here
- this machine, the agent's name here, the other machines and whether they're up
- this session's id, folder, permission mode and model, and the time
- every MCP server with its state (connected, failed, needs sign-in) and tool count
- your skills and commands and this folder's, and the plugins and mods that added theirs
- Home, Keep and routines at a glance
- where Resonant itself is, with its version, and where it keeps sent files, kept artifacts, chat audio and Home's files

It's allowed without asking, like Resonant's other tools, and shows in the chat as "Looked around".

## The guide skill

Living in Resonant and looking after it are two jobs. For the second, every session comes with `/resonant:guide`, a short skill that says which page of these docs to read for which job (updating, a phone that won't connect, tuning hearing, changing the code) and the few things never to do. The agent loads it by itself when a job needs it, or you can type `/resonant:guide`.

It comes from the `plugin/` folder in Resonant's own folder, so it always matches the version you run, and there is nothing to install. Settings › Plugins and mods lists it as **resonant**.

**In a terminal too.** When Resonant is down, a Claude Code in the terminal can help, and it's better at that with the skill. Add it once, with the path to your Resonant folder:

```
claude plugin marketplace add C:\resonant
claude plugin install resonant@resonant
```

It reads the same folder, so updating Resonant updates it. Having it in both places is fine: a session still sees one.

## Adding a tool or a feature

When you add something the agent can use or see, tell it in the same pull request:

1. **A line in the room** that says what the person gets: what they see, hear or find, and where. "A player they tap to hear you, in your own voice", rather than "sends an audio file".
2. **A guide line** on when and how to use it.
3. **The HUD**, only if it's something the agent would otherwise miss and that could change how it answers.

## Code

```
server/agent-guide.ts   the room, the guide lines, server instructions
server/hud.ts           when the HUD comes; hud-parts.ts is what each line says
server/agent-space.ts   the room as it reads on this machine, GET /api/agent-orientation, the space report
server/clod-tools.ts    every tool Resonant allows (each needs a guide line)
plugin/                 the /resonant:guide skill (test/skill.test.ts keeps its list of pages whole)
```
