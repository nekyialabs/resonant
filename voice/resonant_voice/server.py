"""Putting the parts together, and running both servers in one program."""

from __future__ import annotations

import asyncio
import logging
import os

import uvicorn

from .api import create_api
from .config import Config
from .jobs import JobQueue
from .keeper import Keeper
from .keys import KeyStore
from .models import VoiceModel, stand_ins

log = logging.getLogger("resonant_voice")


def choose_models(config: Config, env: dict[str, str] | None = None) -> list[VoiceModel]:
    """The models this machine serves. RESONANT_VOICE_STANDIN=1 serves stand-ins, to try it out."""
    e = os.environ if env is None else env
    if e.get("RESONANT_VOICE_STANDIN") == "1":
        return stand_ins()
    # The real models (words, sounds, tone) come with steps 2 and 3 of the build.
    return []


class Parts:
    def __init__(self, config: Config, models: list[VoiceModel] | None = None):
        self.config = config
        self.keys = KeyStore(config.data_dir / "keys.json")
        self.keeper = Keeper(choose_models(config) if models is None else models, config.memory_mb)
        self.queue = JobQueue()


async def serve(config: Config) -> None:
    from .page import create_page

    parts = Parts(config)
    problems = await asyncio.to_thread(parts.keeper.warm)
    for p in problems:
        log.warning("couldn't load %s", p)
    if not parts.keeper.models:
        log.warning("no models installed yet: every request will say so")
    api = create_api(config, parts.keys, parts.keeper, parts.queue)
    page = create_page(config, parts.keys, parts.keeper)
    servers = [
        uvicorn.Server(uvicorn.Config(api, host=config.host, port=config.port, log_level="info", access_log=False)),
        uvicorn.Server(uvicorn.Config(page, host="127.0.0.1", port=config.page_port, log_level="warning", access_log=False)),
    ]
    log.info("API on http://%s:%d (other machines: %s); page on http://localhost:%d",
             config.host, config.port, config.address(), config.page_port)
    await asyncio.gather(*(s.serve() for s in servers))
