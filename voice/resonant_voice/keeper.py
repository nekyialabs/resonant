"""Keeps the models within the card's memory budget.

Speech and sounds are pinned: loaded once, kept ready. Anything else is loaded when a job
needs it. When there isn't room, the least recently used unpinned model is parked in
ordinary memory (quick to bring back), never thrown away. Pause lets every model go, so
the whole card is free; clients then hear on their own until Resume.
"""

from __future__ import annotations

import logging
import threading
import time

from .models import Job, VoiceModel

log = logging.getLogger("resonant_voice")


class Paused(RuntimeError):
    pass


class NoModel(LookupError):
    pass


class NoRoom(MemoryError):
    pass


class Keeper:
    def __init__(self, models: list[VoiceModel], memory_mb: int, clock=time.monotonic):
        self.models = models
        self.memory_mb = memory_mb
        self.clock = clock
        self.paused = False
        self._lock = threading.RLock()

    def for_job(self, job: Job) -> VoiceModel:
        m = next((m for m in self.models if m.job == job), None)
        if not m:
            raise NoModel(f"this voice server has no {job} model")
        return m

    def has(self, job: Job) -> bool:
        return any(m.job == job for m in self.models)

    def used_mb(self) -> int:
        return sum(m.size_mb for m in self.models if m.where == "card")

    def ready(self, model: VoiceModel) -> VoiceModel:
        """The model loaded and ready to run, making room for it if it must."""
        with self._lock:
            if self.paused:
                raise Paused("the voice server is paused")
            model.last_used = self.clock()
            if model.where in ("card", "processor"):
                return model
            if not model.on_processor:
                self._make_room(model.size_mb, keep=model)
            model.load()
            return model

    def _make_room(self, need: int, keep: VoiceModel) -> None:
        if need > self.memory_mb:
            raise NoRoom(f"{keep.label} needs {need} MB, more than the {self.memory_mb} MB this server may use")
        while self.used_mb() + need > self.memory_mb:
            movable = [m for m in self.models if m.where == "card" and not m.pinned and m is not keep]
            if not movable:
                raise NoRoom(f"no room on the card for {keep.label}")
            min(movable, key=lambda m: m.last_used).park()

    def warm(self) -> list[str]:
        """Load the pinned models at start, then any other that fits without moving one.
        Gives back what couldn't load, and why."""
        problems = []
        pinned = [m for m in self.models if m.pinned]
        others = [m for m in self.models if not m.pinned]
        for m in pinned + others:
            if not m.pinned and not m.on_processor and self.used_mb() + m.size_mb > self.memory_mb:
                continue
            try:
                started = time.monotonic()
                self.ready(m)
                log.info("%s: %s on %s (%.0f s)", m.job, m.label, m.where, time.monotonic() - started)
            except Exception as e:  # a missing model mustn't stop the rest
                problems.append(f"{m.label}: {e}")
        return problems

    def pause(self) -> None:
        with self._lock:
            self.paused = True
            for m in self.models:
                m.unload()

    def resume(self) -> list[str]:
        with self._lock:
            self.paused = False
        return self.warm()
