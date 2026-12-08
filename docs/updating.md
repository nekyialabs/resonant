# Updating

[Resonant docs](README.md) › Updating

- [Update Resonant](#update-resonant)
- [Update Claude Code](#update-claude-code)
- [Coming from Clod](#coming-from-clod)
- [Coming from Resonant 3](#coming-from-resonant-3)

## Update Resonant

Updates keep your `.env`, your `data/` folder and your sessions. In Resonant's folder:

**Windows (PowerShell):**

```powershell
cd C:\resonant
git pull
npm ci
npm run build
pm2 restart resonant
```

**Linux and macOS:**

```bash
cd ~/resonant
git pull && npm ci && npm run build && pm2 restart resonant
```

Open sessions close when Resonant restarts and pick up again with your next message. Reload the page if it doesn't reconnect by itself within a few seconds.

To see what changed, read the [releases](https://github.com/nekyialabs/resonant/releases).

**More than one machine?** Update each one, and keep them on the same version where you can. When paired machines run different versions, the Settings button gets a dot and Settings › Machines says which, with the update command to copy. See [More than one machine](machines.md#update-a-machine).

**Asking your agent to update it?** That works, with two things to know. The restart ends the agent's own turn, since its session runs inside Resonant: that's expected, and Resonant comes back by itself. And the agent should never start PM2 itself (`pm2 start`, `pm2 resurrect`) when PM2 isn't running: PM2 would then live inside the agent's app and stop when that app closes, taking Resonant with it. If PM2 is down on Windows, start it with the logon task (`Start-ScheduledTask -TaskName Resonant`); on Linux, with `sudo systemctl start pm2-$USER`. More in [For your agent](for-your-agent.md).

## Update Claude Code

Resonant carries its own copy of Claude Code, which comes with the Agent SDK. **Settings › Claude Code › Update** installs a newer one beside Resonant, checks it works, and switches to it. It's kept through Resonant's own updates. See [Keeping Claude Code up to date](using-resonant.md#keeping-claude-code-up-to-date).

The `claude` command in your terminal is a separate install. Its Update button in the same place runs `claude update`.

## Coming from Clod

Clod was Resonant 4's name before release. Settings named `CLOD_…` in `.env` keep working, and so do old conversations.

Once, switch PM2 to the new name:

```bash
pm2 delete clod
pm2 start ecosystem.config.cjs
pm2 save
```

A Clod install that pulls from the old private repository moves to this one once, too. Its history was cleaned, so a plain `git pull` can't follow it:

```bash
git remote set-url origin https://github.com/nekyialabs/resonant.git
git fetch origin
git checkout -B main origin/main
git branch -u origin/main
```

Then update as above.

## Coming from Resonant 3

Resonant 4 is a new app, not an upgrade in place. Resonant 3 was its own companion app on the Claude Agent SDK; Resonant 4 is built around Claude Code itself. Settings, data and features are different.

These parts of Resonant 3 are **gone** in 4:

- Memory in a SQLite database, with its search and embeddings
- The identity file (`resonant.yaml` and the companion's written identity)
- Threads and the daily thread
- Discord and Telegram
- The Google integrations
- House Outlook
- The runtime theme editor
- The `res` CLI

**The easy way: install 4 in a new folder.** Leave your Resonant 3 folder as it is, and follow [Install](install.md) into a new one. The two can run side by side (Resonant 3 uses port 3099, Resonant 4 uses 3199), so you can try 4 without losing anything.

**Your companion's identity.** Resonant 4 doesn't keep an identity of its own: Claude Code reads it from CLAUDE.md files, the same as in a terminal. Your `~/.claude/CLAUDE.md` is read in every session, and a CLAUDE.md in a folder is read by sessions in that folder. If your Resonant 3 identity was a CLAUDE.md file, you can copy it into one of those places. Resonant 3's memory database doesn't carry over.

**Staying on Resonant 3.** It stays available on the [`v3` branch](https://github.com/nekyialabs/resonant/tree/v3) and in its releases (v3.0.0 and earlier). In a Resonant 3 folder that pulled 4 by mistake, run `git checkout v3`, then `npm install` and `npm run build`.

**If Resonant 4 says "This folder holds a Resonant 3 install".** Resonant 4 was started in a folder that still has Resonant 3's settings or database (`resonant.yaml`, `config/resonant.yaml` or `data/resonant.db`). It stops rather than look like your companion lost everything. Either install 4 in a new folder (above), or move those files somewhere safe (they're your Resonant 3 data: keep a copy) and start it again.
