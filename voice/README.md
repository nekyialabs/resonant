# Resonant Voice

Voice models on your own graphics card, served to your own machines with keys. Resonant uses it to hear voice notes: when the PC with the card is on, a Resonant elsewhere (a VPS, say) sends each note to it and gets back the words, the sounds around them and how the voice sounded. When the PC is off, paused or slow, Resonant hears the note itself, as it always has. It can also speak: text in, audio back, in a voice you set up from one short recording.

## The models

No model ships with Resonant or with this server. Each is downloaded once, from its makers' own release, onto the machine that runs the server, and each keeps its own licence (about 18 GB in all).

| Job                  | Model                                                                                                                                                                                                                            | Made by                | Licence    |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | ---------- |
| Words                | [Cohere Transcribe 2](https://huggingface.co/CohereLabs/cohere-transcribe-2.0) (2B; or [Nano](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano) for a smaller card): 14 languages, keeps the "um"s                   | Cohere                 | Apache 2.0 |
| Where the talking is | [Silero VAD](https://github.com/snakers4/silero-vad)                                                                                                                                                                             | Silero                 | MIT        |
| Sounds and ambience  | [CED](https://github.com/RicherMans/CED) base (or small), trained on AudioSet, from [sherpa-onnx's releases](https://github.com/k2-fsa/sherpa-onnx/releases/tag/audio-tagging-models)                                            | Dinkel et al. (Xiaomi) | Apache 2.0 |
| Speaking             | [Qwen3-TTS 12Hz 1.7B Base](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-Base) ([code](https://github.com/QwenLM/Qwen3-TTS), [qwen-tts](https://pypi.org/project/qwen-tts/)): speaks in a voice cloned from one reference clip | Qwen (Alibaba)         | Apache 2.0 |
| Voice tone           | [MOSS-Audio 4B Instruct](https://huggingface.co/OpenMOSS-Team/MOSS-Audio-4B-Instruct) ([code](https://github.com/OpenMOSS/MOSS-Audio)), at 4 bits: says how a voice sounds, in words                                             | OpenMOSS               | Apache 2.0 |

Silero and CED run with [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (Apache 2.0), as in Resonant; Cohere and MOSS-Audio with [PyTorch](https://pytorch.org) (BSD) and [Transformers](https://github.com/huggingface/transformers) (Apache 2.0). It hears the way Resonant does on its own: talk cut into pieces of at most 20 seconds by Silero, sounds in 2-second windows a second apart, a quiet recording turned up before the sound model hears it.

Voice tone is kept to plain observations: at most three sentences about energy, mood, pace and tone, with sentences that guess at age, accent, personality or health left out. It listens to at most half a minute, from where the talking starts, so a long note stays quick, and a silent recording isn't sent to it at all. The agent knows the person, and reads the rest itself.

On an RTX 5060 Ti (16 GB), the three hearing models together hold about 11 GB of graphics memory once loaded. A 30-second voice note comes back with words, sounds and tone in about 5 seconds.

Speaking takes about 6.4 GB more while it works, so the tone model is moved off the card while it speaks, and put back in the background a few seconds after (bringing it back takes about half a minute; speech comes back from ordinary memory in a few seconds). It is slower than real time on that card (about 0.6x): a reply of a few sentences takes about half a minute. Long text is cut at sentence ends and spoken a piece at a time, so a voice note sent meanwhile is heard in between.

## What it serves

| Endpoint                        | What it does                                                                                                                                                                    |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/health`                | Up or paused, what's loaded, graphics memory in use.                                                                                                                            |
| `GET /v1/models`                | The models it offers, by job.                                                                                                                                                   |
| `POST /v1/audio/transcriptions` | Words with times, in OpenAI's shape (`json`, `text`, `verbose_json`). Any tool that speaks OpenAI's API works with the address and key changed.                                 |
| `POST /v1/audio/sounds`         | Sound names with scores, in 2-second windows a second apart.                                                                                                                    |
| `POST /v1/audio/tone`           | How the voice sounds, in a few plain sentences.                                                                                                                                 |
| `POST /v1/audio/listen`         | One upload, any of the three (`parts=words,sounds,tone`). One part failing doesn't lose the others.                                                                             |
| `POST /v1/audio/speech`         | Text to speech, in OpenAI's shape: JSON `{"input": "...", "voice": "default", "response_format": "mp3"}` (or `wav`), up to 4000 characters. Gives back the audio (24 kHz mono). |
| `GET /v1/voices`                | The voices set up on this machine, and which is the default.                                                                                                                    |
| `POST /v1/rotate`               | A new key for the calling machine (when its health check says `"rotate": true`). The old key works until the new one is first used.                                             |
| `POST /v1/connect`              | Trade a connect link's code for a key (the only call without a key).                                                                                                            |
| `POST /v1/disconnect`           | A machine gives its own key back.                                                                                                                                               |

Every other call needs `Authorization: Bearer rvk_...`. Audio can be WAV, FLAC, OGG or MP3 (more with ffmpeg on the machine), up to 15 minutes and 100 MB. Recordings are heard in memory; nothing is written to disk, and the log holds no words.

Errors come in OpenAI's shape, `{"error": {"message", "type", "code"}}`. For speaking: `no_text` (400), `bad_format` (400), `unknown_voice` (404), `too_long` (413, over 4000 characters), and 503 with `no_model` (speaking isn't installed), `paused`, `no_voice` (no voice set up yet) or `no_room`.

## Voices

The server speaks in voices made from a recording, never in a voice of its own, and keeps them in its data folder only (`data/voices/<id>/`), never in this repository. A voice is one clip of 10 to 30 seconds of one person talking clearly, with nothing else in it, and the exact words said in it:

```
.venv\Scripts\resonant-voice add-voice calm clip.wav --text "Exactly what is said in the clip." --label "Calm" --default
.venv\Scripts\resonant-voice voices
```

Only make a voice from someone's recording with their consent. The first voice added is the default until another is made the default (`--default`); a voice added while the server runs can be used straight away. Calm, even clips make the steadiest voice: the model copies the clip's delivery as well as the voice.

## Connecting a machine

1. On the PC, open the page at <http://localhost:7871>, go to **Machines** and press **Make a connect link** (or run `resonant-voice connect "VPS"`). You get a link that works once, for 10 minutes.
2. Paste it into Resonant on the other machine: Settings > Hearing > Keys > Voice server.
3. That machine now has its own key. The page lists it, with when it was last used and what it asked for, and **Revoke** takes the key away at once.

The PC keeps only a fingerprint (SHA-256) of each key.

**Keys rotate by themselves.** Each machine gets a new key every 90 days (or 30, 180, 365, or never: a setting on the Machines tab), and **Rotate key** does it now for one machine. Nothing is pasted: the machine's next health check says `"rotate": true`, it asks for a new key (`POST /v1/rotate`) and keeps it. Its old key keeps working until the new one is first used, so a new key lost on the way locks nobody out. A Resonant from before this change never takes a new key; the page says it's waiting, and the old key goes on working.

## The page

<http://localhost:7871> opens only on the PC itself, and every change on it needs the page's own header, so another website can't press its buttons.

- **Overview**: running or paused (and for how long), the graphics card's memory now and over the last hour, which models are loaded and where, the last day's voice notes and spoken replies with their usual times and any problems, the voices, and the address other machines use.
- **Machines**: each connected machine, when it connected, its key's age, when it was last used and what it asked for in the last day, with **Rotate key**, **Revoke** and **Rename**; **Make a connect link**; how often keys rotate.
- **Activity**: each request (who, what, how long the audio or text was, how long it took, how it went) and each change (connected, key rotated, revoked, paused, a refused key), newest first, by machine, or problems or changes only. It's kept in `data/activity.jsonl` (the newest 5,000), so it outlives a restart. It holds what was asked and how long it took, never the audio, the words heard or the text spoken.
- **Log**: the server's last 1,000 log lines, all or warnings and errors only. The full log is PM2's (`pm2 logs resonant-voice`).

**Pause** (top right) lets every model go so the whole card is free (for a game, or another model); connected machines hear on their own until **Resume**.

## Sharing the card

- One program and one queue: the card does one job at a time, quick ones (words, sounds) before slow ones (tone, and each piece of speech).
- A memory budget (`RESONANT_VOICE_MEMORY_MB`, 13000 by default). Speech and sounds stay loaded; when another model needs room, the least recently used one is parked in ordinary memory, not thrown away.
- After speaking, voice tone is put back on the card in the background (5 seconds after the last speech), so the next voice note's tone doesn't wait for it. Words and sounds go on being heard while it loads.
- Pause frees everything.

## Installing it (Windows, NVIDIA card)

```
cd voice
powershell -ExecutionPolicy Bypass -File install.ps1
pm2 start ecosystem.config.cjs
pm2 save
tailscale serve --bg --https=8443 http://127.0.0.1:7870
```

`install.ps1` makes three private Pythons (3.12, with [uv](https://github.com/astral-sh/uv); your own Python is left alone): `.venv` for the server, words and sounds, `.venv-tone` for voice tone and `.venv-speech` for speaking, which each need an older Transformers. It installs PyTorch for CUDA 13 (RTX 50 cards need it) and sherpa-onnx's CUDA build, and writes `.env`. The models download the first time they're needed. `-NoTone` leaves voice tone out, `-NoSpeech` leaves speaking out; `-HfCache <folder>` reuses Hugging Face downloads already on the machine.

Elsewhere (or without a card), `pip install -e "./voice[models]"` and `RESONANT_VOICE_DEVICE=cpu` work, slowly.

| Setting (environment or `voice/.env`) | Default                                  |                                                                                                                           |
| ------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `RESONANT_VOICE_PORT`                 | 7870                                     | The API, on this machine only. Publish it to your tailnet with `tailscale serve --bg --https=8443 http://127.0.0.1:7870`. |
| `RESONANT_VOICE_PAGE_PORT`            | 7871                                     | The page. Never publish it.                                                                                               |
| `RESONANT_VOICE_URL`                  | this machine's Tailscale name, port 8443 | The address put in connect links.                                                                                         |
| `RESONANT_VOICE_MEMORY_MB`            | 13000                                    | The most graphics memory the models may use together.                                                                     |
| `RESONANT_VOICE_DATA`                 | `data`                                   | Where keys, voices and models are kept.                                                                                   |
| `RESONANT_VOICE_NAME`                 | the host name                            | How it names itself to clients.                                                                                           |
| `RESONANT_VOICE_WORDS`                | `cohere`                                 | `cohere`, `cohere-nano` or `off`.                                                                                         |
| `RESONANT_VOICE_SOUNDS`               | `ced-base`                               | `ced-base`, `ced-small` or `off`.                                                                                         |
| `RESONANT_VOICE_TONE`                 | `moss` once installed                    | `moss` (4-bit), `moss-16` (full size, about 13 GB) or `off`.                                                              |
| `RESONANT_VOICE_SPEECH`               | `qwen` once installed                    | `qwen` or `off`.                                                                                                          |
| `RESONANT_VOICE_SPEECH_WEIGHTS`       | downloaded                               | A Qwen3-TTS-12Hz-1.7B-Base folder already on the machine.                                                                 |
| `RESONANT_VOICE_DEFAULT_VOICE`        | the first voice                          | The voice used when none is named (`add-voice --default` sets it in the data folder instead).                             |
| `RESONANT_VOICE_DEVICE`               | `cuda`                                   | `cpu` to run without a card.                                                                                              |
| `RESONANT_VOICE_HF_CACHE`             | `data/models/hf`                         | Where Hugging Face models are kept.                                                                                       |
| `RESONANT_VOICE_STANDIN`              | off                                      | `1` serves stand-in models, to try it out without a card.                                                                 |

Command line: `resonant-voice serve`, `connect NAME`, `machines`, `disconnect NAME`, `add-voice ID CLIP --text "..."`, `voices`.

## Tests

```
pip install -e "./voice[test]"
cd voice && python -m pytest
```

They use stand-in models, so they need no graphics card.

## Licence

Apache 2.0, like Resonant.
