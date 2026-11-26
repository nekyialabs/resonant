# Clod

A minimal, always-on web UI that drives Claude Code. It finds the Claude Code sessions already on this computer, lets you pick any of them up in the browser, and keeps them running inside its own process.

It can also show the sessions of your other machines, each running its own Clod (see [docs/machines.md](docs/machines.md)).

## How it works

- **One Node process** runs the Claude Agent SDK in-process, the same engine as the `claude` CLI, with the same system prompt, settings, and CLAUDE.md files.
- **Session discovery.** Claude Code saves every session as a transcript under `~/.claude/projects`. Clod lists them all, grouped by folder, newest first.
- **Resume.** Sending a message to a listed session resumes it inside Clod. The session stays loaded between turns and closes after 30 idle minutes. You can pick it up again any time, here or in a terminal with `claude --resume`.
- **Fork.** If a session changed in the last few minutes, it may still be open in a terminal. Resuming it in two places at once would make the two copies overwrite each other, so the page offers to continue in a fork (a copy) instead, which is ticked by default.
- **Everyday session things.** Click a session's title (or press `F2`, or use **Rename** in the palette or a row's ⋯ sheet on a phone) to rename it; the name is saved in the transcript, so `claude --resume` shows it too, and renaming doesn't move the session to the top. While Claude works, the clock button next to Send queues your message for after this turn (the same as `Ctrl Enter`, and the way to do it on a phone). A reply written by a different model from the one the session uses now carries a small label with that model's name, so a switch from Sonnet to Opus mid-session is easy to see.
- **Permissions.** Tools ask before they run, like the CLI's default mode. The request shows up in the page with Allow and Deny.
- **Mods and commands.** Plugins and mods installed in Claude Code load in every session. A mod's status line shows under the composer, its toasts float at the top right, and its log lines appear as dim rows in the transcript. Typing `/` opens a menu of the session's commands: mod and plugin commands first, then skills and your own, then Claude Code's. For a session that isn't open here yet, Clod starts Claude Code briefly in its folder (no prompt, nothing saved) to read the list, then keeps it for 10 minutes. `CLOD_PLUGIN_DIRS` in `.env` loads extra plugin or mod folders, which helps while writing one. A pane a mod opens (`$.ui.open`) becomes a tab in the side panel's own Mods section, under the Workbench (drag the line between them to share the room, or show and hide it with the "Mods" button in the header), with working buttons, fields and pickers; the section opens on it when a mod opens it while you're there (wide screens only), and its × closes it. A pane opened with a size (`rows`) sits just above the composer as a dialog, and Escape closes it when the mod allows; one opened as a widget, or that you shrink, floats as a small card at the composer's top right. Rows a mod places in the conversation (`$.ui.place`) show where it put them. What a mod draws above the prompt shows just above the composer, and what it draws on a tool row shows under that row. Drawings (`Svg`) show as images, and a mod's own widgets (`Client`) run in a sandboxed frame that can't reach Clod's page. A theme a mod sets is offered by a palette button in the session's header, off until you turn it on. Set `CLOD_MOD_PANES=off` to turn all of this off, since it uses an internal part of the Agent SDK.
- **Hook reasons.** When a settings hook, an SDK hook or a mod refuses a tool call, the call's row says who stopped it and why. A Stop or other hook that fails shows as a warning line.
- **More machines.** Install Clod on another machine, run `npm run pair` there, and paste the link into **Settings › Machines** here. Its sessions show up next to this machine's, new sessions can start on either, and its notifications and routines work from here too. See [docs/machines.md](docs/machines.md), with `scripts/install-linux.sh` for Ubuntu and `scripts/install-windows.ps1` for Windows.
- **Settings.** The gear at the bottom of the sidebar (`Ctrl ,`) holds the theme, this device's notifications and app install, every device that gets notifications, each machine's defaults, routines, mods, usage and general settings (password and passkeys among them), your machines, and each machine's Claude Code version with an Update button.
- **Routines, timers and watchers.** The clock button in the sidebar opens Resonant's orchestrator, rebuilt for Claude Code. A routine sends a prompt on a schedule (weekdays at 9:00, every 4 hours, or any cron), a timer sends one once at a set time, and a watcher sends one when something is true (you've been away for 2 hours, or you've just come back) and then rests for a while. Each one goes to a new session in a folder or continues a session you pick. If that session is busy or may be open in a terminal, the run waits and tries again every minute for up to 6 hours. Runs ask before using tools like any session, so one may wait for you in the sidebar. "Away" means no Clod page has seen a key, click or tap from you. Times follow this computer's time zone, or `CLOD_TIMEZONE` in `.env`. Everything is kept in `data/routines.json`. Claude has the same control from inside any session: its `routines` tools (list, add, change, delete) can set up, retime, reword, retarget, pause or remove any of them without asking, and the ones it makes say "Set up by Claude" on the page.
- **Login.** Clod refuses to serve anything until `APP_PASSWORD` is set. Signing in sets a cookie that lasts 7 days. By default it only listens on `127.0.0.1`, so only this computer can open it.
- **Passkeys.** Settings › General › **Add a passkey** lets you sign in with Face ID, Touch ID, Windows Hello or a password manager instead of typing the password; the sign-in page then shows **Sign in with a passkey** and offers it in the password field's suggestions. The password keeps working on its own. A passkey works only at the address it was made at (the Tailscale `https://….ts.net` name, or `localhost`; a plain `http://` LAN address can't use passkeys), and only on the machine you sign in to: paired machines are reached through it. The list of passkeys (public keys only) is in `data/passkeys.json`; removing one in Settings stops it working.
- **Keyboard.** `Ctrl K` (`⌘K` on a Mac) opens the command palette: sessions, new sessions in a folder, and every action, including the side panel's tabs (Files, Preview, Library, Terminal), the model and permission-mode pickers, a direct switch to each mode, the Mods section, and renaming. `Ctrl /` lists all the shortcuts. New session is `Ctrl Shift O`, because browsers keep `Ctrl N` for themselves.
- **On a phone.** Open Clod at its https address (Tailscale) and add it to the home screen; it then opens in its own window and keeps its files on the phone, so it starts fast. Settings › Notifications and app turns on notifications for that device: one when a session needs approval, finishes a turn, or stops with an error, even with Clod closed. A device that has the session on screen stays quiet. On iPhone, notifications only work once Clod is on the home screen. On Android and desktop, an approval notification has Allow and Deny buttons. Each device chooses which events it hears about and can set quiet hours, when notifications arrive without sound. Under that, **Devices that get notifications** lists every phone and browser signed up, which one is this one, what each hears about and when it last got one; each can be renamed, sent a test, or removed (an old phone, a browser you stopped using). The installed app's icon shows how many sessions are waiting for approval. If the server can't be reached at start-up, Clod says so and keeps retrying instead of showing the sign-in page. The keys for this live in `data/vapid.json`; deleting that file signs every device out of notifications.

## Requirements

- Node.js 20.12 or newer (`node --version`)
- Claude Code signed in on this computer (run `claude` once and log in), or `ANTHROPIC_API_KEY` set in `.env`

## Set up

```powershell
cd C:\AI\rose-notes
npm install
copy .env.example .env     # then open .env and set APP_PASSWORD
npm run build
```

## Run it always-on with PM2

```powershell
npm install -g pm2
pm2 start ecosystem.config.cjs
pm2 save
```

Then open http://127.0.0.1:3199.

Useful commands: `pm2 logs clod`, `pm2 restart clod` (after `npm run build`), `pm2 stop clod`.

PM2 doesn't start itself when Windows boots. To start Clod when you log in, run this once yourself:

```
powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1
```

It registers a scheduled task named "Clod" that runs `scripts\clod-autostart.cmd` at logon, as you, without admin rights. Remove it with `Unregister-ScheduledTask -TaskName Clod -Confirm:$false`.

## Develop

`npm test` runs the server tests (usage, search and routes).

```powershell
npm run dev        # server with reload on save
npm run dev:web    # page with hot reload at http://localhost:5173, forwarding to the server
npm run check      # type-check both
```

## Layout

```
server/
  index.ts      HTTP routes, static page, WebSocket upgrade
  auth.ts       password gate and signed session cookie
  passkeys.ts   passkey sign-in (WebAuthn) and the list in Settings › General
  sessions.ts   lists sessions and reads history through the Agent SDK
  runner.ts     one live Claude Code session: prompt queue, streaming, permission requests
  hub.ts        WebSocket routing between pages and live sessions
  mods.ts       mod status lines and "/" command lists
  surface.ts    mod panes, dialogs, widgets, placed rows, bands, tool-row drawings and themes: the only file using the SDK's internal surface protocol
  machines.ts   paired machines: pairing, the relay to /api/m/<id>/ and /ws?machine=<id>
  peers.ts      this machine's side: pairing codes and peer keys other machines sign in with
  pair.ts       the `npm run pair` command
  orchestrator.ts  routines, timers and watchers: scheduling, waiting, run log
  conditions.ts    what a watcher waits for (away, back, time window, days)
  routines-routes.ts  /api/routines
  routine-tools.ts    the routines tools Claude gets in every session
  push.ts       web push: notifications for approvals and finished turns, and the device list
  protocol.ts   message types shared with the page
web/src/
  App.tsx           login, sidebar, new session
  SessionView.tsx   transcript, streaming, permissions, composer
  transcript.ts     turns saved and live messages into things to show
  components/Routines.tsx  the Routines view and its form
  shortcuts.ts      keyboard shortcuts
  pwa.ts            install, service worker, notifications on this device and the device list
  passkeys.ts       passkey sign-in and management in the browser
  sessionActions.ts palette actions the open session adds (pickers, Mods section)
  machines.ts       every machine's sessions, with offline machines' last list remembered
  settings/         the Settings dialog, one file per section (NotifyDevices.tsx, Passkeys.tsx…)
web/public/
  sw.js             service worker: file cache and notifications
  manifest.webmanifest, icons/   what a phone needs to install Clod
```

## Credits

Built on the [Claude Agent SDK](https://docs.claude.com/en/api/agent-sdk/overview). Ideas from [Resonant](https://github.com/nekyialabs/resonant) and [T3 Code](https://github.com/pingdotgg/t3code). Clod is not affiliated with T3 Code.
