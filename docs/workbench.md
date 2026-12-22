# The Workbench side panel

[Resonant docs](README.md) › The Workbench side panel

The side panel sits to the right of the conversation. Open it with the panel button in the session's header, or, on a wide screen, with the slim column of icons at the conversation's right edge that shows while the panel is closed. A dot on that column marks Diff when the session changed files and Preview when a dev server printed an address. Drag the panel's left edge to resize it; Resonant remembers the width.

Its tabs, left to right:

| Tab | What it shows |
| --- | --- |
| **Diff** | Every file the session changed, from before the session to the file on disk now. A file tree on top, then one diff per file with real line numbers. |
| **Terminal** | A real shell in the session's folder, on the machine the session runs on. |
| **Commands** | The commands Claude ran in this session, with their output. |
| **Files** | The session's folder. Files the session changed have a dot. |
| **Preview** | A small browser for the session's dev server, or for an HTML page in its folder. |
| **Library** | Every kept artifact on this computer, searchable, pinned ones first. |

After those come pinned artifacts and files (they show in every session), then one tab per open kept artifact, then tabs that mods add (see [Mods and plugins](using-resonant.md#mods-and-plugins)).

## Terminal

A real shell (xterm.js on the page, node-pty on the machine; ConPTY on Windows). Picking the tab, ``Ctrl+` ``, or "Show Terminal" in the palette opens one in the session's folder if the session has none; **+** opens another, and each chip's × closes it. The shells live in that machine's Resonant, not in the page: a reload, another device, or a phone waking up gets the same shell back with its last 1 MB of output. A shell nobody has looked at for 12 hours closes, and so does every shell when Resonant stops or the password changes. At most 12 run at once per machine.

While a shell has focus, keys go to it (Ctrl+B, Ctrl+K, F2 and the rest), except ``Ctrl+` `` and F6. On a phone a row of keys sits under it: Esc, Tab, a Ctrl that applies to the next key, arrows, `| ~ / -` and Paste.

Settings › Terminal, per machine:

- **Terminal on this machine** (on unless switched off). Anyone signed in can open shells, which run as the account Resonant runs as. Switching it off closes the open ones.
- **Open from other machines** (off unless switched on). Whether the Resonants paired with this machine can open shells on it for whoever is signed in to them. Only someone signed in to this machine's own Resonant can switch it on; through a paired machine it can only be switched off. Switching it off closes their open screens.
- **Shell**: one of the shells found on the machine (PowerShell 7, Windows PowerShell, Command Prompt, Git Bash, WSL; or the login shell, bash, zsh, fish, sh). Not a path, so a request can't name another program.
- **Open now**: every shell on the machine, with Close.

The shell gets Resonant's environment without `APP_PASSWORD`, plus `TERM=xterm-256color`. node-pty ships ready-built for Windows and Linux (x64 and arm64), so `npm install` needs no compiler. If it didn't install, the tab says so and the rest of Resonant works as before.

## Diff

- **Revert file** puts a file back as it was before the session, after a confirm (or deletes it if the session created it). If the file changed after Claude's last edit, it says so and asks again. Claude is told with your next message.
- **Open in editor** opens the file at its first change, on the computer the session runs on (`code --goto`, or the command in `RESONANT_EDITOR`).
- **Comments.** Hover a line and click the speech bubble to comment on it. Comments collect at the bottom and go to Claude together as one message.
- **Big sessions.** Resonant reads a session's transcript once and then only what was added since, diffs each version of a file once, and starts diffs longer than 400 lines folded (the header says how many lines). Files scrolled out of view aren't laid out until you reach them.
- The "before" comes from the transcript: Claude Code saves the original file with each edit. For older transcripts Resonant works backwards through the edits; when neither works it shows each edit on its own and Revert is off.

## Files

Pick a file to see it. Code has line numbers, Markdown reads as a document (or as source), HTML and SVG render in the artifact sandbox, and images show as images. Pin a file to keep it as a tab in every session. For `.html`, `.svg` and `.md` files there are two more buttons: **Preview** (pages only) opens the page in the Preview tab with its own CSS, scripts and images, and **Keep** copies the file into the library as an artifact.

## Preview

Preview shows two kinds of page:

- **A dev server** on the computer the session runs on. The chips under the address bar are the `localhost` addresses the session's commands printed, newest first. You can also type one (`localhost:5173`, `:3000/settings`).
- **A page in the session's folder.** Chips for `.html` files Claude wrote, or type a path like `site/index.html`. The folder is served as plain files, so relative CSS, scripts and images load.

The address bar follows the page as you click around in it. A red count appears when the page reports errors (uncaught exceptions, failed promises, `console.error`); click it to read them. The phone button narrows the page to a 390px phone width. The open-in-a-new-tab button opens the same page on its own.

### Pointing at the page

Three ways to show Claude what you mean. Each puts a chip in the message box, so you can add a line and send it with the rest (or take it off again).

- **Pick element** (the pointer button). The page outlines whatever is under the pointer; click (or tap) it. Claude gets its selector, text, HTML, a few styles, the React or Vue component when the page has one, and a picture of just that element. The click doesn't reach the page. Esc or Stop turns it off.
- **Mark up** (the highlighter). Resonant takes a picture of the page, at the frame's size and where it's scrolled, and you draw boxes, arrows or lines on it. Ctrl+Z undoes.
- **Errors.** When the page reported errors, the list under the red count has **Add to message**.

Pictures come from a fresh load of the page in the same headless browser as Claude's preview check, so something you opened or typed in the page since isn't in them. What Pick element says about the element (selector, text, HTML) comes from the page as you see it. Pointing works for pages shown through the preview port, not for another machine's sessions.

### How it works: the preview port

Pages load through Resonant's **preview port** (`RESONANT_PREVIEW_PORT`, 3198 by default), not straight from your browser. That's what makes `localhost` mean the computer Resonant runs on, and lets an `http` dev server show inside Resonant over `https`, and from a phone.

The preview port is a separate origin on purpose. A previewed page, and any script it pulls in from the internet, can't read Resonant's page, its storage or its sign-in cookie, can't open Resonant's WebSocket, and can't post to Resonant's API (Resonant refuses changes that come from another origin). Resonant's own cookies are also removed from every request before it reaches the dev server.

Nothing on the preview port works without a ticket. Resonant's page (signed in) asks for one, the frame opens it, and the preview port sets a signed cookie for itself that names what to show. One preview per browser at a time: opening another replaces it.

What Preview may show:

- Only this computer (`localhost`, `127.0.0.1`, `::1`). Add other hosts, such as a LAN address, with `RESONANT_PREVIEW_HOSTS`.
- Only ports in `RESONANT_PREVIEW_PORTS` (`1024-65535` by default, or a list like `3000-3999,5173`), and never Resonant's own two ports.
- In a session's folder: no hidden files or folders (`.env`, `.git`), and nothing outside the folder, even through a symlink.

Dev servers' hot reload (their WebSocket) goes through too. The proxy sends each dev server its own address as `Host`, so Vite's host check is happy.

### Over Tailscale and on a phone

Over Resonant's `https://…ts.net` address, the preview port needs an https address of its own. The installers set this up. To do it by hand, run once on the computer Resonant runs on:

```
tailscale serve --bg --https=8443 http://127.0.0.1:3198
```

If Resonant itself already uses https port 8443, use another (`--https=10000`) and set `RESONANT_PREVIEW_HTTPS_PORT=10000` in `.env`. If the preview port has some other address altogether, set `RESONANT_PREVIEW_URL` to it. Until it's reachable, the Preview tab shows the command to run.

On the computer itself (`http://127.0.0.1:3199`), the preview port works with no setup. If the port can't open, Preview falls back to loading `localhost` addresses straight in your browser, as before.

Sessions on another machine: Preview loads their addresses straight in your browser, so `localhost` means the device you're on. Proxying another machine's dev servers isn't built yet.

## Claude's preview check

Every session Resonant runs gets a `preview` tool (`mcp__resonant__preview`, allowed without asking). Claude uses it to look at a page the way you would: Resonant renders it in a headless browser on the same computer and gives Claude a screenshot plus the page's console errors and warnings, uncaught exceptions and failed requests. It can check:

- a dev server (`url: "localhost:5173"`), under the same rules as the Preview tab;
- an HTML file in the session's folder (`file: "site/index.html"`), through the preview port so relative files load;
- an HTML string, such as an artifact before it's shown (`html` with `artifact: true` frames it in Resonant's theme and fonts).

Options: `device: "phone"` (390×844), `full_page`, `selector` (one element), `color_scheme` (dark by default), `wait_ms`. In the conversation, each check is a row ("Checked localhost:5173 · no errors", or how many problems) with the screenshot under it; click the screenshot to see it larger, and open the row for the full report.

A checked page can reach this computer's dev servers (as Preview can) and the public internet, for fonts and CDNs. It can't reach Resonant's own ports, your local network, your tailnet or a cloud provider's metadata address; those show up as failed requests marked "blocked". Hosts in `RESONANT_PREVIEW_HOSTS` are allowed.

"Dev servers" means anything on this computer's own address with a port in `RESONANT_PREVIEW_PORTS`, and by default that's every port from 1024 up. So if other things run there without a sign-in of their own (a database's admin page, a local model server), a checked page can reach them too. To close that off, list only the ports your dev servers use, such as `RESONANT_PREVIEW_PORTS=3000-3999,5173`, in `.env` and restart Resonant.

The browser is whichever Chromium the computer has: `RESONANT_BROWSER` (a path to Chrome, Edge or Chromium), then Playwright's own (`npx playwright install chromium`), then an installed Chrome, then Edge, which every Windows computer has. It starts on the first check and closes after three idle minutes.

## Artifacts

Claude's `artifact` tool (`mcp__resonant__artifact`) puts something in front of you:

- **show** draws it once, inline in the conversation (a chart, a diagram, a mockup). Hover it to copy the source, open it full screen, or **Keep** it.
- **keep** adds a card that opens as a panel tab, with versions, Read and Source views, Compare with the version before, editing (saved as your own version, and Claude gets it with your next message) and pinning.

HTML and SVG artifacts run in a sandboxed frame with no access to Resonant's page, and no network except https libraries, styles, images and fonts. They get Resonant's colours as CSS variables, follow light and dark mode live, and now use Resonant's own fonts (Lora, Inter, JetBrains Mono) through `--font-serif`, `--font-sans` and `--font-mono`.

**Files Claude writes.** A Write or Edit row for an `.html`, `.svg` or `.md` file has a **Changes / Page** (or Drawing, Document) switch when you open it, to see the file as it renders. A page rendered there can't load files next to it, so it says so; its **Preview** button shows it whole. **Keep** copies the file into the library as an artifact (`file-<name>`), and Claude is told; keeping it again after it changed adds a version.

Artifacts belong to their session: Claude's versions are read from the transcript, and the library (`data/library/`) holds copies plus your own edits, so they survive restarts and forks.

### claude.ai artifacts

Claude Code has its own `Artifact` tool for pages on claude.ai (`claude.ai/artifact/<id>`): it publishes a local page to your claude.ai account, lists your artifacts and reads one back. Claude Code turns it off when an app runs it through the Agent SDK, so Resonant switches it on for a machine's sessions when **Settings › General › claude.ai artifacts** is on (it sets `CLAUDE_CODE_ARTIFACT=1`; a line in `.env` wouldn't reach sessions, because Resonant drops inherited `CLAUDE_*` variables). It's off until turned on, and new sessions pick it up. It needs Claude Code signed in with a claude.ai account.

claude.ai won't let its pages load inside another site, so Resonant shows its own copy:

- When Claude publishes a page or reads one (from a link you give it), a card shows in the conversation. It opens the copy beside the chat, like a kept artifact, and its arrow opens the live page on claude.ai.
- The copy is taken the moment the tool answers (`data/library/claude-ai/<tool call>.json`), from the file Claude published or the file the read saved, and goes into the library at turn end as `claude-<id>`. Publishing or reading the same page again adds a version when it changed. The Library marks these "claude.ai".
- It's a copy: parts of a page that need claude.ai (saving shared data, asking Claude, knowing who's viewing) don't work in it. Someone else's shared artifact reads back as a summary, not the page, so there's nothing to show.
- With the switch on, Resonant's guide tells Claude to use its own `artifact` tool to show things here, and to publish to claude.ai only when you ask for claude.ai or a link.

Full pages (claude.ai's or any) get `data-theme` set to Resonant's mode unless they set their own, so a page that themes itself that way follows light and dark.

## Settings in `.env`

| Variable | Default | What it does |
| --- | --- | --- |
| `RESONANT_PREVIEW` | on | `off` turns the preview port off. |
| `RESONANT_PREVIEW_PORT` | 3198 | The preview port. |
| `RESONANT_PREVIEW_HTTPS_PORT` | 8443 | The https port `tailscale serve` gives it. |
| `RESONANT_PREVIEW_URL` | | The preview port's full address, when it's something else. |
| `RESONANT_PREVIEW_HOSTS` | | Hosts besides this computer that Preview may show, comma-separated. |
| `RESONANT_PREVIEW_PORTS` | 1024-65535 | Ports on this computer that Preview may show and a checked page may reach. |
| `RESONANT_BROWSER` | | A Chromium executable for Claude's preview check. |
| `RESONANT_EDITOR` | code | The editor Open in editor starts (it must take `--goto path:line`). |

## Where the code is

```
server/
  workbench.ts        Diff, revert, files and Open in editor routes
  claude-artifacts.ts claude.ai pages from Claude Code's Artifact tool: reading calls, copies
  changes.ts          what a session changed, read a bit at a time from its transcript
  library.ts          the artifact library, pins and notes for Claude
  library-routes.ts   their routes, and keeping a file as an artifact
  artifacts.ts        the artifact and preview tools Claude gets
  preview.ts          the preview port: tickets, the dev server proxy, session folders
  preview-check.ts    Claude's preview check
  preview-network.ts  what a checked page may reach
  browser.ts          the shared headless browser
  artifact-theme.ts   Resonant's artifact theme and fonts on the server
web/src/
  components/SidePanel.tsx     the panel, its tabs, resizing and the closed-panel launcher
  components/ChangesPanel.tsx  Diff
  components/FilesPanel.tsx    Files
  components/PreviewPanel.tsx  Preview
  components/LibraryPanel.tsx  Library
  components/Artifacts.tsx     artifact rendering, the sandboxed frame, fonts
  components/FileShow.tsx      files Claude wrote, shown as pages
  workbench.ts                 the panel's shared state
  workbench.css                its styles
```
