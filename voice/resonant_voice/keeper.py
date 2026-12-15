"""Keeps the models within the card's memory budget.

Speech and sounds are pinned: loaded once, kept ready. Anything else is loaded when a job
needs it. When there isn't room, the least recently used unpinned model is parked in
ordinary memory (quick to bring back), never thrown away. Pause lets every model go, so
the whole card is free; clients then hear on their own until Resume.

A model that start-up put on the card and another job moved off (voice tone, after
speaking) can be put back in the background (restore): it loads beside the queue, so
words and sounds go on being heard meanwhile, and a job that needs it waits for it.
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
        self._changed = threading.Condition(self._lock)
        #: Models start-up put on the card (beside the pinned ones): what restore puts back.
        self.wanted: list[VoiceModel] = []
        self.loading: set[VoiceModel] = set()

    def for_job(self, job: Job) -> VoiceModel:
        m = next((m for m in self.models if m.job == job), None)
        if not m:
            raise NoModel(f"this voice server has no {job} model")
        return m

    def has(self, job: Job) -> bool:
        return any(m.job == job for m in self.models)

    def used_mb(self) -> int:
        return sum(m.size_mb for m in self.models if m.where == "card" or m in self.loading)

    def ready(self, model: VoiceModel) -> VoiceModel:
        """The model loaded and ready to run, making room for it if it must."""
        with self._changed:
            while True:
                if self.paused:
                    raise Paused("the voice server is paused")
                model.last_used = self.clock()
                if model.where in ("card", "processor"):
                    return model
                # Wait for a model loading in the background: it may be this one, or the room.
                busy = model in self.loading or (
                    self.loading and not model.on_processor and self.used_mb() + model.size_mb > self.memory_mb
                )
                if not busy:
                    break
                self._changed.wait(5)
            if not model.on_processor:
                self._make_room(model.size_mb, keep=model)
            model.load()
            return model

    def restore_start(self) -> list[VoiceModel]:
        """Make room for the wanted models that were moved off the card, and mark them loading.
        Quick (it may park a model): run it on the card's turn. Then restore_finish(m) for each,
        away from the queue."""
        out = []
        with self._lock:
            if self.paused:
                return out
            for m in self.wanted:
                if m.where in ("card", "processor") or m in self.loading:
                    continue
                try:
                    self._make_room(m.size_mb, keep=m)
                except NoRoom as e:
                    log.info("left %s off the card: %s", m.label, e)
                    continue
                m.last_used = self.clock()
                self.loading.add(m)
                out.append(m)
        return out

    def restore_finish(self, model: VoiceModel) -> None:
        """Load a model restore_start marked. Doesn't hold the keeper, so other jobs go on."""
        started = time.monotonic()
        try:
            model.load()
            log.info("%s: %s back on %s (%.0f s)", model.job, model.label, model.where, time.monotonic() - started)
        except Exception as e:
            log.warning("couldn't put %s back: %s", model.label, e)
            try:
                model.unload()
            except Exception:
                pass
        finally:
            with self._changed:
                self.loading.discard(model)
                if self.paused:
                    model.unload()
                self._changed.notify_all()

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
                if not m.pinned and m not in self.wanted:
                    self.wanted.append(m)
                log.info("%s: %s on %s (%.0f s)", m.job, m.label, m.where, time.monotonic() - started)
            except Exception as e:  # a missing model mustn't stop the rest
                problems.append(f"{m.label}: {e}")
        return problems

    def pause(self) -> None:
        with self._changed:
            self.paused = True
            for m in self.models:
                if m not in self.loading:  # a loading model is let go when it's done
                    m.unload()
            self._changed.notify_all()

    def resume(self) -> list[str]:
        with self._lock:
            self.paused = False
        return self.warm()
