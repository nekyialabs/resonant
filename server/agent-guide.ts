// What an agent in Clod is told about where it is and what it has.
//
// Two parts, both read once when a session starts (never per turn, so the prompt cache holds):
//
//   - The tool guide: for each of Clod's own MCP servers, what it's for and one line per tool on
//     when to reach for it. It goes in as the server's `instructions`, which Claude Code shows
//     under "MCP Server Instructions" even while the tools themselves wait behind tool search.
//   - Your space: a short orientation added to the end of Claude Code's own system prompt (the
//     SDK's `append`): which machine this is, what the page calls the agent, how the person sees
//     it, what Clod's tags in a message mean, and which tool to use when. Each machine can turn it
//     off in Settings › General.
//
// Nothing here changes during a session, so there's no clock and no Home state: the `space`
// tool answers "what's here right now" when the agent asks. Nothing here touches ~/.claude or
// any CLAUDE.md; who the agent is stays in its own files.
//
// Every tool Clod gives a session needs a line here. test/agent-guide.test.ts fails when one
// is missing, so a new tool can't ship without telling the agent when to use it.

export interface ServerGuide {
  /** What the server is for, in a sentence or two. */
  about: string;
  /** Tool name (without the mcp__server__ prefix) → when to use it. */
  tools: Record<string, string>;
  /** One short example, if it helps. */
  example?: string;
}

export const GUIDES = {
  clod: {
    about:
      "Clod's own tools: put things in front of the person on the page they're using, check your work the way they'd see it, and see what this machine has.",
    tools: {
      artifact:
        'To show something you made. mode "show": once, inline above your reply (a chart, diagram, table, quick mockup). mode "keep": a card that opens beside the chat, with a new version each time you call again with the same id (a plan, a doc, a page). Use Clod\'s theme variables, not your own colours.',
      preview: "To look at a web page, an HTML file in this folder, or an artifact before the person does: a screenshot plus its console errors. Check instead of guessing.",
      send_file: "To give the person a real file from this computer (a PDF, a picture, audio, video, a zip, a document). They can open or download it, on their phone too. Several pictures sent one after another show as a grid.",
      react: "To react to one of the person's messages with an emoji, as in a chat app. Leave message out for their latest.",
      space:
        "When you're not sure what you have here: this machine and the others, this session, MCP servers and their state, skills and commands, mods, Home at a glance, routines, and where Clod keeps files. It's worked out when you call it, so it's never stale.",
      context:
        "How full your context window is right now and what's filling it, the same numbers as /context and the person's gauge. Check before a big job, or when a note says you're past half.",
    },
    example: 'Made a chart for them? artifact with mode "show". Wrote a plan they\'ll edit? mode "keep". Rendered a PDF? send_file with its path.',
  },
  home: {
    about:
      "Home is a page in Clod for you and the person on this machine; it updates live while they look. Command is its sister page for running the machine. Keep both true: change what's no longer so.",
    tools: {
      look: "Start here. The whole Home page as they see it, with ids and the time. Notes include what Clod heard in audio notes and where the files are.",
      mantel: "How you show up on Home: orb (colour, shape, intensity, motion), face, note, the room you're in, your mood and thoughts. Give only what changes.",
      card: "The person's card: outfit, nails, hair, energy, room, note, selfie. Change it when they tell you something in chat. It's the same card on every machine they use.",
      note: "Notes between you two, at most a few each way on the wall. Leave one (text, an audio file, or both), edit or remove yours.",
      countdown: "Countdowns to dates that matter to them.",
      made: '"Made for you": something you made for them and why, pointing at a kept artifact, a file (it opens from Home), or this session.',
      circling: '"What we\'ve been circling": topics you keep coming back to, linked to their sessions.',
      command_card: "Cards on the Command page: needs-you (waiting on them; counts on Home too), status, or a note. Update by id as things change; remove when done.",
    },
  },
  keep: {
    about:
      "Keep is a page in Clod for the records you and the person keep together on this machine (never synced elsewhere). Its first shelf is the Ledger. Every action says who and when; nothing is overwritten (old wording is kept); you use the same actions they tap.",
    tools: {
      ledger: "Start here. The day as you see it, with ids, who did what and when; add counts for 7 or 30 days. A part that can't be read says so: never take that as nothing logged.",
      care: "To log their care when they tell you (meals, water, sleep, shower, movement, medication; energy, wellbeing and mood 1 to 5), or remove a wrong entry.",
      routine: "Routines with a care kind, a time window and days. Status is worked out from the care log; tick logs the care that does it.",
      door: "The day's doors (small daily rituals): add, rename or retire one, or tick it.",
      word: "Your own win and one true thing for the day, shown facing theirs.",
      tally: "Things owed between you, and how each was settled.",
      rule: "Standing rules you both keep. Rarely, and only when agreed.",
      cycle: "Their cycle: a period's start and end, and a day's flow, symptoms, mood and energy.",
      pet: "The pet's profile, and events (vet, weight, grooming) with when the next is due.",
      weekly: "The weekly question: ask it, or write your answer. Sealed from each other until Sunday.",
      slip: "Leave them a slip (a short note they find at the top of Keep, like one left overnight), see which they've seen or hearted, or take one back.",
      want: "Your want for the day, where they can look it up: set or change it, and close it with a line on how it went.",
      shelf: "The Shelf, things enjoyed together: films and series, books (want to, on now, done, and one line each on what you thought), songs you send each other with why, recipes (who from, when last cooked), and a for-fun list.",
      stickers: "The Sticker book: give them a sticker (star, moon, sun, leaf, flower or cup) with your reason, or draw them a colouring page as an SVG with a title and a note; they colour it on the page.",
    },
  },
  routines: {
    about:
      "Routines, timers and watchers send a prompt to a session later, without anyone typing. The person sees and edits the same list on Clod's Routines page. Runs ask before using tools unless one has its own mode.",
    tools: {
      list: "See every routine, timer and watcher with ids, where each goes and when it runs next, plus the time and this session's id.",
      add: "To do something later (timer), on a schedule (routine, cron), or when the person has been away or comes back (watcher). Goes to this session unless you say otherwise.",
      change: "To change one by id: its prompt, schedule, target or mode, or enabled: false to pause it.",
      delete: "To remove one for good. To stop it for a while, change enabled instead.",
    },
  },
} satisfies Record<string, ServerGuide>;

export type GuidedServer = keyof typeof GUIDES;

/** Full Claude Code names of every tool the guide covers, like "mcp__home__look". */
export function guidedTools(): string[] {
  return Object.entries(GUIDES).flatMap(([server, g]) => Object.keys(g.tools).map((t) => `mcp__${server}__${t}`));
}

/** The text Claude Code shows the agent for one of Clod's servers. */
export function serverInstructions(server: GuidedServer): string {
  const g: ServerGuide = GUIDES[server];
  const lines = [g.about, "", "When to use each tool:", ...Object.entries(g.tools).map(([t, when]) => `- ${t}: ${when}`)];
  if (g.example) lines.push("", g.example);
  return lines.join("\n");
}

export interface SpaceFacts {
  /** This machine's name in Clod. */
  machine: string;
  /** What the page calls the agent here ("Claude" unless renamed). */
  agentName: string;
  /** Other machines this Clod can reach, by name. */
  otherMachines: string[];
  /** Where Clod keeps its own files on this machine. */
  dataDir: string;
  /** Sessions here have Claude Code's Artifact tool, for pages on claude.ai. */
  claudeArtifacts?: boolean;
  /** Keep is on on this machine, so sessions get the keep tools. */
  keep?: boolean;
}

/**
 * The orientation added to the end of Claude Code's system prompt. Built from the guide above,
 * so a tool can't be left out of "Reach for this when".
 */
export function orientation(f: SpaceFacts): string {
  const named = f.agentName && f.agentName !== "Claude" ? ` On this machine the page calls you ${f.agentName}.` : "";
  const others = f.otherMachines.length
    ? ` Clod can also reach ${list(f.otherMachines)}; each runs its own sessions and you only act on this one.`
    : "";
  return `# Your space in Clod

You're running inside Clod, a web page the person uses to talk to you from their computer and their phone. This session runs on the machine "${f.machine}".${named}${others}

## How the person sees you
- Your replies, tool calls and thinking show as a chat. They can react to a message, reply to one, and open a side panel beside the chat for files, changes and kept artifacts.
- They may be on a phone, so keep what you show readable at narrow widths.
- Home is a page for the two of you on this machine, and Command is the page for running it. Both update live.
- They may be away. Routines, timers and watchers can bring you back later without anyone typing.

## What arrives in your messages
- <clod-note say="...">: something they did in the side panel (kept, edited or reverted a file, for example). Take it in; it needs no answer.
- <clod-reply to="id" of="your message">quote</clod-reply> (or of="their message"): their message is a reply to that earlier one.
- [Clod · "name" · why] at the top: a routine, timer or watcher sent this, not the person typing.
- "What Clod heard": an audio file they sent. You can't hear it, so Clod listened on this machine and wrote down the sounds and words, with where the file is. Music may come with a picture of the sound.
- A note about reactions: they reacted to one of your replies.
- <clod-context percent="...">: how full your context window was after your last reply, from Clod (once it's past half, unless this machine changed that). The person doesn't see it in the chat; it needs no answer.

## Reach for this when
${reachFor(f)}

If a tool's details are hidden, load it by name with tool search first. Each of Clod's tool servers also has its own guide.

## Where things live
- Your working folder is this session's folder. Clod's own data on this machine is in ${f.dataDir}. Change it through the tools, not by editing the files.
- Files you send are copied, so changing the original afterwards doesn't change what they got.
- Other MCP servers, skills and plugins come from Claude Code's own settings, as in the terminal. mcp__clod__space lists what's connected now.`;
}

function reachFor(f: SpaceFacts): string {
  const c = GUIDES.clod.tools;
  return [
    `- To show something you made: mcp__clod__artifact. ${firstSentence(c.artifact, 1)}`,
    ...(f.claudeArtifacts
      ? [
          `- To publish a page on claude.ai, or open one of their claude.ai artifacts (a claude.ai/artifact/ link): Claude Code's Artifact tool. Publish there only when they ask for claude.ai or a link to share; to show something here, use mcp__clod__artifact. A page you publish or read also opens in Clod's side panel, as a copy.`,
        ]
      : []),
    `- To give them a real file: mcp__clod__send_file.`,
    `- To check a page or an artifact before they see it: mcp__clod__preview.`,
    `- To react to their message: mcp__clod__react.`,
    `- To see or change Home and Command (your orb, face, note, room and mood; their card; notes between you; countdowns; things made for them; what you've been circling; Command cards): the home tools, mcp__home__ ${Object.keys(GUIDES.home.tools).join(", ")}. Start with look.`,
    ...(f.keep
      ? [
          `- To log or read what you keep together on Keep: the Ledger (care, routines, the day's doors, your win and true thing, the tally, rules, cycle, pet, the weekly question, slips you leave them, your want for the day) the Shelf (films, series, books, music, recipes, for fun) and the Sticker book: the keep tools, mcp__keep__ ${Object.keys(GUIDES.keep.tools).join(", ")}. Start with ledger.`,
        ]
      : []),
    `- To do something later, on a schedule, or when they come back: the routines tools, mcp__routines__ ${Object.keys(GUIDES.routines.tools).join(", ")}.`,
    `- When you're not sure what's here: mcp__clod__space.`,
    `- To see how full your context window is and what's using it: mcp__clod__context.`,
  ].join("\n");
}

/** The guide line after its first sentence: the part that says how. */
function firstSentence(text: string, skip: number): string {
  const parts = text.split(/(?<=\.)\s+/);
  return parts.slice(skip, skip + 2).join(" ");
}

function list(names: string[]): string {
  const q = names.map((n) => `"${n}"`);
  return q.length <= 1 ? q.join("") : `${q.slice(0, -1).join(", ")} and ${q[q.length - 1]}`;
}
