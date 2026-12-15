# Resonant Voice

Voice models on your own graphics card, served to your own machines with keys. Resonant uses it to hear voice notes: when the PC with the card is on, a Resonant elsewhere (a VPS, say) sends each note to it and gets back the words, the sounds around them and how the voice sounded. When the PC is off, paused or slow, Resonant hears the note itself, as it always has.

> Work in progress. This first part is the server itself: keys, connect links, the page, the queue and the memory keeper. The real models (words, sounds, voice tone) come next; until then `RESONANT_VOICE_STANDIN=1` serves stand-ins, to try it out.

## The models

No model ships with Resonant or with this server. Each is downloaded once, from its makers' own release, onto the machine that runs the server, and each keeps its own licence. The plan for the first version:

| Job | Model | Made by | Licence |
| --- | --- | --- | --- |
| Words | [Parakeet TDT 0.6B v2](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v2), the model Resonant already uses on the processor | NVIDIA | CC BY 4.0 |
| Words (alternative) | [Cohere Transcribe 2](https://docs.cohere.com/docs/transcribe): fewer mistakes, 14 languages | Cohere | Apache 2.0 |
| Where the talking is | [Silero VAD](https://github.com/snakers4/silero-vad) | Silero | MIT |
| Sounds and ambience | [CED](https://github.com/RicherMans/CED), trained on AudioSet | Dinkel et al. (Xiaomi) | Apache 2.0 |
| Voice tone | [MOSS-Audio 4B Instruct](https://github.com/OpenMOSS/MOSS-Audio): says how a voice sounds, in words | OpenMOSS | Apache 2.0 |

Parakeet, Silero and CED run with [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (Apache 2.0), as in Resonant; the others with [PyTorch](https://pytorch.org) (BSD). Voice tone is worded as plain observations, not verdicts: the agent knows the person, and reads it itself. Which words model is the default is decided once both have been tried on real voice notes.

## What it serves

| Endpoint | What it does |
| --- | --- |
| `GET /v1/health` | Up or paused, what's loaded, graphics memory in use. |
| `GET /v1/models` | The models it offers, by job. |
| `POST /v1/audio/transcriptions` | Words with times, in OpenAI's shape (`json`, `text`, `verbose_json`). Any tool that speaks OpenAI's API works with the address and key changed. |
| `POST /v1/audio/sounds` | Sound names with scores, in 2-second windows a second apart. |
| `POST /v1/audio/tone` | How the voice sounds, in a few plain sentences. |
| `POST /v1/audio/listen` | One upload, any of the three (`parts=words,sounds,tone`). One part failing doesn't lose the others. |
| `POST /v1/connect` | Trade a connect link's code for a key (the only call without a key). |
| `POST /v1/disconnect` | A machine gives its own key back. |

Every other call needs `Authorization: Bearer rvk_...`. Audio can be WAV, FLAC, OGG or MP3 (more with ffmpeg on the machine), up to 15 minutes and 100 MB. Recordings are heard in memory; nothing is written to disk, and the log holds no words.

## Connecting a machine

1. On the PC, open the page at <http://localhost:7871> and press **Connect a machine** (or run `resonant-voice connect "VPS"`). You get a link that works once, for 10 minutes.
2. Paste it into Resonant on the other machine: Settings > Hearing > Voice server.
3. That machine now has its own key. The page lists it, with when it was last used, and **Disconnect** takes the key away at once.

The PC keeps only a fingerprint (SHA-256) of each key.

## The page

<http://localhost:7871> opens only on the PC itself. It shows the card, which models are loaded and where, and the connected machines, with **Connect a machine**, **Disconnect**, and **Pause**. Pause lets every model go so the whole card is free (for a game, or another model); connected machines hear on their own until **Resume**.

## Sharing the card

- One program and one queue: the card does one job at a time, quick ones (words, sounds) before slow ones (tone).
- A memory budget (`RESONANT_VOICE_MEMORY_MB`, 13000 by default). Speech and sounds stay loaded; when another model needs room, the least recently used one is parked in ordinary memory, not thrown away.
- Pause frees everything.

## Running it

Python 3.11 to 3.13 (3.12 recommended).

```
pip install -e ./voice
resonant-voice serve
```

| Setting (environment or `voice/.env`) | Default | |
| --- | --- | --- |
| `RESONANT_VOICE_PORT` | 7870 | The API, on this machine only. Publish it to your tailnet with `tailscale serve --bg --https=8443 http://127.0.0.1:7870`. |
| `RESONANT_VOICE_PAGE_PORT` | 7871 | The page. Never publish it. |
| `RESONANT_VOICE_URL` | this machine's Tailscale name, port 8443 | The address put in connect links. |
| `RESONANT_VOICE_MEMORY_MB` | 13000 | The most graphics memory the models may use together. |
| `RESONANT_VOICE_DATA` | `data` | Where keys (and later models) are kept. |
| `RESONANT_VOICE_NAME` | the host name | How it names itself to clients. |
| `RESONANT_VOICE_STANDIN` | off | `1` serves stand-in models, to try it out without a card. |

Command line: `resonant-voice serve`, `connect NAME`, `machines`, `disconnect NAME`.

## Tests

```
pip install -e "./voice[test]"
cd voice && python -m pytest
```

They use stand-in models, so they need no graphics card.

## Licence

Apache 2.0, like Resonant.
