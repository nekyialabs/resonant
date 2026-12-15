"""Putting the parts together, and running both servers in one program."""

from __future__ import annotations

import asyncio
import logging
import os
import time
from pathlib import Path

import uvicorn

from .api import CardCache, create_api
from .config import Config
from .jobs import JobQueue
from .keeper import Keeper
from .keys import KeyStore
from .models import VoiceModel, stand_ins
from .speech import Voices
from .watch import Activity, CardWatch, LogRing, attach_log

log = logging.getLogger("resonant_voice")


def choose_models(config: Config) -> list[VoiceModel]:
    """The models this machine serves, from its settings:

    RESONANT_VOICE_WORDS   cohere (Cohere Transcribe 2, the default), cohere-nano, or off
    RESONANT_VOICE_SOUNDS  ced-base (the default), ced-small, or off
    RESONANT_VOICE_TONE    moss (the default, when RESONANT_VOICE_TONE_PYTHON is set), moss-16 (full size), or off
    RESONANT_VOICE_TONE_PYTHON  the Python of MOSS-Audio's own environment (install.ps1 makes it)
    RESONANT_VOICE_MOSS_CODE    a clone of github.com/OpenMOSS/MOSS-Audio
    RESONANT_VOICE_SPEECH  qwen (the default, when RESONANT_VOICE_SPEECH_PYTHON is set) or off
    RESONANT_VOICE_SPEECH_PYTHON  the Python of Qwen3-TTS's own environment (install.ps1 makes it)
    RESONANT_VOICE_SPEECH_WEIGHTS a Qwen3-TTS-12Hz-1.7B-Base folder already on this machine (optional)
    RESONANT_VOICE_DEVICE  cuda (the default) or cpu
    RESONANT_VOICE_STANDIN=1    stand-ins instead, to try the server out without models
    """
    e = config.env
    if e.get("RESONANT_VOICE_STANDIN") == "1":
        return stand_ins()
    models_dir = config.data_dir / "models"
    device = e.get("RESONANT_VOICE_DEVICE", "cuda")
    chosen: list[VoiceModel] = []
    words = e.get("RESONANT_VOICE_WORDS", "cohere").lower()
    if words != "off":
        from .hearing import COHERE, CohereWords

        if words not in COHERE:
            raise ValueError(f"RESONANT_VOICE_WORDS is one of {', '.join(COHERE)} or off")
        chosen.append(CohereWords(models_dir, words, device))
    sounds = e.get("RESONANT_VOICE_SOUNDS", "ced-base").lower()
    if sounds != "off":
        from .hearing import CED, CedSounds

        size = sounds.removeprefix("ced-")
        if size not in CED:
            raise ValueError("RESONANT_VOICE_SOUNDS is ced-base, ced-small or off")
        chosen.append(CedSounds(models_dir, size, "cuda" if device == "cuda" else "cpu"))
    tone_python = e.get("RESONANT_VOICE_TONE_PYTHON")
    tone = e.get("RESONANT_VOICE_TONE", "moss" if tone_python else "off").lower()
    if tone != "off":
        from .tone import MossTone

        if tone not in ("moss", "moss-16"):
            raise ValueError("RESONANT_VOICE_TONE is moss, moss-16 or off")
        if not tone_python or not e.get("RESONANT_VOICE_MOSS_CODE"):
            raise ValueError("voice tone needs RESONANT_VOICE_TONE_PYTHON and RESONANT_VOICE_MOSS_CODE (install.ps1 sets both)")
        weights = e.get("RESONANT_VOICE_MOSS_WEIGHTS")
        chosen.append(MossTone(tone_python, Path(e["RESONANT_VOICE_MOSS_CODE"]), Path(weights) if weights else None, models_dir, 16 if tone == "moss-16" else 4))
    speech_python = e.get("RESONANT_VOICE_SPEECH_PYTHON")
    speech = e.get("RESONANT_VOICE_SPEECH", "qwen" if speech_python else "off").lower()
    if speech != "off":
        from .speech import QwenVoice

        if speech != "qwen":
            raise ValueError("RESONANT_VOICE_SPEECH is qwen or off")
        if not speech_python:
            raise ValueError("speech needs RESONANT_VOICE_SPEECH_PYTHON (install.ps1 sets it)")
        weights = e.get("RESONANT_VOICE_SPEECH_WEIGHTS")
        chosen.append(QwenVoice(speech_python, Path(weights) if weights else None, models_dir, device=device))
    return chosen


class Parts:
    def __init__(self, config: Config, models: list[VoiceModel] | None = None):
        self.config = config
        self.keys = KeyStore(config.data_dir / "keys.json")
        self.keeper = Keeper(choose_models(config) if models is None else models, config.memory_mb)
        self.queue = JobQueue()
        self.voices = Voices(config.data_dir / "voices", config.env.get("RESONANT_VOICE_DEFAULT_VOICE"))
        self.started = time.time()
        self.activity = Activity(config.data_dir / "activity.jsonl")
        self.logs = LogRing()
        self.card = CardCache()
        self.watch = CardWatch(self.card.get)

        def rotated(key):
            log.info("%s now uses its new key", key.name)
            self.activity.event("key rotated", key.name, key.id)

        self.keys.on_rotated = rotated


async def serve(config: Config) -> None:
    from .page import create_page

    # Windows without developer mode can't make links in the download cache; copies are fine.
    os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
    parts = Parts(config)
    attach_log(parts.logs, "", "uvicorn")
    problems = await asyncio.to_thread(parts.keeper.warm)
    for p in problems:
        log.warning("couldn't load %s", p)
    if not parts.keeper.models:
        log.warning("no models installed yet: every request will say so")
    api = create_api(config, parts.keys, parts.keeper, parts.queue, parts.voices, activity=parts.activity, card=parts.card)
    page = create_page(config, parts.keys, parts.keeper, queue=parts.queue, voices=parts.voices, activity=parts.activity,
                       logs=parts.logs, card=parts.card, watch=parts.watch, started=parts.started)
    servers = [
        uvicorn.Server(uvicorn.Config(api, host=config.host, port=config.port, log_level="info", access_log=False)),
        uvicorn.Server(uvicorn.Config(page, host="127.0.0.1", port=config.page_port, log_level="warning", access_log=False)),
    ]
    # uvicorn sets up its own loggers when its config is made: hear them from here on.
    attach_log(parts.logs, "uvicorn")
    watching = asyncio.ensure_future(parts.watch.run(parts.keeper.used_mb))
    log.info("API on http://%s:%d (other machines: %s); page on http://localhost:%d",
             config.host, config.port, config.address(), config.page_port)
    try:
        await asyncio.gather(*(s.serve() for s in servers))
    finally:
        watching.cancel()
