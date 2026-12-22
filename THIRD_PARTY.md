# Third-party software and models

Resonant's own code is under the [Apache License 2.0](LICENSE). It uses the software and models below, each under its own licence. Apart from the iPhone app's font, none of them is copied into this repository: npm installs the packages, and the models download on first use.

## Installed by npm

| What | Licence | How Resonant uses it |
| --- | --- | --- |
| [Claude Agent SDK](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk) (`@anthropic-ai/claude-agent-sdk`) | Anthropic's own terms (see the package's README and LICENSE.md) | Runs Claude Code. Installed from npm, never bundled or changed. |
| [ffmpeg-static](https://github.com/eugeneware/ffmpeg-static) (optional) | GPL-3.0-or-later (ffmpeg itself: GPL or LGPL, depending on the build) | Downloads an ffmpeg program at install time. Resonant runs it as a separate program to open audio files and never links it. A machine with ffmpeg on its PATH doesn't need it. Anyone who ships Resonant with ffmpeg bundled must also ship ffmpeg's licence and a way to get its source, or use an LGPL build. |
| [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (`sherpa-onnx-node`, optional) | Apache-2.0 | Runs the sound and speech models on the machine. |
| [node-pty](https://github.com/microsoft/node-pty) (optional) | MIT | The Workbench terminal. |
| [web-push](https://github.com/web-push-libs/web-push) | MPL-2.0 | Sends notifications. Used as published, unchanged. |
| [jsfive](https://github.com/usnistgov/jsfive) | NIST (public domain in the US, with a notice) | Reads YAMNet's weights file. |
| Fonts: Inter, JetBrains Mono, Lora (`@fontsource`) | SIL Open Font License 1.1 | Bundled into the built page. The iPhone app carries its own copy of Lora (`ios/Resonant/Fonts`, with its licence). |
| Everything else | MIT, ISC, BSD, Apache-2.0 or similar | See each package in `node_modules`, or `npx license-checker`. |

Development only: `axe-core` and `lightningcss` (MPL-2.0), `caniuse-lite` (CC-BY-4.0).

## Models, downloaded on first use

| Model | Licence | Where from |
| --- | --- | --- |
| [CED small](https://github.com/RicherMans/CED) (sound) | Apache-2.0 | sherpa-onnx's GitHub releases |
| [YAMNet](https://github.com/tensorflow/models/tree/master/research/audioset/yamnet) (sound, fallback) | Apache-2.0 | Google's AudioSet bucket |
| [Silero VAD](https://github.com/snakers4/silero-vad) (finds speech) | MIT | sherpa-onnx's GitHub releases |
| [Parakeet TDT 0.6B v2](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v2) (speech) | CC-BY-4.0 | sherpa-onnx's GitHub releases |
| [Whisper](https://github.com/openai/whisper) (speech) | MIT | sherpa-onnx's GitHub releases |

The models are kept in `data/hearing/` on each machine.
