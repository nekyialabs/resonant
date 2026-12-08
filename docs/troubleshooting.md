# Troubleshooting

[Resonant docs](README.md) › Troubleshooting

Start with what Resonant itself says. In a terminal, in Resonant's folder, `pm2 logs resonant` shows what it's printing. If the page opens, **Settings › Diagnostics** shows how Resonant last stopped, what's running, errors the page saw, and the server's log.

- [The page won't open](#the-page-wont-open)
- [I forgot my password](#i-forgot-my-password)
- [My phone can't reach Resonant](#my-phone-cant-reach-resonant)
- [Sessions fail to start or answer](#sessions-fail-to-start-or-answer)
- [Notifications don't arrive](#notifications-dont-arrive)
- [Voice messages come out wrong](#voice-messages-come-out-wrong)
- [Resonant stopped when I closed an app](#resonant-stopped-when-i-closed-an-app)
- [An update fails on Windows with EPERM or EBUSY](#an-update-fails-on-windows-with-eperm-or-ebusy)
- [It says the folder holds a Resonant 3 install](#it-says-the-folder-holds-a-resonant-3-install)
- [Reporting a problem](#reporting-a-problem)

## The page won't open

1. **Is Resonant running?** Run `pm2 status`. `resonant` should say `online`. If it's missing, run `pm2 start ecosystem.config.cjs` in Resonant's folder (on Windows, `Start-ScheduledTask -TaskName Resonant` is better: see [below](#resonant-stopped-when-i-closed-an-app)). If it keeps restarting, `pm2 logs resonant` says why.
2. **Right address?** On the computer itself: `http://127.0.0.1:3199` (or the `PORT` in `.env`). From another device: the `https://….ts.net` address, not the computer's home network address. Resonant only listens on the computer itself.
3. **Is a password set?** Resonant won't serve anything until `APP_PASSWORD` in `.env` has a value. After changing `.env`, run `pm2 restart resonant --update-env`.
4. **Is the port taken?** If the log says the address is in use, another program has port 3199. Set another `PORT` in `.env` and restart.

## I forgot my password

It's in the `.env` file in Resonant's folder, on the `APP_PASSWORD=` line. To change it, edit that line and run `pm2 restart resonant --update-env`, or change it in Settings › General while signed in (that signs every other device out). A passkey (Settings › General › Add a passkey) saves typing it.

## My phone can't reach Resonant

- Is the Tailscale app connected on the phone, signed in to the same account as the computer?
- Is the computer on and awake?
- Does `tailscale serve status` on the computer show your Resonant address pointing at `http://127.0.0.1:3199`? If not, run the installer again, or see [Use Resonant on your phone](phone.md#set-up-tailscale).
- If `tailscale serve` says HTTPS isn't enabled, turn on HTTPS Certificates in the [Tailscale admin console](https://login.tailscale.com/admin/dns) and try again.

## Sessions fail to start or answer

Resonant uses Claude Code's sign-in. Open a terminal as the same user that runs Resonant and run `claude`. If it asks you to sign in, do, then try again in Resonant. If you use an API key, put `ANTHROPIC_API_KEY` in `.env` and run `pm2 restart resonant --update-env`.

If one session misbehaves, its details (ⓘ in the session header) have **Restart Claude Code**. Settings › Diagnostics lists every Claude Code session running, with Stop.

## Notifications don't arrive

- On iPhone, notifications only work when Resonant is opened from the home screen icon. Add it to the home screen first ([how](phone.md#add-it-to-your-home-screen)), open it from there, then turn notifications on.
- Check the phone allows notifications for Resonant (or for the browser) in its own settings, and that Focus or Do Not Disturb isn't hiding them.
- In Settings › Notifications and app, check this device is listed under **Devices that get notifications**, and use **Send a test**.
- A device that has the session on screen stays quiet on purpose.

## Voice messages come out wrong

If the words Resonant writes down don't match what you said, a different speech model may suit your voice better. Record a voice message in Resonant, then in Resonant's folder run:

```
npm run try-speech -- data/chat-audio/<your voice message>
```

and pick the model that got it right in Settings › General › Speech to text. See [Tuning it to your voice](hearing.md#tuning-it-to-your-voice). If Resonant can't hear audio at all, Command shows why when you hover "Can't hear audio yet" on the Claude Code tile; the first start downloads the models, so give it a few minutes.

## Resonant stopped when I closed an app

PM2 keeps Resonant running, but PM2 itself belongs to whatever started it. If PM2 was started from inside a Claude Code session (by asking your agent to start it), closing that app stops PM2 and Resonant with it.

Start PM2 the way your system does at log-in instead:

- **Windows:** `Start-ScheduledTask -TaskName Resonant` (the task the installer added). To restart PM2 in a clean state, run `scripts\clod-autostart.cmd pm2 --fresh` from a normal PowerShell window.
- **Linux:** `sudo systemctl start pm2-$USER`.

## An update fails on Windows with EPERM or EBUSY

Windows won't let `npm ci` replace files that a running program has open. Stop Resonant first, then update and start it again:

```powershell
pm2 stop resonant
npm ci
npm run build
pm2 start resonant
```

## It says the folder holds a Resonant 3 install

Resonant 4 found Resonant 3's settings or database in its folder and stopped, to keep them safe. See [Coming from Resonant 3](updating.md#coming-from-resonant-3).

## Reporting a problem

[Open an issue](https://github.com/nekyialabs/resonant/issues/new/choose) with the bug template. Settings › Diagnostics › **Copy report** gathers what helps: versions, how Resonant last stopped, and recent errors. Say what system you're on and how Resonant runs (the installer, PM2 by hand, `npm start`). For a security problem, please don't open a public issue; contact the maintainers privately instead.
