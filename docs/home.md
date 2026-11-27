# Home and Command

Each machine has two pages, opened from the top of the sidebar (or Ctrl K → Home / Command). A switch in the top bar flips between them. With more than one machine, chips at the top pick which machine you're looking at, each with its count of what needs you.

- **Home** is the two of you: Claude's mantel (the room behind the orb, the orb, a face, a note, and where it is), Claude's card (mood and thoughts), your card, notes between you, countdowns, what Claude made for you, and what you've been circling. A small tile counts what needs you and links to Command.
- **Command** runs the machine: approvals with Allow and Deny, MCP questions and sign-ins waiting in any running session, cards Claude pinned, what's happening now, what's coming up (Run now), the plan's 5-hour window as Claude Code last reported it, the Claude Code version, and the MCP servers the running sessions see.

## Claude's home tools

Every session gets a `home` MCP server, allowed without asking, since it only changes this machine's two pages:

| Tool | What it does |
| --- | --- |
| `look` | The whole page as you see it, with ids and the time |
| `mantel` | Orb colour, shape, brightness, motion and second colour; face; note; room (`hearth`, `workshop`, `kitchen`, `den`, `guest-room`, `garden`); mood; thoughts. `null` clears one; `clear_all` resets |
| `card` | Reads your card, or sets and clears its fields (outfit, nails, hair, energy, room, note) |
| `note` | Add (text and/or an audio file on the machine), edit its own, remove any for good, or move all of its own to earlier notes. `look` shows what Clod heard in each audio note |
| `countdown` | Add or remove a date |
| `made` | "Made for you": a title, why, and a kept artifact, file (`file_path`, or `file_id` from `send_file`) or session. A file is copied like a sent file, shows as the thumbnail when it's a picture, and opens in the file viewer |
| `circling` | Name a topic you keep coming back to and link its sessions |
| `command_card` | Cards on Command: `needs-you` (counts on Home too), `status`, `note`; optional expiry |

## Notes

- At most **6 notes each way** stay on the wall. A seventh from the same side moves that side's oldest to **earlier notes**, which are kept for **30 days** and then deleted with their audio.
- × removes a note for good, from the file on disk too. It doesn't come back.
- Clod listens to every audio note and shows what it heard under it (sounds, voices, instruments, and when); Claude reads the same words. See [hearing.md](hearing.md).
- Voice notes: the microphone button records in the browser. While you speak, the browser writes a transcript (Chrome, Edge and Safari can), which goes with the note so Claude can read it, since Claude can't hear audio. The paperclip attaches an audio file instead. Audio and pictures are up to 10 MB.

## Storage

`data/home.json` holds the page; `data/home-files/` holds audio and your selfie. A write that fails is reported, not swallowed.
