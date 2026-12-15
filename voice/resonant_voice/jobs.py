"""One queue for the card: one job at a time, quick jobs first.

Words and sounds go before tone (priority 0 before 1), and jobs of the same priority go
in the order they came. Each job runs in a worker thread, so the server keeps answering
(health checks, other requests) while the card works.
"""

from __future__ import annotations

import asyncio
import itertools
from typing import Any, Callable

QUICK = 0
SLOW = 1
#: Putting the card back as it was (after speaking): only when nothing else waits.
BACKGROUND = 2


class JobQueue:
    def __init__(self) -> None:
        self._queue: asyncio.PriorityQueue | None = None
        self._task: asyncio.Task | None = None
        self._seq = itertools.count()
        self.waiting = 0
        self.busy = False

    def start(self) -> None:
        if self._task is None:
            self._queue = asyncio.PriorityQueue()
            self._task = asyncio.create_task(self._work())

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None

    async def run(self, fn: Callable[[], Any], priority: int = QUICK) -> Any:
        """Run fn on the card's turn and give back what it gives."""
        self.start()
        assert self._queue is not None
        fut: asyncio.Future = asyncio.get_running_loop().create_future()
        self.waiting += 1
        await self._queue.put((priority, next(self._seq), fn, fut))
        return await fut

    async def _work(self) -> None:
        assert self._queue is not None
        while True:
            _, _, fn, fut = await self._queue.get()
            self.waiting -= 1
            if fut.cancelled():
                continue
            self.busy = True
            try:
                result = await asyncio.to_thread(fn)
                if not fut.cancelled():
                    fut.set_result(result)
            except BaseException as e:  # handed to the caller
                if not fut.cancelled():
                    fut.set_exception(e)
            finally:
                self.busy = False
