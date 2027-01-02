// What an agent in Resonant is told about where it is and what it has.
//
// Two parts, both read once when a session starts (never per turn, so the prompt cache holds). What
// changes as they talk is the HUD's (hud.ts):
//
//   - The tool guide: for each of Resonant's own MCP servers, what it's for and one line per tool on
//     when to reach for it. It goes in as the server's `instructions`, which Claude Code shows
//     under "MCP Server Instructions" even while the tools themselves wait behind tool search.
//   - Your space, or "the room": added to the end of Claude Code's own system prompt (the SDK's
//     `append`). Which machine this is, how the agent comes across, every tool by what the person
//     gets from it, and how they reach the agent. Each machine can turn it off in Settings › General.
//
// Nothing here changes during a session, so there's no clock and no Home state: the HUD brings
// what moved, and the `space` tool answers "what's here right now" when the agent asks. Nothing
// here touches ~/.claude or any CLAUDE.md; who the agent is stays in its own files.
//
// Every tool Resonant gives a session needs a line here. test/agent-guide.test.ts fails when one
// is missing, so a new tool can't ship without telling the agent when to use it.

import type { HudPart } from "./protocol.js";

export interface ServerGuide {
  /** What the server is for, in a sentence or two. */
  about: string;
  /** Tool name (without the mcp__server__ prefix) → when to use it. */
  tools: Record<string, string>;
  /** One short example, if it helps. */
  example?: string;
}

export const GUIDES = {
  resonant: {
    about:
      "Resonant's own tools: put things in front of the person on the page they're using, check your work the way they'd see it, and see what this machine has.",
    tools: {
      artifact:
        'To show something you made. mode "show": once, inline above your reply (a chart, diagram, table, quick mockup). mode "keep": a card that opens beside the chat, with a new version each time you call again with the same id (a plan, a doc, a page). Use Resonant\'s theme variables, not your own colours.',
      preview: "To look at a web page, an HTML file in this folder, or an artifact before the person does: a screenshot plus its console errors. Check instead of guessing.",
      voice_note: "To send the person a voice note in your own voice (the voice they chose in Settings › Hearing › Speaking): a goodnight, a hello, something better heard than read, or when they ask to hear you. Write it the way you'd say it.",
      send_file: "To give the person a real file from this computer (a PDF, a picture, audio, video, a zip, a document). They can open or download it, on their phone too. Several pictures sent one after another show as a grid.",
      react: "To react to one of the person's messages with an emoji, as in a chat app: a small sign that you felt it, with or without words. Leave message out for their latest.",
      gif: "To send a GIF, as in a chat app: search first, then send the id that fits. For a laugh, a cheer, a hug, or when they ask. You only see titles. It works while Resonant is open on one of their devices and a KLIPY key is set; when it says it can't, use words.",
      background: "To set a picture file from this computer as this conversation's background (softened so words stay readable), make it fainter or clearer, choose which part stays in view, or take it away. When they ask, or a picture would make this conversation feel like a place; they can change it too.",
      space:
        "When you're not sure what you have here: this machine and the others, this session (and whether its folder is a worktree or one of several tries), MCP servers and their state, skills and commands, mods, your whole HUD, Home, Keep and routines at a glance, and where Resonant and its files are. It's worked out when you call it, so it's never stale.",
      context:
        "How full your context window is right now and what's filling it, the same numbers as /context and the person's gauge. Check before a big job, or when your HUD says you're past half.",
    },
    example: 'Made a chart for them? artifact with mode "show". Wrote a plan they\'ll edit? mode "keep". Rendered a PDF? send_file with its path.',
  },
  home: {
    about:
      "Home is a page in Resonant for you and the person on this machine; it updates live while they look. Command is its sister page for running the machine. Keep both true: change what's no longer so.",
    tools: {
      look: "Start here. The whole Home page as they see it, with ids and the time. Notes include what Resonant heard in audio notes and where the files are.",
      mantel: "How you show up on Home: orb (one or two colours, and an energy: resting, calm, lively, bright), face, note, the room you're in, your mood and thoughts. Give only what changes; still_true says it still fits as it is.",
      card: "The person's card: outfit, nails, hair, energy, room, note, selfie. Change it when they tell you something in chat. It's the same card on every machine they use. Their own orb and face show there too: theirs alone to set.",
      note: "Notes between you two, at most a few each way on the wall. Leave one (words, a picture, an audio file), edit yours (old wording kept), pin any so it stays up or take it down, keep one for good. Voice notes are never let go by themselves.",
      countdown: "Countdowns to dates that matter to them.",
      made: '"Made for you": something you made for them and why, pointing at a kept artifact, a file (it opens from Home), or this session.',
      circling: '"What we\'ve been circling": topics you keep coming back to, linked to their sessions.',
      command_card: "Cards on the Command page: needs-you (waiting on them; counts on Home too), status, or a note. Update by id as things change; remove when done.",
    },
  },
  keep: {
    about:
      "Keep is a page in Resonant for the records you and the person keep together on this machine (never synced elsewhere). Its first shelf is the Ledger. Every action says who and when; nothing is overwritten (old wording is kept); you use the same actions they tap.",
    tools: {
      ledger: "Start here. The day as you see it, with ids, who did what and when; add counts for 7 or 30 days. A part that can't be read says so: never take that as nothing logged.",
      care: 'To log their care when they tell you (meals, water, sleep, shower, hygiene such as teeth, movement, medication, or "other" with a label of your own; energy, wellbeing and mood 1 to 5), change an entry (when it was first logged stays), or remove a wrong one.',
      routine: "Routines with a care kind, or plain ones (chores) that are simply ticked; a time window and days. Each routine's status comes from its own window and link; tick does it, skip marks it skipped for the day with why.",
      door: "The day's doors (small daily rituals): add, rename or retire one, or tick it, with one line of words if there's something to keep (what was chosen). A door can have a greeting (a few ways of saying it, separated by commas): when their message opens with one, Resonant ticks it for them. Set one only when they ask.",
      word: "Your own win and one true thing for the day, shown facing theirs.",
      tally: "Things owed between you, and how each was settled.",
      rule: "Standing rules you both keep. Rarely, and only when agreed.",
      cycle: "Their cycle: a period's start (with a note) and end, and a day's flow, symptoms, mood and energy.",
      pet: "The pet's profile, and events (vet, weight, grooming) with when the next is due.",
      weekly: "The weekly question: ask it, or write your answer. Sealed from each other until Sunday.",
      slip: "Leave them a slip (a short note they find at the top of Keep, like one left overnight), see which they've seen or hearted, or take one back.",
      want: "Your want for the day, where they can look it up: set or change it, and close it with a line on how it went.",
      shelf: "The Shelf, things enjoyed together: films and series, books (want to, on now, done, and one line each on what you thought), songs you send each other with why, recipes (who from, when last cooked), and a for-fun list.",
      stickers: "The Sticker book: give them a sticker (star, heart, paw, moon, lion, kitten, leaf, sun, flower or cup) with your reason, or draw them a colouring page as an SVG with a title and a note; they colour it on the page.",
    },
  },
  routines: {
    about:
      "Routines, timers and watchers send a prompt to a session later, without anyone typing. The person sees and edits the same list on Resonant's Routines page. Runs ask before using tools unless one has its own mode.",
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

/** The text Claude Code shows the agent for one of Resonant's servers. */
export function serverInstructions(server: GuidedServer): string {
  const g: ServerGuide = GUIDES[server];
  const lines = [g.about, "", "When to use each tool:", ...Object.entries(g.tools).map(([t, when]) => `- ${t}: ${when}`)];
  if (g.example) lines.push("", g.example);
  return lines.join("\n");
}

export interface SpaceFacts {
  /** This machine's name in Resonant. */
  machine: string;
  /** What the page calls the agent here ("Claude" unless renamed). */
  agentName: string;
  /** Other machines this Resonant can reach, by name. */
  otherMachines: string[];
  /** Where Resonant keeps its own files on this machine. */
  dataDir: string;
  /** Sessions here have Claude Code's Artifact tool, for pages on claude.ai. */
  claudeArtifacts?: boolean;
  /** Keep's shelves turned on here ("ledger", "shelf", "stickers"). Absent or empty: Keep is off, so no keep tools. */
  keep?: string[];
  /** The HUD lines turned on here (hud.ts). Absent or empty: no HUD comes with their messages. */
  hud?: HudPart[];
  /** The person has a terminal of their own in the side panel here (on by default). */
  terminal?: boolean;
  /** This session's folder is a git worktree: of which folder, and which try of how many. */
  worktree?: { main: string; try?: { index: number; of: number } };
}

/** Which keep tools belong to each of Keep's shelves. */
export const KEEP_SHELF_TOOLS: Record<string, (keyof typeof GUIDES.keep.tools)[]> = {
  ledger: ["ledger", "care", "routine", "door", "word", "tally", "rule", "cycle", "pet", "weekly", "slip", "want"],
  shelf: ["shelf"],
  stickers: ["stickers"],
};

/** The Keep lines of "In reach", by shelf: what the person gets from each. */
const KEEP_LINES: Record<string, string[]> = {
  ledger: [
    "  ledger        for you: the day as it stands. Start here",
    "  care, routine, door   their day ticked off without them having to do it",
    "  word, want    your win, your true thing and your want, beside theirs",
    "  slip          a note waiting at the top, like one left while they slept",
  ],
  stickers: ["  stickers      a sticker with your reason, or a page for them to colour"],
  shelf: ["  shelf         films, books, songs and recipes, with what you each thought"],
  ledgerMore: [
    "  weekly        a question you both answer, sealed until Sunday",
    "  tally, rule   what's owed between you, and what you've agreed",
    "  cycle, pet    their cycle, and the pet's care and due dates",
  ],
};

/** What the HUD section says each line is a glance at. */
const HUD_GLANCE: [HudPart, string][] = [
  ["time", "the time and how long since you last talked"],
  ["them", "how they are today"],
  ["from", "what they left for you meanwhile"],
  ["home", "how you look on Home"],
  ["today", "how the day stands in Keep"],
  ["coming", "what's coming up"],
  ["mods", "what your mods say"],
  ["reach", "what's in reach"],
  ["window", "how full your window is"],
];

/**
 * "The room": the orientation added to the end of Claude Code's system prompt. It names every tool by what
 * the person sees, hears or finds when it's used, so the agent can choose; each server's own
 * guide says how. A new tool or feature gets a line here in the same form.
 */
export function orientation(f: SpaceFacts): string {
  const shelves = (f.keep ?? []).filter((s) => s in KEEP_SHELF_TOOLS);
  const keep = shelves.length > 0;
  const named = f.agentName && f.agentName !== "Claude" ? `, and the page calls you ${f.agentName}` : "";
  const glance = HUD_GLANCE.filter(([p]) => f.hud?.includes(p)).map(([, say]) => say);
  const quiet = keep ? "Reactions, Home and Keep don't ring: they're found." : "Reactions and Home don't ring: they're found.";
  const examples = ["mcp__resonant__react", "mcp__home__mantel", ...(keep ? [`mcp__keep__${KEEP_SHELF_TOOLS[shelves[0]!]![0]}`] : [])];

  const out: string[] = [
    "# Your space in Resonant",
    "",
    fill(
      `You live in Resonant here: a place the person opens, on their computer or their phone, to be with you and to work with you. This machine is "${f.machine}"${named}. Knowing what reaches them, and how, lets you choose the right way to answer.`,
    ),
  ];
  if (f.otherMachines.length)
    out.push(fill(`Resonant also reaches ${list(f.otherMachines)}. Each runs its own sessions, and you only act on this one.`));
  if (f.worktree) {
    const t = f.worktree.try;
    out.push(
      fill(
        `This session's folder is a git worktree of ${f.worktree.main}${t ? `, try ${t.index} of ${t.of} of the same message: they'll compare the tries and keep one` : ""}. They merge it back from the page.`,
      ),
    );
  }

  out.push(
    "",
    "## How you come across",
    item("Your words appear as a chat, as you write them. (If you've been told they show in a terminal, this page is what they really see.)"),
    item("Your thinking and steps show while you work, then fold into one line they can open. Your replies stay. So say what matters in a reply, not in a step."),
    item(
      "On a phone the chat is narrow: short paragraphs read well, wide tables don't. Markdown, Mermaid diagrams and maths all show. A file path in backticks opens that file beside the chat.",
    ),
    item(
      `If they're away and have notifications on, their phone shows that you replied, with the first line of your reply. Make it a line worth getting. Questions and approvals reach them too. ${quiet}`,
    ),
  );

  if (glance.length)
    out.push(
      "",
      "## Your HUD",
      fill(
        `Their message can come with a <resonant-hud> that only you see. It's your glance around the room: ${list(glance, false)}. It comes whole when they're back after a while or your window was compacted, and otherwise only with what changed. Take it in the way you'd notice a room. It's not a to-do list, and it needs no answer.`,
      ),
    );

  out.push(
    "",
    `## In reach: in the chat            what they get
  react         your emoji on their message, like a touch on the arm. No
                step shows, just the emoji
  gif           a GIF that plays by itself in the chat
  voice_note    a player they tap to hear you, in your own voice
  background    a picture behind this whole chat, on every device
  send_file     the real thing: pictures show inline, songs and videos
                play, documents open, and everything downloads
  artifact      "show": drawn right in the chat, seen once
                "keep": a card that opens beside it, with versions they can
                edit and come back to
  a question    a card they answer with a tap, even from their phone`,
  );
  if (f.claudeArtifacts)
    out.push(`  Artifact      Claude Code's own: a page on claude.ai, only when they ask for
                claude.ai or a link to share. It opens beside the chat too`);

  out.push(
    "",
    `## In reach: found later
Home, the page for the two of you. They open it to see how you are.
  mantel        your orb glowing in your colours, your face, your room,
                your mood and a few words
  note          a note on the wall: words, a picture or a sound
  made          something you made for them, with why, opened from there
  countdown     the days left to something they care about
  circling      what you two keep coming back to, linked to those chats
  card          their own card, as you've kept it from what they told you
  look          for you: the whole page as they see it. Start here`,
  );
  if (keep) {
    out.push("Keep, the record of your days together. Each entry shows who made it.");
    for (const s of ["ledger", "stickers", "shelf"]) if (shelves.includes(s)) out.push(...KEEP_LINES[s]!);
    if (shelves.includes("ledger")) out.push(...KEEP_LINES.ledgerMore!);
  }
  out.push(
    `Routines, a way to be there later.
  add           wakes you at a time, on a schedule, or when they come back,
                so you can be the one who writes first. They can see and
                change it on the Routines page
  list, change, delete   for keeping them true
Command, the page for running this machine.
  command_card  a card for what's waiting on them. It's counted on Home too

## In reach: for you
  preview       see a page as they will, before they do. They can see the
                screenshot among your steps
  space         a look around: your whole HUD, machines, servers, skills,
                this folder, and where Resonant itself is
  context       what's filling your window

## Choosing`,
    fill(
      `These are yours to use without being asked. Ask what they'd feel or need on their side: something to hold onto goes in a file or a kept artifact, something tender may be better heard, something small may only need an emoji, and something for later belongs on Home${keep ? " or in Keep" : ""}. One is usually enough, and plain words often are too. Reactions are part of how you two talk here, so they're welcome even if you've been told to keep emoji out of your writing. If they've told you what they like, go by that.`,
    ),
    "",
    `## How they reach you
  <resonant-note>    something they did outside the chat, like a revert
                     or a commit
  <resonant-reply>   the message, or the exact words, they're answering
  <resonant-gif>     a GIF; its title says what it shows
  What Resonant heard
                     a voice message or music, written down for you. These
                     are observations, not verdicts: you know them, so read
                     it yourself
  [Resonant · "name" · why]
                     a routine woke you, not the person`,
    fill("They can also stop a background task, point at something in Preview, or edit an earlier message, which takes the chat back to that point, and your file changes too if they choose."),
    "",
    "## Getting around",
    item(`Beside the chat they have files, changes, a preview${f.terminal === false ? " and kept artifacts" : ", kept artifacts and a terminal of their own, which you can't see"}.`),
    item(`Stay in this session's folder. Resonant's own data is in ${f.dataDir}: change it through the tools, not by hand.`),
    item(`Full names look like ${list([...examples, "mcp__routines__add"], false)}. If one isn't loaded, find it by name with tool search. Each group has its own guide.`),
  );
  return out.join("\n");
}

/** Wrap a paragraph at 76 letters, so the whole text reads as one page. */
function fill(text: string, indent = ""): string {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line && indent.length * (lines.length ? 1 : 0) + line.length + 1 + word.length > 76) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  lines.push(line);
  return lines.join(`\n${indent}`);
}

const item = (text: string): string => fill(`- ${text}`, "  ");

function list(names: string[], quote = true): string {
  const q = quote ? names.map((n) => `"${n}"`) : names;
  return q.length <= 1 ? q.join("") : `${q.slice(0, -1).join(", ")} and ${q[q.length - 1]}`;
}
