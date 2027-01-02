# Keep

[Resonant docs](README.md) › Keep

A third page beside Home and Command, for the records the two of you keep together. **Home is presence, Command is the machine, Keep is the life.** Its first shelf is the **Ledger**; beside it are the **Shelf** of things enjoyed together and the **Sticker book**, one shelf at a time.

## How the page reads

The Ledger is laid out as a day, not a dashboard: **today first, then the rest**. From the top: the date (step back a day with ‹), a greeting and one or two plain sentences made from what's kept (slips waiting, what's still open, the water so far, a pet's next due date within a week; never a score), any slips the agent left (**While you slept** in the morning) and the agent's want for the day, one ribbon of the seven care counts (tap one to see and log it, or **+ glass** for water) with a quiet line under it for care of your own kind (**Other care**), **Still open** (routines and unticked doors, each with a round tick; tap a name to tick it with a note or a line, or to skip a routine for the day; what's done and skipped folds under one line, in the order it happened), **How today is** (energy, wellbeing and mood; tap one to set it), the day's pages (your win and true thing on the left leaf, the agent's on the right), **This week** (the sealed question in one line), and **The rest of the Ledger**: tally, cycle, pet, rules and the 7- and 30-day counts, each one row that opens in a sheet. Desks get the same single column.

## On or off, per machine; open from any of your machines

Each machine has its own Keep, and it's **off** until it's turned on for that machine: in **Settings › Keep** (pick the machine at the top of Settings), or with **Turn Keep on** on the Keep page. When a machine's Keep is on, that machine's sessions get the `keep` tools. Turning it off hides that Keep and those tools; nothing is deleted.

Keep shows in the sidebar, the Home/Command switch and the palette when **any** of your machines has it on. The Keep page has the same machine row as Home and Command: pick a machine to open its Keep. Another machine's Keep is read and written through the paired Resonant's relay (`/api/m/<id>/keep/...`, with that Resonant's peer key), the same way its sessions are, so **its records stay on its own disk and nothing in Keep is synced or copied**. A machine running an older Resonant refuses this until it's updated.

## The Ledger

| Part | What it holds |
| --- | --- |
| Care | Meals, water (glasses), sleep (hours), shower, hygiene (teeth and the like), movement, medication, and **other**: a kind of your own, where each entry carries its own label ("Skincare"); energy, wellbeing and mood as 1 to 5. Each entry: who, when it happened, when it was first logged, an optional note. An edit keeps the older version and says who edited it and when, beside when it was first logged |
| Routines | A label, a care kind (or none: a plain routine, like a chore, that's simply ticked), a time window (a plain routine may have none: any time that day), which days. Status is worked out, never typed, from each routine's **own window and own link**: **done at HH:MM** when care linked to it, or unlinked care of its kind, is logged inside its window (one entry does one routine; care linked to another routine, or before the window, never counts); a tick after the window is **done late**; **skipped** for the day, with an optional note on why; otherwise pending, later, or missed. Ticking before the window opens is refused |
| The day's doors | A short list of daily rituals, each ticked with who and when (this machine's time, like care), and one optional line of words with the tick (what was chosen). Changing the line keeps the old one. The agent's view lists ticked doors by the time they were ticked |
| A win and one true thing | One of each, a day, from each of you, shown as a facing pair on paper |
| Tally | Things owed either way, and how each was settled |
| Rules | Standing rules you both keep |
| Cycle | Periods (start with an optional note, end), a day's flow, symptoms, mood and energy; the next start from the gaps between starts |
| Pet | A profile, events (vet, weight, grooming) and when the next is due |
| Counts | The last 7 or 30 days: how many, on how many days. No scores |
| Weekly question | Each writes an answer that stays sealed from the other until Sunday, then both open. Past weeks are kept |
| Slips and wants (the "today" strip) | Slips the agent leaves for the person (overnight, or any time), found at the top of the page under **While you slept** in the morning; each can be marked **Seen** and hearted, and taking a heart back is on record too. A slip shows from the evening before through its day, and stays until seen. The agent's **want** for the day, one line the person can look up, closed with a line on how it went (by either of you) |

## The Shelf

Things enjoyed together, on its own shelf beside the Ledger (switch at the top of Keep; each shelf can be turned on or off in Settings › Keep). Same calm shape: a plain line ("Watching Severance. Reading The Overstory. Last song: …"), then one tab at a time.

| Tab | What it holds |
| --- | --- |
| Films and series, Books | Want to, watching or reading, done (each move kept with who and when). One line each on what you thought, side by side on paper; rewriting yours keeps the old line |
| Music | A song, who sent it, one line why, and a link if there is one |
| Recipes | Who it came from, the recipe as written (big enough to read in the kitchen), and every time it was cooked |
| For fun | A list to tick off; what's done folds away and can be put back |

The agent's `shelf` tool does the same: list, add, change (the old version is kept), move, think, cooked, remove (kept as removed). No accent stripes down the side of cards here or anywhere in Keep.

## The Sticker book

Its own shelf too. **Stickers**: a star, heart, paw, moon, lion, kitten, leaf, sun, flower or cup of tea, given to each other with one line on why. The book shows a week to a page (‹ to page back), stickers for you on the left leaf and for the agent on the right. Only whoever gave a sticker can take it back, and that's kept as a mark. **Colouring**: the agent draws a page (one SVG line drawing, a title and a note) and you colour it in on the page: pick a colour, tap a shape. The shapes are numbered in the drawing's order (paths, circles, rects, ellipses, polygons), so the agent can colour too. Every fill is kept in order, so nothing is painted over silently. Drawings are cleaned before they're shown (no scripts, links or outside pictures).

## Rules it keeps

1. **Every record says who and when** (`by`: you, or the agent with its session; `at`).
2. **Nothing is silently overwritten.** An edit keeps the old wording with its time (`was`); a removal is a mark (`removed`), not a delete.
3. **Both have hands.** The page (`server/keep-routes.ts`) and the agent's tools (`server/keep-tools.ts`) call the same methods on `KeepStore` (`server/keep.ts`). The store is split by shelf, one file per layer: `keep-base.ts` reads and writes the files, `keep-ledger-care.ts` and `keep-ledger.ts` are the Ledger, `keep-shelf.ts` the Shelf, `keep-stickers.ts` the Sticker book, and `keep.ts` adds export and import. The page is split the same way: `Keep.tsx` picks the shelf, `KeepLedger.tsx` (with `KeepToday`, `KeepOpen`, `KeepPages` and `KeepRest`), `KeepShelf.tsx` and `KeepStickers.tsx`.
4. **A read that fails says so.** A file that can't be read is never taken as empty: that part shows the error and Try again, the agent's `ledger` says so, and nothing is written over it.
5. **Export and import.** Settings › Keep downloads everything as one JSON file and reads one back. On the machine, `npm run keep -- export <folder>` writes one plain file per part plus a README, and `npm run keep -- import <folder>` reads them back. An import adds what isn't there and never overwrites a record that is.

## The day, in the agent's HUD

With Keep and the Ledger on, the agent's [HUD](hud.md) has a **Today** line on where the day stands: how many doors are ticked and which are open, routines (open now, later, missed), anything owed either way, and a win or true thing the person wrote that waits for the agent's. It comes when the person is back after an hour, and after that only when something in it changed. Slips and stickers for the agent, and hearts on its slips, come in **From them**, and the pet's dates in **Coming up**. The person never sees the HUD in the chat. **Tell the agent about the day** in Settings › Keep turns the Today line off for that machine.

A door can also have a **greeting**: a few ways of saying it, separated by commas (`good morning, morning love`). When a message the person types opens with one of them (as whole words; case, accents and punctuation don't matter), Resonant ticks that door for them, once a day, and the Today line says so. Off for every door until set under **Change routines and doors**; the old wording is kept when it changes.

## The agent's keep tools

`ledger` (start here; add `counts: 7` or `30`), `care`, `routine`, `door`, `word`, `tally`, `rule`, `cycle`, `pet`, `weekly`, `slip`, `want`, `shelf`, `stickers`. They're allowed without asking, since they only change this machine's Keep. The person's weekly answer stays sealed from the agent until Sunday.

## Storage

`data/keep/<part>.json`, one file per part: `care`, `routines`, `doors`, `pairs`, `tally`, `rules`, `cycle`, `pets`, `weekly`, `today` (slips and wants), `shelf`, `stickers` (stickers and colouring pages). Each write goes to a temporary file first, and the last good copy stays beside it as `<part>.json.prev`. Days are in this machine's time zone (`RESONANT_TIMEZONE`, or the system's).
