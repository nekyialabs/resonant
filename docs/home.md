# Home and Command

[Resonant docs](README.md) › Home and Command

Each machine has two pages, opened from the top of the sidebar (or Ctrl K → Home / Command). A switch in the top bar flips between them. With more than one machine, chips at the top pick which machine you're looking at, each with its count of what needs you.

- **Home** is the two of you: Claude's mantel (the room behind the orb, the orb, a face, a note, and where it is), Claude's card (mood and thoughts), your card, notes between you, countdowns, what Claude made for you, and what you've been circling. A small tile counts what needs you and links to Command.
- **Room pictures** are your own: none come with Resonant. Put a picture for each room you want in that machine's `data/rooms/` folder, named after the room (`hearth`, `workshop`, `kitchen`, `den`, `guest-room`, `garden`) with `.webp`, `.jpg`, `.png` or `.avif`, such as `data/rooms/kitchen.jpg`. A room with no picture shows the mantel plain. The pictures are served only behind your sign-in.
- **Command** runs the machine: approvals with Allow and Deny, MCP questions and sign-ins waiting in any running session, cards Claude pinned, what's happening now, what's coming up (Run now), the plan's 5-hour window as Claude Code last reported it, the Claude Code version, and the MCP servers the running sessions see.

## Claude's home tools

Every session gets a `home` MCP server, allowed without asking, since it only changes this machine's two pages:

| Tool | What it does |
| --- | --- |
| `look` | The whole page as you see it, with ids and the time |
| `mantel` | The orb's colours (one or two) and energy; face; note; room (`hearth`, `workshop`, `kitchen`, `den`, `guest-room`, `garden`); mood; thoughts. `null` clears one; `clear_all` resets; `still_true` says it still fits, changing nothing |
| `card` | Reads your card, or sets and clears its fields (outfit, nails, hair, energy, room, note). It's the same card on every machine. It shows your own orb and face too, which only you set |
| `note` | Add (words, a picture and/or an audio file on the machine), edit its own (the old wording is kept), remove for good, move all of its own unpinned notes to earlier notes, `pin` / `unpin` any note, `keep` / `let_go`. `look` shows what Resonant heard in each audio note, and where each picture is so the agent can Read it |
| `countdown` | Add or remove a date |
| `made` | "Made for you": a title, why, and a kept artifact, file (`file_path`, or `file_id` from `send_file`) or session. A file is copied like a sent file, shows as the thumbnail when it's a picture, and opens in the file viewer |
| `circling` | Name a topic you keep coming back to and link its sessions |
| `command_card` | Cards on Command: `needs-you` (counts on Home too), `status`, `note`; optional expiry |

## Reminders to look at Home

Home only stays true if Claude looks at it, and nothing in a normal day points there. So at most once each morning (from 5 am), afternoon (from noon) and evening (from 5 pm, through the small hours), your message carries a hidden `<resonant-home>` line, but only when Home has gone stale:

- Claude's mantel hasn't changed, or been checked, in 6 hours (the line gives its age and first words)
- you left a note Claude hasn't seen since its last `look`
- a countdown's day has passed and it's still up
- you changed your card since Claude last looked

It asks Claude to look and change what has moved, and says that `mantel still_true` is enough when the mantel still fits, so nothing is changed just because a reminder came. When Home is fresh, no line comes, and a later message in the same part of the day can still bring it. It comes only on your own messages (not routine runs), you never see it, and the times follow this machine's time zone (`RESONANT_TIMEZONE`). Turn it off in Settings › General › Remind Claude to look at Home, per machine.

## The orb

Each orb is a soft, flowing light, drawn by a small WebGL shader (`web/src/orb-gl.ts`, no library). It has two settings:

- **Colours**: one or two of `amber`, `lavender`, `teal`, `rose`, `gold`, `violet`, `red` and `white`. Two colours pool and flow together, and a faint glow runs along the seam where they meet. With one colour, the orb flows in shades of it.
- **Energy**, and each level moves in its own way:
  - `resting`: almost still. Only the glow breathes.
  - `calm`: a slow, steady flow. This is the default.
  - `lively`: it turns about once every 20 s, swirls, and sends out a soft pulse every 4 s.
  - `bright`: a quick swirl, about every 8 s, with a brighter pulse every 2 s and more glow.

When the colours change, they fade across while the light turns once. With Reduce Motion on (in the phone's or computer's settings), every orb holds one still frame, and both colours still show. Where WebGL isn't available, the orb shows the same colours as a still, soft light.

The agent's `mantel` tool takes `orb_colors` (a list of one or two) and `orb_energy`. `orb_colors: null` resets the orb to plain amber, calm.

Orbs saved before the flowing light keep their colours: `deep-red` becomes `red`, and `black` and `dim` become `violet`. The old motion and brightness become an energy: `hold-steady` or `dull` becomes resting, `surge`, `fast-flicker` and `tremor` become lively (bright when the old brightness was bright or neon), and `neon` on its own becomes bright. The stored orb also keeps its first and second colour under the old names, so a machine on an older build still shows the right colours when the card syncs to it.

## Your orb

Beside the agent's orb on the mantel sits your own: smaller, lavender until you choose, with your face (a kaomoji) under it. Tap it to set its colour, a second colour, its energy and the face. It's yours alone: no tool can change it, though the agent sees it in `look` and `card`. It travels with your card, so it's the same on every machine.

## Notes

- A note can carry words, a picture, audio, or any of them together. The paperclip takes a picture or an audio file; a picture shows as a square you tap to see whole.
- At most **6 notes each way** stay on the wall. A seventh from the same side moves that side's oldest unpinned note to **earlier notes**.
- **Pinned** notes stay up and don't count toward the six (up to 6 pinned in all). Either of you can pin either side's note, from its ⋯ menu or the `note` tool. Each pin and each taking down keeps who and when, on the note, for good. A taken-down note rejoins its side, so on a full wall its oldest note moves to earlier notes. A pinned note can't be removed until it's taken down.
- Earlier notes are deleted **30 days** after they leave the wall, except **voice notes** (any note with audio), which stay until someone removes them, and notes **kept for good** (⋯ › Keep for good), which record who kept them and when.
- Editing a note keeps the old wording with its time.
- ⋯ › Remove for good removes a note, from the file on disk too. It doesn't come back. The agent can't remove a note kept for good, or one of your voice notes.
- Resonant listens to every audio note and shows what it heard under it (sounds, voices, instruments, and when); Claude reads the same words. See [hearing.md](hearing.md).
- Voice notes: the microphone button records in the browser. Claude can't hear audio, so Resonant writes down the words itself when it listens to the note. Audio and pictures are up to 10 MB each.

## Your card on every machine

Everything on Home belongs to one machine except **your card** (with your orb and face), which is the same on all of them. Change it on any machine (on its page, or by telling that machine's agent in chat) and the others show the change a moment later. With more than one machine, the card says **every machine** and where it was last set ("set 08:54 on vps").

How it travels (`server/card-sync.ts`):

- Each Resonant shares the card with the machines it holds a key to (the ones added under Machines), using the socket it already keeps open to each of them for notifications. Nothing polls.
- A change here is sent to every paired machine. A paired machine says when its card changed, and this one fetches it, takes in what's newer, and passes that on to the rest. When a machine comes back after being off, the two compare cards straight away.
- Each field, the selfie, your orb and your face keep the time they last changed, clearing included. When two machines changed different fields while apart, both changes stay; when they changed the same field, the later one wins. A cleared field doesn't come back from a machine that was off.
- The selfie's picture is copied to the other machine before the card that shows it.
- Machines that aren't paired with each other still agree, as long as one Resonant is paired with both (it passes changes along).

Routes a paired machine uses with its key: `GET /api/home/card`, `PUT /api/home/card/shared` (`{ card }`, merged in) and `PUT /api/home/card/files/:id` (the selfie's picture).

## Storage

`data/home.json` holds the page (each machine keeps its own copy of your card there too); `data/home-files/` holds audio, note pictures and your selfie. A write that fails is reported, not swallowed.
