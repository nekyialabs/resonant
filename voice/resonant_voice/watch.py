"""What the page shows about the server at work: what each machine asked for and how it went
(activity), the server's recent log lines, and the graphics card's memory over the last hour.

Activity is kept in data/activity.jsonl (one line a request or change, the newest few
thousand), so it outlives a restart. It holds what was asked and how long it took: never the
audio, the words heard, or the text spoken. The log and the card's history are kept in memory
only.
"""

from __future__ import annotations

import asyncio
import json
import logging
import threading
import time
from collections import deque
from pathlib import Path
from typing import Any, Callable

KEEP = 5000
DAY = 24 * 60 * 60


class Activity:
    """Requests (what a machine asked for) and changes (connected, key rotated, revoked, paused)."""

    def __init__(self, file: Path | None, now: Callable[[], float] = time.time, keep: int = KEEP):
        self.file = file
        self.now = now
        self.keep = keep
        self._lock = threading.Lock()
        self._items: deque[dict[str, Any]] = deque(maxlen=keep)
        self._next = 1
        self._written = 0
        self._load()

    def _load(self) -> None:
        if not self.file or not self.file.is_file():
            return
        try:
            lines = self.file.read_text(encoding="utf-8").splitlines()
        except OSError:
            return
        for line in lines[-self.keep:]:
            try:
                item = json.loads(line)
            except ValueError:
                continue
            item["id"] = self._next
            self._next += 1
            self._items.append(item)
        self._written = len(lines)
        if self._written > 2 * self.keep:
            self._rewrite()

    def _rewrite(self) -> None:
        assert self.file
        tmp = self.file.with_suffix(".tmp")
        tmp.write_text("".join(json.dumps(_stored(i)) + "\n" for i in self._items), encoding="utf-8")
        tmp.replace(self.file)
        self._written = len(self._items)

    def add(self, kind: str, **fields: Any) -> dict[str, Any]:
        item = {"t": round(self.now(), 3), "kind": kind, **{k: v for k, v in fields.items() if v is not None}}
        with self._lock:
            item["id"] = self._next
            self._next += 1
            self._items.append(item)
            if self.file:
                try:
                    self.file.parent.mkdir(parents=True, exist_ok=True)
                    with self.file.open("a", encoding="utf-8") as f:
                        f.write(json.dumps(_stored(item)) + "\n")
                    self._written += 1
                    if self._written > 2 * self.keep:
                        self._rewrite()
                except OSError:
                    pass  # the page's history mustn't stop the server
        return item

    def request(self, machine: str, key_id: str, what: str, ms: float, status: int, code: str | None = None,
                **extra: Any) -> dict[str, Any]:
        return self.add("request", machine=machine, key=key_id, what=what, ms=round(ms), status=status, code=code, **extra)

    def event(self, what: str, machine: str | None = None, key_id: str | None = None, **extra: Any) -> dict[str, Any]:
        return self.add("event", what=what, machine=machine, key=key_id, **extra)

    def items(self, after: int = 0, limit: int = 200) -> list[dict[str, Any]]:
        """Newest first."""
        with self._lock:
            out = [i for i in reversed(self._items) if i["id"] > after]
        return out[:limit]

    def summary(self, since: float | None = None) -> dict[str, Any]:
        """The last day's requests, all together and per machine (by key id), with counts and
        average times for each kind of request (a voice note and a spoken reply take very
        different times, so they're never averaged together)."""
        since = self.now() - DAY if since is None else since
        total: dict[str, Any] = _empty()
        machines: dict[str, dict[str, Any]] = {}
        with self._lock:
            items = [i for i in self._items if i["kind"] == "request" and i["t"] >= since]
        for i in items:
            bad = i.get("status", 200) >= 400
            for s in (total, machines.setdefault(i.get("key", ""), _empty())):
                s["requests"] += 1
                s["problems"] += bad
                w = s["by_what"].setdefault(i.get("what", "?"), {"n": 0, "ok": 0, "ms": 0, "problems": 0})
                w["n"] += 1
                if bad:
                    w["problems"] += 1
                else:
                    w["ok"] += 1
                    w["ms"] += i.get("ms", 0)
        for s in (total, *machines.values()):
            for w in s["by_what"].values():
                w["avg_ms"] = round(w.pop("ms") / w["ok"]) if w["ok"] else None
        return {"total": total, "machines": machines}


def _empty() -> dict[str, Any]:
    return {"requests": 0, "problems": 0, "by_what": {}}


def _stored(item: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in item.items() if k != "id"}


class LogRing(logging.Handler):
    """The server's last log lines, for the page."""

    def __init__(self, keep: int = 1000):
        super().__init__(level=logging.INFO)
        self._lines: deque[dict[str, Any]] = deque(maxlen=keep)
        self._next = 1
        self._lock2 = threading.Lock()

    def emit(self, record: logging.LogRecord) -> None:
        try:
            msg = record.getMessage()
            if record.exc_info:
                msg += "\n" + logging.Formatter().formatException(record.exc_info)
        except Exception:
            msg = str(record.msg)
        with self._lock2:
            self._lines.append({"id": self._next, "t": round(record.created, 3), "level": record.levelname.lower(),
                                "source": _source(record.name), "msg": msg[:4000]})
            self._next += 1

    def lines(self, after: int = 0, limit: int = 500) -> list[dict[str, Any]]:
        """Oldest first: the newest `limit` lines after `after`."""
        with self._lock2:
            out = [l for l in self._lines if l["id"] > after]
        return out[-limit:]


def _source(name: str) -> str:
    if name.startswith("uvicorn"):
        return "web"
    if name.startswith("resonant_voice"):
        return "server"
    return name.split(".")[0]


def attach_log(ring: LogRing, *names: str) -> None:
    for n in names or ("",):
        logger = logging.getLogger(n)
        if ring not in logger.handlers:
            logger.addHandler(ring)


class CardWatch:
    """The card's memory in use, every `every` seconds for the last hour."""

    def __init__(self, read: Callable[[], dict[str, Any] | None], every: float = 10.0, keep: int = 360):
        self.read = read
        self.every = every
        self.history: deque[tuple[float, int, int]] = deque(maxlen=keep)

    def sample(self, models_mb: int) -> None:
        card = self.read()
        if card:
            self.history.append((round(time.time()), int(card["used_mb"]), models_mb))

    async def run(self, models_mb: Callable[[], int]) -> None:
        while True:
            try:
                self.sample(models_mb())
            except Exception:
                pass
            await asyncio.sleep(self.every)

    def points(self) -> list[list[int]]:
        return [list(p) for p in self.history]
