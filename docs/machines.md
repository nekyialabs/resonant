# More than one machine

[Resonant docs](README.md) › More than one machine

Resonant can show the sessions of several machines on one page. Each machine runs its own Resonant, with its own Claude Code sign-in, sessions and folders. The Resonant you sign in to passes your requests on to the others, so the work always runs on the machine it belongs to.

```
 browser / phone ──► Resonant on the PC ──► its own Claude Code sessions
                          │
                          └──(Tailscale, peer key)──► Resonant on the VPS ──► the VPS's sessions
```

## How machines trust each other

- **Pairing.** On the machine you want to reach, `npm run pair` prints a pairing link like `https://vps.tail1234.ts.net/#pair=K7QX-M2PD`. The code works once and only for 10 minutes. Treat it like a password until it's used.
- **Peer key.** Pasting the link into **Settings › Machines** on another Resonant (click the machine name at the bottom of the sidebar, or Ctrl K → Machines) trades the code for a long random key. The machine being reached keeps only a hash of it in `data/peers.json`. The machine holding it keeps it in `data/machines.json`, readable only by its owner.
- **What a key opens.** A key opens that machine's sessions, usage and search, and it can start and steer sessions there. Those sessions run commands and change files, so a key is full use of that machine: anyone who gets into the machine holding the key can do the same. It can't list, add or reach further machines, so links never chain: if the PC can reach the VPS, the VPS can't use the PC's key to reach anything else.
- **Passwords stay home.** Each machine keeps its own `APP_PASSWORD`. Pairing never sends it.
- **Revoking.** **Forget** in Settings › Machines gives the key back if the other machine is up. On the machine being reached, `npm run pair -- list` shows who holds a key and `npm run pair -- revoke <id>` cancels one. Settings › Machines there lists them too, under "Machines that can reach this one".
- **Network.** Resonant listens on `127.0.0.1` only. `tailscale serve` gives it an `https://…ts.net` address that only your tailnet can open. Nothing is opened to the public internet.

Pairing works both ways. Pair the VPS from the PC and the PC from the VPS, and you can sign in to whichever one is up and still see both.

Pair one way only unless you need both. A machine that holds a key to another is only as safe as itself: if the VPS can reach the PC, someone who breaks into the VPS can run things on the PC. Pairing from the PC to the VPS (the PC holds the key) keeps the PC out of reach of the VPS. Pair back only if you need to sign in to the VPS and see the PC from there.

## Devices: the iPhone app

The Resonant iPhone app connects with a device key instead of the password. It's yours, like a signed-in page, so unlike a peer key it can reach every paired machine through the one it connects to.

The app isn't part of Resonant's releases yet, so **Settings › Devices** only shows once an iPhone has been connected to this Resonant, or with `RESONANT_IPHONE_APP=1` in `.env` and a restart.

- **Connecting.** **Settings › Devices › Add iPhone app** shows a QR code that works once, for 10 minutes. It holds a `resonant://pair?...` link with this Resonant's address (the one the page is open at, or `RESONANT_PUBLIC_URL` or the Tailscale name when the page is at localhost) and a long one-time code. The app trades the code for its key. Nothing is typed. Closing the code without using it cancels it.
- **Kept as a hash.** Resonant keeps only a hash of each device key, in `data/devices.json`, with its name and when it was last used.
- **Web views.** The app can trade its key for a sign-in cookie that lasts a day, for the pages it shows inside itself (Preview, artifacts). That cookie stops working with the key.
- **Revoking.** **Revoke** in Settings › Devices stops the key and its cookies at once, and closes anything it has open. Signing out in the app gives its key back. A new password disconnects every iPhone, since whoever had the old one could have added one.

## Add an Ubuntu machine (a headless VPS is fine)

Sign in to Claude Code on it first, as your normal user (run `claude` once). Tailscale should be up (`sudo tailscale up`). Then:

```bash
git clone https://github.com/nekyialabs/resonant.git ~/resonant
cd ~/resonant
bash scripts/install-linux.sh
```

The script:

1. installs Node.js 22 if it's missing or too old,
2. installs packages and builds Resonant,
3. creates `.env` with a random password and `HOST=127.0.0.1`, and keeps an existing `.env` if there is one,
4. starts Resonant under PM2 and makes PM2 start at boot (systemd),
5. runs `tailscale serve` so the tailnet can reach Resonant over https. If another site already uses https on 443, Resonant gets port 8443,
6. prints a pairing link.

Then, on your main Resonant, open **Settings › Machines**, paste the link and choose **Pair**.

Sessions you run in a terminal or tmux on that machine keep running as before. Resonant lists them too, and if one changed in the last few minutes it offers to continue in a fork, so the two copies don't overwrite each other.

Run the script again at any time. It keeps `.env` and only redoes what is missing.

## Add a Windows PC

Sign in to Claude Code on it first (run `claude` once). Install Tailscale and sign in. Then, in a normal PowerShell window (not as administrator):

```powershell
git clone https://github.com/nekyialabs/resonant.git C:\resonant
cd C:\resonant
powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1
```

The script does the same as the Ubuntu one: it installs Node.js with winget if it's missing, builds Resonant, creates `.env` with a random password, starts Resonant under PM2, registers the "Resonant" logon task so it starts when you log in, runs `tailscale serve`, and prints a pairing link. If tailscale serve asks you to turn on HTTPS for your tailnet, follow its link and run the script again. It is safe to run again.

## Pair your Windows PC the other way

Skip this unless you need it (see "How machines trust each other" above): it lets the VPS start sessions on the PC. So the VPS's Resonant can reach the PC too, run this in the PC's Resonant folder:

```powershell
npm run pair
```

It finds the PC's Tailscale name by itself. If Resonant is served on another address, set `RESONANT_PUBLIC_URL` in `.env` first. Paste the link into **Settings › Machines** on the VPS's Resonant.

## Update a machine

```bash
cd ~/resonant && git pull && npm ci && npm run build && pm2 restart resonant
```

On Windows, in PowerShell: `git pull; npm ci; npm run build; pm2 restart resonant`. A Claude Code update made from Settings lives in `data/claude-code/` and is kept through this.

Keep machines on the same version where you can. The relay forwards requests unchanged, so a page newer than a machine's Resonant may ask it for things it doesn't know yet. When paired machines run different Resonant commits, the Settings button gets a dot and Settings › Machines says which, with the update command to copy.

## Claude Code on each machine

Settings › Claude Code shows, for each machine, two copies of Claude Code:

- **Built into Resonant.** Resonant runs Claude Code through the Agent SDK, which carries its own copy. **Update** installs the newest SDK into that machine's `data/claude-code/` folder, checks that it loads, that its Claude Code starts and (with mod panes on) that mod panes will still work, then restarts Resonant under PM2, which takes a few seconds; the page reconnects by itself. It waits while a session there is working. It never changes `package.json` or `package-lock.json`, so the next `git pull && npm ci` deploys as usual and the update is kept. If Resonant stops within a minute of starting on the new version, it goes back to the repository's version by itself. **Use the repository's version** goes back by hand.
- **In the terminal.** The `claude` command your terminal and tmux use is a separate install that updates on its own. **Update** runs `claude update` on that machine.

The newest versions come from the npm registry, checked at most once an hour.

## When a machine is off

Its sessions stay in the sidebar, dimmed and marked **Offline**, as they were the last time it answered (this browser remembers that list, so it survives a reload). Opening one says the machine isn't reachable; pinning, settling, renaming and new sessions in its folders wait until it's back. The switcher marks it offline too. Resonant checks again every 30 seconds and brings it back to life when it answers. Everything else keeps working. Forgetting a machine in Settings › Machines also forgets its remembered list.

## Using it

- **The switcher** at the top of the sidebar shows every machine, or one. It appears once a second machine is paired. With every machine shown, folders and search hits carry a small machine tag.
- **The session header** names the machine a session runs on, under its title, once a second machine is paired.
- **New session** asks which machine first, then offers that machine's folders.
- **Usage** adds up the machines in view.
- **Routines** belong to the machine they run on. With more than one machine, the Routines view has a machine picker at the top.
- **Notifications** from a paired machine's sessions reach the devices you turned them on for here, with the machine's name in the title. Tapping one opens the session on that machine. Approvals from a paired machine have no Allow and Deny buttons on the notification; tap it to answer on the page.
- **Your Home card** is the same on every machine: change it on one and the others follow. The rest of Home stays with each machine. See [home.md](home.md#your-card-on-every-machine).
- **Rename** any machine, this one included, with the pencil in Settings › Machines. This machine's own name is what machines that pair with it later see.
- A session's link includes its machine (`#<machine>/<session>`), so a bookmark opens it on the right one.
