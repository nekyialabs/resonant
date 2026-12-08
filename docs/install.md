# Install Resonant

[Resonant docs](README.md) › Install

This page takes you from nothing to Resonant running on your computer. It takes about ten minutes, most of it waiting for downloads.

- [Before you start](#before-you-start)
- [Install on Windows](#install-on-windows)
- [Install on Linux](#install-on-linux)
- [Install by hand (macOS, or any system)](#install-by-hand-macos-or-any-system)
- [What the installer did](#what-the-installer-did)
- [Open Resonant and sign in](#open-resonant-and-sign-in)
- [Where things live](#where-things-live)

When it's running, carry on with [Getting started](getting-started.md). To use it from your phone, see [Use Resonant on your phone](phone.md).

## Before you start

You need four things on the computer Resonant will run on.

1. **Claude Code, signed in.** Resonant runs Claude Code for you, with Claude Code's own sign-in. Install it ([Claude Code's set-up guide](https://code.claude.com/docs/en/setup)), then run `claude` once in a terminal and sign in. Do this as the same user who will run Resonant. If you use an API key instead of a Claude plan, you can put `ANTHROPIC_API_KEY` in Resonant's `.env` later.
2. **Git**, to download Resonant. On Windows, install [Git for Windows](https://git-scm.com/download/win) (or run `winget install Git.Git`). On Ubuntu, `sudo apt install git`. A Mac offers to install it the first time you type `git`.
3. **Node.js 20.12 or newer.** The Windows and Linux installers install it for you if it's missing. Check what you have with `node --version`.
4. **Tailscale (optional, but you'll want it for your phone).** [Tailscale](https://tailscale.com/download) is a private network between your own devices. Resonant only listens on the computer itself, and Tailscale is how your phone and your other machines reach it safely, with a proper `https://` address. Install it and sign in before you run the installer, and the installer sets it up for you. You can also add it later: see [Use Resonant on your phone](phone.md).

The first time it starts, Resonant also downloads its hearing models in the background, about 600 MB (see [Hearing audio](hearing.md)). Nothing waits for them.

## Install on Windows

Open **PowerShell** as yourself (a normal window, not "Run as administrator"). Then run these three lines. You can put Resonant in any folder; `C:\resonant` is only an example.

```powershell
git clone https://github.com/nekyialabs/resonant.git C:\resonant
cd C:\resonant
powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1
```

The installer prints what it's doing. At the end it shows:

- **Your password**: "Created .env with a new password: …". Copy it somewhere safe. You'll type it to sign in. (It's also kept in the `.env` file in Resonant's folder, as `APP_PASSWORD`.)
- **Where Resonant is running**: `http://127.0.0.1:3199` on this computer, and an `https://….ts.net` address if Tailscale is set up.
- **A pairing link**, for connecting another Resonant to this one. You can ignore it if this is your only machine.

If it says Node.js was installed but the window can't see it yet, close PowerShell, open a new one, and run the last two lines again. If `tailscale serve` asks you to turn on HTTPS for your tailnet, follow the link it gives, then run the installer again. Running it again is always safe: it keeps your `.env` and only redoes what's missing.

## Install on Linux

The installer is made for Ubuntu (other Debian-based systems usually work), with or without a screen, so a small server or VPS is fine. Run it as your normal user, the one signed in to Claude Code, not as root. It asks for your `sudo` password when it needs it.

```bash
git clone https://github.com/nekyialabs/resonant.git ~/resonant
cd ~/resonant && bash scripts/install-linux.sh
```

At the end it prints your new password, where Resonant is running, and a pairing link, the same as on Windows. Copy the password somewhere safe. It's also in `~/resonant/.env` as `APP_PASSWORD`.

If Tailscale isn't installed yet, the installer says so. Install it (`curl -fsSL https://tailscale.com/install.sh | sh`, then `sudo tailscale up`) and run the installer again.

## Install by hand (macOS, or any system)

There's no installer for macOS yet, but Resonant runs there the same way. These steps also work on Windows and Linux if you'd rather do it yourself.

```bash
git clone https://github.com/nekyialabs/resonant.git ~/resonant
cd ~/resonant
npm install
cp .env.example .env        # on Windows: copy .env.example .env
```

Open `.env` in a text editor and set a password on the `APP_PASSWORD=` line. Resonant won't open without one. `.env.example` explains every other setting; the defaults are fine to start.

Then build it, and run it with PM2, which keeps it running in the background and restarts it if it stops:

```bash
npm run build
npm install -g pm2
pm2 start ecosystem.config.cjs
pm2 save
```

To start Resonant again after a restart:

- **macOS and Linux:** run `pm2 startup` and then the command it prints.
- **Windows:** run `powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1` once. It adds a task named "Resonant" that starts it when you log in, with normal rights. To remove it: `Unregister-ScheduledTask -TaskName Resonant -Confirm:$false`.

For your phone, set up Tailscale as described in [Use Resonant on your phone](phone.md).

## What the installer did

So you know what changed on your computer, the Windows and Linux installers:

1. installed Node.js if it was missing or too old (winget on Windows, NodeSource on Ubuntu),
2. installed Resonant's packages and built it,
3. made a `.env` file with a new random password, listening only on this computer (`HOST=127.0.0.1`),
4. installed PM2 and started Resonant under it, as an app called `resonant`,
5. made it start again on its own: a logon task named "Resonant" on Windows, a systemd service for PM2 on Linux,
6. if Tailscale was running, gave Resonant an `https://` address on your tailnet with `tailscale serve` (and one for the Preview tab),
7. checked Resonant answers, and printed a pairing link.

Nothing is opened to the public internet. Only you, on this computer or on your own tailnet, can reach it.

## Open Resonant and sign in

On the computer itself, open **http://127.0.0.1:3199** in your browser. From your phone or another device on your tailnet, open the `https://….ts.net` address the installer printed.

Type your password and sign in. You stay signed in on that device for 7 days. Then go on to [Getting started](getting-started.md).

If the page doesn't open, see [Troubleshooting](troubleshooting.md).

## Where things live

- **Resonant's folder** (`C:\resonant` or `~/resonant`): the code. Updating replaces this.
- **`.env`** in that folder: your password and settings. Never shared, never committed.
- **`data/`** in that folder: everything Resonant keeps (settings, pins, routines, Home, Keep, files Claude sent, notification keys, paired machines). Updates keep it. Back this folder up if you care about what's in it.
- **`~/.claude/`** (in your user folder): Claude Code's own folder, with your sign-in and every session's transcript. Resonant reads it but leaves it to Claude Code.

Useful commands, run in Resonant's folder:

| Command | What it does |
| --- | --- |
| `pm2 logs resonant` | Shows what Resonant is printing (Ctrl C to stop watching) |
| `pm2 restart resonant` | Restarts it |
| `pm2 stop resonant` | Stops it until you start it again (`pm2 start resonant`) |
| `npm run pair` | Prints a new link to pair another Resonant with this one |
| `npm run try-speech -- <file>` | Finds the speech model that understands your voice best ([how](hearing.md#tuning-it-to-your-voice)) |

Next: [Getting started](getting-started.md) · [Use Resonant on your phone](phone.md) · [Updating](updating.md)
