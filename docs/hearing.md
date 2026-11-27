# Hearing audio

Claude can't hear audio, so Clod listens for it. Every audio file that reaches Claude goes through [hear-music](https://github.com/nekyialabs/hear-music)'s `listen` on that machine first:

- **Voice notes and audio files on Home.** What was heard shows under the note (an ear icon), and Claude reads it with the home tool's `look`.
- **Audio sent in chat.** The paperclip takes audio files now (up to 15 MB). Clod saves the file in `data/chat-audio/` and sends Claude what it heard, plus where the file is. The audio itself never goes to Claude. Under the file in the conversation, you see the same words Claude got.

`listen` names the sounds in the file and when they happen (a dog barking at 0:06, rain, a door), how much is speech, singing, music or quiet, the instruments playing, and tempo and key for music. It runs Google's YAMNet sound model locally: no keys, and nothing leaves the machine. It doesn't turn speech into words. Voice notes recorded in the browser still carry the browser's transcript for that.

## Setting it up on a machine

Each machine listens for itself, so install hear-music 0.3 or later on each one (Python 3.11+ and ffmpeg):

```
pipx install "git+https://github.com/nekyialabs/hear-music.git"
hear-music fetch-model
```

Then restart Clod. Command shows "Hears audio" on the Claude Code tile once Clod finds it, or "Can't hear audio yet" with the reason on hover.

Clod looks for `hear-music` on PATH, then `python -m hear_music`. If Clod runs under PM2 or a service with a different PATH, set `HEAR_MUSIC` in Clod's `.env` to the launcher's full path (for example `C:\Users\you\.local\bin\hear-music.exe`).

Without hear-music, audio still works: notes and chat say Clod couldn't listen and why. Notes that couldn't be heard are listened to again the next time Clod starts with hear-music available.

Files are listened to one at a time, at most the first 15 minutes of each.
