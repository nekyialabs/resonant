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
| `card` | Reads your card, or sets and clears its fields (outfit, nails, hair, energy, room, note). It's the same card on every machine |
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

## Your card on every machine

Everything on Home belongs to one machine except **your card**, which is the same on all of them. Change it on any machine (on its page, or by telling that machine's agent in chat) and the others show the change a moment later. With more than one machine, the card says **every machine** and where it was last set ("set 08:54 on vps").

How it travels (`server/card-sync.ts`):

- Each Clod shares the card with the machines it holds a key to (the ones added under Machines), using the socket it already keeps open to each of them for notifications. Nothing polls.
- A change here is sent to every paired machine. A paired machine says when its card changed, and this one fetches it, takes in what's newer, and passes that on to the rest. When a machine comes back after being off, the two compare cards straight away.
- Each field and the selfie keep the time they last changed, clearing included. When two machines changed different fields while apart, both changes stay; when they changed the same field, the later one wins. A cleared field doesn't come back from a machine that was off.
- The selfie's picture is copied to the other machine before the card that shows it.
- Machines that aren't paired with each other still agree, as long as one Clod is paired with both (it passes changes along).

Routes a paired machine uses with its key: `GET /api/home/card`, `PUT /api/home/card/shared` (`{ card }`, merged in) and `PUT /api/home/card/files/:id` (the selfie's picture).

## Storage

`data/home.json` holds the page (each machine keeps its own copy of your card there too); `data/home-files/` holds audio and your selfie. A write that fails is reported, not swallowed.
