# Hearing audio

[Resonant docs](README.md) › Hearing audio

Claude can't hear audio, so Resonant listens for it. Every audio file that reaches Claude is listened to on that machine first:

- **Voice notes and audio files on Home.** What was heard shows under the note (an ear icon). Claude reads it with the home tool's `look`, which also gives the audio file's path on the machine (and the picture's, for music), so Claude can work with the file itself.
- **Audio sent in chat.** The paperclip takes audio files (up to 15 MB). Resonant saves the file in `data/chat-audio/` and sends Claude what it heard, plus where the file is. The audio itself never goes to Claude. Under the file in the conversation, you see the same words Claude got.

Resonant names the sounds in the file and when they happen (a dog barking at 0:06, rain, a door), how much is speech, singing, music or quiet, the instruments playing, the kind of music, and tempo and key for music.

**Sounds come with how sure Resonant is.** Each sound is named once, with its likeliest one or two names, the model's score (0 to 1), and "sure", "likely" or "unsure". A sound the model can't tell apart (a yawn scored as a wail, a moan and a gasp all at once) comes out as one moment, "wail, moan or gasp (unsure)", not five sounds.

**The voice, and the room, apart.** Sounds from the person's own voice and body (a laugh, a sigh, a cough) are listed apart from the room around them (music, a kettle, rain, a cat, hammering, a car), each with when it happens. The room is the "where are they" part.

**The voice as plain measurements.** When someone talks, Claude also gets how they talk, measured and not interpreted: words a minute, how loud (in dBFS, the middle and the range, and whether it rises or falls), the pauses (how many, how long, the longest and when), the pitch (in Hz), and whether they laughed. No emotion is named: the agent knows the person, and reads it.

**Your usual, if you want it.** 128 words a minute means little until you know someone's normal pace. Switch on **Your usual** in Settings › Hearing, and once Resonant has measured five of your voice messages, Claude also reads how a new one compares:

> Against their usual (their last 23 voice messages; measured, not interpreted): pace 128, usually 150 to 170 words a minute; pauses 14, usually 5 to 9 a minute; as usual: pitch (188 to 201 Hz), talking for (0:12 to 1:05).

It's off until you switch it on, and it says what is different, never what that means: it won't call you tired or sad. Only numbers are kept (pace, pauses, pitch and how long you talked, for your latest 60 voice messages, and which model wrote each down), in `data/usual.json` on that machine. No sound, words or times are kept there, and **Forget** clears it. Messages with less than 8 seconds of talk aren't counted, and loudness is left out, since how far you hold the phone changes it more than your voice does. After a change of speech model it learns again, because models find the edges of talk differently. Each machine learns by itself, and anyone else who sends voice messages to it is counted too (with **Tell voices apart** on, a message with more than one voice in it isn't).

**More than one voice, if you want it.** Switch on **Tell voices apart** in Settings › Hearing, and when more than one person talks in a recording, Claude reads whose words are whose:

> More than one person seems to be talking (2 voices, told apart by how they sound; it can be wrong, and it doesn't know who anyone is): voice 1 for 0:34; voice 2 for 0:12, first at 0:09. The voice measures are of all of them together.
> 0:02 [voice 1] Are you coming with us or not?
> 0:09 [voice 2] Give me five minutes.

It never says who someone is, and keeps nothing about a voice: each recording is told apart by itself. Two small models do it on the processor of the machine that has the recording, also when the words are written down by a voice server or OpenRouter, so it works without a graphics card and sends nothing anywhere. They're about 36 MB, fetched when you switch it on, and add about 8 seconds for each minute of recording on 4 cores. Only the first five minutes are told apart, and a voice needs a second and a half of talk to count.

How good is it? On 46 test recordings, 26 of one person and 20 of two or more, it never took one person for two, and it noticed the second person in 16 of the 20, among them all four recordings of real conversations (in one of those it counted three voices where there were two). The four it missed were computer-made voices. So "one voice" is a good guess and not a promise, and it hasn't been tried on many real voice notes yet: children, whispering, or people talking over each other in a noisy room may well come out wrong.

**Speech becomes words.** When someone talks (or sings) in the file, Resonant writes down what they say, with when each part starts, and Claude reads it after the sounds. You can see the words too, under the file in chat and under the note on Home: they start hidden, and the underlined "Expand text" shows them ("Hide text" folds them away again). Sung words are marked as less sure. On Home, Resonant's words replace the browser's own transcript of a voice note once they're ready.

**Music gets a picture.** When a file is mostly music or singing, Resonant also draws it: the waveform on top, a spectrogram (0 to 8 kHz, low at the bottom) in the middle, and a chromagram (the 12 notes C to B) below, with time running left to right. In chat, Claude gets the picture as an image it can look at, and you see it in your message. On Home, it's saved next to the note's audio and `look` says where.

**A song gets its shape.** For music of half a minute or longer, Claude also reads where the song changes, builds, drops, dies away and fades out, and which part comes back, with times:

```
0:00–0:17 part A, starts quiet
0:17–0:50 part B, comes in louder (+7 dB)
0:50–0:58 part C, builds from 0:52
0:58–1:35 part D, comes in louder (+6 dB)
1:35–2:09 part B again, drops down (-8 dB)
2:09–2:43 part D again, comes in louder (+9 dB)
```

The same letter is the same music coming back, also when it comes back up to four semitones higher or lower ("part D again, two semitones higher"). It's measured, not named: Resonant says "part D", and whoever reads it can say "the chorus". Sung words are listed under the part they're sung in. Songs with clear sections come out best; music that flows without them gives fewer, looser parts.

## How it works

The listening is built into Resonant (`server/listen/`), with nothing extra to install. No keys, and nothing leaves the machine (unless you connect a [voice server](#a-voice-server-on-a-graphics-card) or switch on [the cloud](#in-the-cloud-with-your-own-key)).

- **The sound model.** [CED](https://github.com/RicherMans/CED) small (Dinkel et al., 2024, Apache 2.0), a small transformer trained on AudioSet, run with sherpa-onnx. It knows the same 521 kinds of sound as YAMNet and names them far more reliably (AudioSet mAP about 0.50, against YAMNet's 0.31). It hears two seconds at a time, a second apart. A quiet recording (a phone without automatic volume can come in around -42 dBFS) is turned up to the loudness the model learnt from before it listens; the voice measures still use the real level. A short laugh the model spreads across giggle, laughter and snicker, none loud enough alone, counts as one laugh. AudioSet has no name for a yawn: one comes out as a sigh, a gasp or a moan, and Claude is told so. The first time Resonant starts, it downloads it from sherpa-onnx's GitHub releases (about 100 MB, packed), checks its SHA-256 and keeps the 22 MB it needs in `data/hearing/ced-small/`.
- **YAMNet, as the fallback.** Google's [YAMNet](https://github.com/tensorflow/models/tree/master/research/audioset/yamnet), in plain TypeScript in a background thread, listens where CED can't be had (no sherpa-onnx, or the download failed), and while CED downloads on a machine that already has YAMNet. It matches the TensorFlow model's scores, and says the same things as [hear-music](https://github.com/nekyialabs/hear-music)'s `listen`, which it was ported from. Its weights (`yamnet.h5`, about 15 MB) come from Google's AudioSet bucket and are kept in `data/hearing/`. `RESONANT_SOUND_MODEL=yamnet` (or the path of a `yamnet.h5`) makes a machine use YAMNet; a folder holding a sherpa-onnx CED export uses that.
- **ffmpeg** opens the audio files (any format a browser records, plus mp3, m4a, wav, ogg, flac, and the sound of videos). Resonant uses ffmpeg on PATH if there is one, else the copy `npm install` brings along (the `ffmpeg-static` package; its ffmpeg is GPL). `FFMPEG` in `.env` points at another one.
- **Speech to text.** Run with [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (Apache 2.0), which `npm install` brings ready-built for Windows, macOS and Linux. A voice-activity model ([Silero VAD](https://github.com/snakers4/silero-vad), MIT) finds where someone talks, and the speech model writes each stretch down. Only files the sound model heard a voice in are written down, so music without singing and plain noise never get made-up words. The same stretches give the voice's measurements.
- **The speech model, per machine.** Settings › Hearing › Speech to text picks it, on each machine. "Best available" (the default) uses NVIDIA's [Parakeet TDT 0.6B](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v2) (CC BY 4.0), the most accurate open English model and about as quick as Whisper base; with `RESONANT_SPEECH_LANGUAGE` set to another language, it uses Whisper turbo. The others are [Whisper](https://github.com/openai/whisper) (OpenAI, MIT) in tiny, base, small, small.en and turbo. A model not on the machine yet downloads once from sherpa-onnx's GitHub releases (Parakeet about 480 MB), is checked against its SHA-256 and unpacked into `data/hearing/`; until it's ready, the best model already there keeps writing words down, so nothing stops. `RESONANT_SPEECH_MODEL` in `.env` wins over Settings: a model's name, a folder holding a sherpa-onnx export, or `off`.
- **The shape of a song** (`server/listen/song.ts`) is plain maths, with no model: every half second is compared with the ones around it by its notes and by how loud six bands are, and a new part starts where what comes before and after are each alike but unlike each other (Foote's method, 2000). Parts are then compared whole to find the ones that come back. A five-minute song takes about a second on one processor core, and nothing leaves the machine.
- **Speed.** Listening takes about a tenth of the audio's length with CED (a fifth with YAMNet). Parakeet writes down a minute of talk in about 5 seconds on 4 cores. Files are listened to one at a time, at most the first 15 minutes of each.
- **Memory.** The speech and sound models run in a process of their own, apart from the server. It starts with the first voice note (a second or two to load), and exits after 3 minutes with nothing to hear, so all the memory the models held goes back to the system; the server itself stays at a few hundred MB. While loaded, roughly (measured on Linux with a 70-second note; longer notes take a little more): Parakeet TDT 0.6B 1.3 GB, Whisper tiny 0.5 GB, base 0.75 GB, small 1.3 GB, turbo 2.4 GB, and CED 70 MB on top. On a machine with little memory to spare, pick Whisper tiny or base in Settings › Hearing › Speech to text, or set `RESONANT_SPEECH_MODEL=off` for sounds only.

## A voice server on a graphics card

**This is optional.** Resonant's built-in hearing, described above, is the default: it runs on any machine Resonant runs on and needs nothing extra. Most setups never need a voice server. If you can't run one, or don't want to, leave the voice server under Settings › Hearing › Keys empty and nothing changes.

A machine can hand its listening to a voice server: [Resonant Voice](../voice/README.md), running on a computer with a graphics card (a home PC, say) and reached over your tailnet with a key. It hears each recording quicker, with the same kinds of models, and adds **how the voice sounded** (its tone model's observations, a few plain sentences). Resonant on a VPS is the usual case: its own processor still works, the PC just does it better.

**The models it uses.** None of them come with Resonant: the voice server downloads its own onto the computer it runs on, and Resonant only sends it recordings and reads back what it heard. They do the same jobs as Resonant's own models, larger, so a note reads the same way, plus one Resonant can't run without a graphics card:

| Job                   | Model                                                                                                                                                                                                                         | Licence    |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| Words                 | Cohere's [Transcribe 2](https://huggingface.co/CohereLabs/cohere-transcribe-2.0) (2B; or [Nano](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano) for a smaller card): fewer mistakes than Parakeet, 14 languages | Apache 2.0 |
| Where the talking is  | [Silero VAD](https://github.com/snakers4/silero-vad)                                                                                                                                                                          | MIT        |
| Sounds and the room   | [CED](https://github.com/RicherMans/CED) base (AudioSet's 521 sounds, two seconds at a time, like Resonant's own CED small)                                                                                                   | Apache 2.0 |
| How the voice sounded | [MOSS-Audio 4B Instruct](https://huggingface.co/OpenMOSS-Team/MOSS-Audio-4B-Instruct) at 4 bits, described as observations, not verdicts                                                                                      | Apache 2.0 |

Which model wrote the words, and which described the voice, is named in what the agent reads. The one-time download on the voice server's computer is about 14 GB, and all three big models fit on a 16 GB card together. The [voice server's own README](../voice/README.md) has the sizes, the graphics memory each takes and how it shares the card.

**Connecting.** On the voice server's page, press **Connect a machine** (or run `resonant-voice connect "VPS"` there). It gives a link that works once, for 10 minutes. On the machine that should use it, open Settings › Hearing, and paste the link under Keys › Voice server. Resonant trades it for a key of its own and keeps it in `data/voice-server.json` on that machine; the page never sees the key. The voice server lists the machine, and **Disconnect** on either side stops the key working.

**What you see.** Under Keys › Voice server, Settings › Hearing says how it's doing ("Connected to studio-pc: words, sounds and tone. Last used 2 min ago", or that it's paused or not answering), with **Test** (a check and a short test sound, timed) and **Disconnect**. **Heard by** at the top picks whether it hears your voice notes or this machine does; the connection stays either way.

**When it's off, nothing breaks.** Before each recording, Resonant asks the voice server whether it's there (it has a second and a half to answer, and the answer is believed for 30 seconds, so a sleeping PC costs nothing per note). The recording goes to it once, as a 16 kHz WAV, for the words, the sounds and the tone together; it gets 10 seconds plus half the recording's length. If it's off, paused, slow, refuses the key, or can't do one part, this machine hears that part itself, exactly as it would without a voice server. The moments, the room apart from the voice, the voice measures and the music pictures are always worked out by Resonant itself, from whatever named the sounds.

**What the agent reads.** One more line says where it was heard ("Heard on studio-pc's graphics card." or "Heard here; the voice server didn't answer."), the words name the model and where it ran, and next to the voice measures comes "How it sounded (…; observations, not verdicts): …", or "Tone not heard: the voice server is off." Without a voice server connected, the agent reads exactly what it did before.

## In the cloud, with your own key

**This is optional, and off until you switch it on.** Instead of this machine (or a voice server) doing the work, Resonant can send it to [OpenRouter](https://openrouter.ai) with your own API key. It suits a small VPS that shouldn't download or run speech models, or a day when the PC with the voice server is off. Each job has its own switch, so you can send all of it or only part:

| Job | What does it (by default) | Roughly |
| --- | --- | --- |
| Writing down your voice notes | Cohere Transcribe 2, a speech-to-text model, with times for each word | $0.09 an hour of audio |
| Listening: how the voice sounded, what was around it, the sounds | Gemini 3.5 Flash-Lite, which listens to the recording and answers as observations, not verdicts | about $0.04 an hour |
| Songs: heard a second time, whole, saying what each part sounds like | Gemini 3.5 Flash-Lite, given the tempo, key and shape measured here | about half a cent for a four-minute song |
| Speaking: Play and the agent's voice notes | Voxtral TTS 3, with a voice of its own (Speaking set to **OpenRouter**) | $13 per million characters |

Any other OpenRouter model id works in place of these. Prices are OpenRouter's and change; what each job cost is kept for the month.

**API only** sends all of them through APIs at once (speaking stays with ElevenLabs if that is the voice): nothing is downloaded or run on the machine but ffmpeg (to open the file) and what is plain maths, always worked out here: the voice measures (pace, loudness, pauses and pitch), and a song's tempo, key, shape and picture, for the whole song. Switching it off puts Speaking back to what it was.

**Your voice leaves the machine.** Recordings (and, for speaking, the agent's words) go to OpenRouter and the company that runs the model. Every request asks OpenRouter for [zero data retention](https://openrouter.ai/docs/features/zdr.md): only providers that keep nothing once they've answered. A model no such provider runs fails instead, and the recording is heard here.

**Google's models are the exception.** Gemini, which listens by default, runs on Google's servers, and since 18 October 2026 Google may keep a request its safety checks flag, for up to 90 days (it says it doesn't train on them). OpenRouter allows this on ordinary accounts, also for requests that ask for zero retention. To rule it out, choose "ZDR only" in [OpenRouter's privacy settings](https://openrouter.ai/settings/privacy): most Google models then stop working there, and unless you pick another listening model, recordings are listened to on this machine. OpenRouter also checks every request for child abuse material, and may keep what that finds.

**Songs are heard twice.** Audio models describe music well and are poor at tempo and timing. So when listening finds music of half a minute or longer, this machine measures its tempo, key and shape, and then a second request sends the whole song (up to 15 minutes) with that timeline, asking only what it sounds like. The agent reads the song as a whole, and next to each part what is heard in it:

```
0:17–0:50 part B, comes in louder (+7 dB): drums and a second guitar join, and the voice moves up and opens out
```

Which model does this is its own choice, **Songs** in Settings › Hearing, since a better ear for music costs more: about half a cent for a four-minute song with Gemini 3.5 Flash-Lite, 2 cents with Gemini 4 Hydrogen and 5 with Gemini 4 Argon. "Don't hear songs twice" leaves it at the first listen; the shape is measured either way. If the second request fails, only its description is missing, and the agent reads why.

Listening sends at most the first 5 minutes of each recording (you can change it); the words are written down in full, in pieces of up to four minutes.

**A voice of your own.** Speech models that can copy a voice (Voxtral can) take a short sample, 10 to 30 seconds of one calm voice, with what it says if you have it. It's kept in `data/cloud-voice/` on that machine and sent along with each line spoken, never stored at OpenRouter. Only use a voice you have the right to use. Without a sample, the model's own voice speaks.

**When the cloud fails, nothing breaks.** A note the cloud can't write down or listen to is heard on this machine instead (or on its voice server), and the agent reads why ("Heard here; the cloud couldn't write it down (…)"). **Hear here too** can be switched off for a machine that should never run the models itself; a miss then says the cloud couldn't. A **monthly cap** in dollars stops cloud jobs once reached, until the next month.

**Setting it up.** Settings › Hearing, for each machine, is laid out by job. Paste the key under **Keys** (from openrouter.ai: Settings, then API Keys) and press Enter; to replace it, for example after making a new one on OpenRouter, paste the new key over the old, and **Forget** removes it and switches the cloud off. The monthly cap, this month's spend and **Check the key** are there too, with the ElevenLabs key and the voice server. Then switch on **API only** at the top, or pick **OpenRouter** under **Your voice notes › Heard by** and under **Speaking** separately, with their models. **API only** keeps ElevenLabs as the voice when it's set up (a key and a voice id): it's an API too.

**Where it's kept.** The key, the choices and the month's use are in `data/cloud-voice.json` (only Resonant can read it); the page is only told a key is saved. A voice sample is set through `/api/cloud-voice/sample` for now; the rest is also at `/api/cloud-voice` (GET, PATCH, `/test`).

**What the agent reads.** The same lines as for a voice server: "Heard on OpenRouter, in the cloud.", the words name the model, and "How it sounded (Gemini 3.5 Flash-Lite on OpenRouter, in the cloud; observations, not verdicts): …", with what was around the voice.

## Your agent's voice: Play and voice notes

Resonant can also speak. Under each of the agent's replies, **Play** (the first button) reads it aloud in the agent's voice, with a bar and the time left; press it again to pause. The agent can send you a **voice note** too, with its `voice_note` tool: a short recording that shows in the conversation as a "Voice note" card, plays in place (on a phone too) and downloads.

Who speaks is one choice, in Settings › Hearing › Speaking, and both Play and voice notes use it:

- **Voice server** (the default): the voice set up on your [voice server](#a-voice-server-on-a-graphics-card). It's free and stays on your own computers. The voice server's README says how to give it a voice, cloned from a short clip of a voice you have the right to use.
- **ElevenLabs**: your own ElevenLabs account. Paste an API key under Keys (from elevenlabs.io: Developers, then API keys), then the voice's ID (open the voice under Voices and copy it) and pick a model. The key stays in `data/speaking.json` on that machine; the page is only told one is saved. Speech uses your ElevenLabs credits.
- **OpenRouter**: a speech model on OpenRouter, with your own key ([In the cloud](#in-the-cloud-with-your-own-key)). Pick the model and the voice (by its name on OpenRouter, such as `en_paul_neutral`) right under the choice.
- **Off**: no Play button, and the agent's voice notes say speaking is off.

**Try the voice** plays a short line, so you can hear it before a reply. Each reply is made once and kept in `data/speech/` (the newest 400), so a second Play, or Play on your phone later, starts at once. The Play button only shows when the choice can work: a voice server that's answering and has a voice, or ElevenLabs with a key and a voice ID. Replies longer than about 4,000 characters are read up to the last sentence that fits.

## Tuning it to your voice

Speech models differ most on accents, and on how fast and how casually someone talks. To find the one that understands you, record a voice message in Resonant (or take any recording of you talking), and in Resonant's folder on that machine run:

```
npm run try-speech -- data/chat-audio/<your voice message>
```

It writes the recording down with every speech model already on the machine plus the recommended one, side by side, with how long each took. Name models to try others (`npm run try-speech -- <file> small.en turbo`, which downloads them first), or `--all` for every one. Then pick the one that got your words right in Settings › Hearing › Speech to text. Resonant keeps your voice messages in `data/chat-audio/`, so the agent can run this for you too.

**Recording.** Voice messages are recorded with the browser's noise suppression, echo cancelling and automatic volume off, at 64 kbps, so Resonant hears the room and how loud the voice really is. While it records, the page also keeps its own plain copy of the sound (16 kHz). Some iPhones cut the browser's recording short (Safari on iOS 26 wrote MP4 files that held only the first part), so when the recording plays well short of what was said, Resonant sends its copy instead, as a WAV. If the microphone stops by itself (a call, the screen locking), the recording is kept up to there and you're told. The agent is told too whenever a voice message is shorter than what was recorded, and the server log says so (`[hearing] voice message: …`).

Command shows "Hears audio" on the Claude Code tile once hearing works, and "Hears audio and words" once speech to text is ready too (hover for which model, or why not), or "Can't hear audio yet" with the reason on hover. Without it, audio still works: notes and chat say why Resonant couldn't listen, and notes that couldn't be heard are listened to again the next time Resonant starts with hearing working.

## Using hear-music instead

Set `HEAR_MUSIC` in `.env` to a hear-music command (0.3 or later, with `listen`), and Resonant uses it in place of its own ears: for example a newer hear-music with more in it. Give the launcher's full path, or a command line such as `python -m hear_music`. Pictures then come from hear-music's `visualize`, or its `spectrogram` without librosa. If its `listen` writes down the speech itself (a `speech` part with faster-whisper's segments), Resonant keeps those words; otherwise Resonant writes them down with its own Whisper.

## Credits

The idea of telling an agent a song as a timeline, with what builds, drops and comes back, comes from [Digital Ears](https://github.com/Mardachus/Digital-Ears-) by Mardachus and Aurelian. Resonant's version is its own, written from scratch.

CED: Heinrich Dinkel et al., Apache 2.0. Telling voices apart: [pyannote segmentation 3.0](https://github.com/pyannote/pyannote-audio), MIT, and [WeSpeaker](https://github.com/wenet-e2e/wespeaker)'s CAM++ trained on VoxCeleb, CC BY 4.0. Parakeet TDT 0.6B v2: NVIDIA, CC BY 4.0. YAMNet: Google, Apache 2.0. AudioSet ontology (the sound names and how they nest): Google, CC BY 4.0. HDF5 reading: [jsfive](https://github.com/usnistgov/jsfive), public domain. Whisper: OpenAI, MIT. sherpa-onnx (and the ONNX Runtime inside it): k2-fsa, Apache 2.0 (ONNX Runtime: Microsoft, MIT). Silero VAD: Silero, MIT. bzip2 unpacking: [unbzip2-stream](https://github.com/regular/unbzip2-stream), MIT.
