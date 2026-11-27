# Hearing audio

Claude can't hear audio, so Clod listens for it. Every audio file that reaches Claude is listened to on that machine first:

- **Voice notes and audio files on Home.** What was heard shows under the note (an ear icon). Claude reads it with the home tool's `look`, which also gives the audio file's path on the machine (and the picture's, for music), so Claude can work with the file itself.
- **Audio sent in chat.** The paperclip takes audio files (up to 15 MB). Clod saves the file in `data/chat-audio/` and sends Claude what it heard, plus where the file is. The audio itself never goes to Claude. Under the file in the conversation, you see the same words Claude got.

Clod names the sounds in the file and when they happen (a dog barking at 0:06, rain, a door), how much is speech, singing, music or quiet, the instruments playing, the kind of music, and tempo and key for music. It doesn't turn speech into words. Voice notes recorded in the browser still carry the browser's transcript for that.

**Music gets a picture.** When a file is mostly music or singing, Clod also draws it: the waveform on top, a spectrogram (0 to 8 kHz, low at the bottom) in the middle, and a chromagram (the 12 notes C to B) below, with time running left to right. In chat, Claude gets the picture as an image it can look at, and you see it in your message. On Home, it's saved next to the note's audio and `look` says where.

## How it works

The listening is built into Clod (`server/listen/`), with nothing extra to install. It runs Google's [YAMNet](https://github.com/tensorflow/models/tree/master/research/audioset/yamnet) sound model (AudioSet, 521 kinds of sound) in plain TypeScript, in a background thread so Clod keeps answering while it listens. It matches the TensorFlow model's scores, and says the same things as [hear-music](https://github.com/nekyialabs/hear-music)'s `listen`, which it was ported from. No keys, and nothing leaves the machine.

- **The model.** The first time Clod starts, it downloads YAMNet's weights (`yamnet.h5`, about 15 MB) from Google's AudioSet bucket, checks them against their SHA-256, and keeps them in `data/hearing/`. Updates keep them. On a machine that can't reach Google, download `https://storage.googleapis.com/audioset/yamnet.h5` yourself and save it there, or point `CLOD_SOUND_MODEL` at it.
- **ffmpeg** opens the audio files (any format a browser records, plus mp3, m4a, wav, ogg, flac, and the sound of videos). Clod uses ffmpeg on PATH if there is one, else the copy `npm install` brings along (the `ffmpeg-static` package; its ffmpeg is GPL). `FFMPEG` in `.env` points at another one.
- **Speed.** About a fifth of the audio's length on a typical machine: a minute of audio takes about 12 seconds. Files are listened to one at a time, at most the first 15 minutes of each. The thread lets go of its memory after a few minutes with nothing to hear.

Command shows "Hears audio" on the Claude Code tile once hearing works, or "Can't hear audio yet" with the reason on hover. Without it, audio still works: notes and chat say why Clod couldn't listen, and notes that couldn't be heard are listened to again the next time Clod starts with hearing working.

## Using hear-music instead

Set `HEAR_MUSIC` in `.env` to a hear-music command (0.3 or later, with `listen`), and Clod uses it in place of its own ears: for example a newer hear-music with more in it. Give the launcher's full path, or a command line such as `python -m hear_music`. Pictures then come from hear-music's `visualize`, or its `spectrogram` without librosa.

## Credits

YAMNet: Google, Apache 2.0. AudioSet ontology (the sound names and how they nest): Google, CC BY 4.0. HDF5 reading: [jsfive](https://github.com/usnistgov/jsfive), public domain.
