"""The page on this machine (http://localhost:7871): a dashboard for the voice server.

Overview (running or paused, the card's memory over the last hour, the models and where
they are, the voices, the last day's work), Machines (each machine's key: when it was
made and last used, Connect a machine, Rotate, Revoke, rename, how often keys rotate),
Activity (each request and change, newest first) and Log (the server's last log lines).

It answers only this machine. It is never published to the tailnet, it checks the Host
header (so another website can't reach it through DNS tricks), and every change needs a
header a plain web form can't send (so another website can't press its buttons).
"""

from __future__ import annotations

import asyncio
import logging
import time
from datetime import datetime
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, JSONResponse
from pydantic import BaseModel

from . import __version__
from .api import CardCache
from .config import Config
from .jobs import JobQueue
from .keeper import Keeper
from .keys import ROTATE_CHOICES, KeyStore
from .speech import Voices
from .watch import Activity, CardWatch, LogRing

log = logging.getLogger("resonant_voice")

LOCAL_HOSTS = {"localhost", "127.0.0.1", "[::1]"}
LOCAL_CLIENTS = {"127.0.0.1", "::1", "testclient"}
PAGE_HEADER = "x-resonant-voice"
PAGE_HTML = (Path(__file__).parent / "page.html").read_text(encoding="utf-8")


class ConnectBody(BaseModel):
    name: str


class KeyBody(BaseModel):
    id: str


class RenameBody(BaseModel):
    id: str
    name: str


class SettingsBody(BaseModel):
    rotate_days: int


def create_page(config: Config, keys: KeyStore, keeper: Keeper, *, queue: JobQueue | None = None,
                voices: Voices | None = None, activity: Activity | None = None, logs: LogRing | None = None,
                card: CardCache | None = None, watch: CardWatch | None = None, started: float | None = None) -> FastAPI:
    app = FastAPI(title="Resonant Voice page", docs_url=None, redoc_url=None, openapi_url=None)
    card = card or CardCache()
    activity = activity or Activity(None)
    logs = logs or LogRing()
    voices = voices or Voices(config.data_dir / "voices", config.env.get("RESONANT_VOICE_DEFAULT_VOICE"))
    started = started or time.time()

    @app.middleware("http")
    async def only_here(request: Request, call_next):
        host = (request.headers.get("host") or "").rsplit(":", 1)[0].lower()
        client = request.client.host if request.client else ""
        if host not in LOCAL_HOSTS or client not in LOCAL_CLIENTS:
            return JSONResponse({"error": "this page only opens on the voice server's own machine"}, status_code=403)
        if request.method != "GET" and request.headers.get(PAGE_HEADER) != "page":
            return JSONResponse({"error": "changes come from the page only"}, status_code=403)
        return await call_next(request)

    @app.get("/", response_class=HTMLResponse)
    async def page():
        return HTMLResponse(PAGE_HTML.replace("{{name}}", config.name).replace("{{version}}", __version__),
                            headers={"cache-control": "no-store"})

    def machines(summary: dict) -> list[dict]:
        out = []
        for k in keys.keys():
            out.append({
                "id": k.id,
                "name": k.name,
                "created_at": k.created_at,
                "last_used_at": k.last_used_at,
                "key_made_at": k.key_made_at(),
                "rotate_due_at": keys.rotation_due(k),
                "rotate_asked_at": k.rotate_asked_at,
                "rotate_waiting": keys.should_rotate(k),
                "new_key_out": bool(k.next_hash),
                "day": summary["machines"].get(k.id),
            })
        return out

    @app.get("/state")
    async def state():
        summary = activity.summary()
        default_voice = await asyncio.to_thread(voices.default_id)
        return {
            "name": config.name,
            "version": __version__,
            "address": config.address(),
            "paused": keeper.paused,
            "started_at": started,
            "now": time.time(),
            "queue": {"waiting": queue.waiting, "busy": queue.busy} if queue else None,
            "card": await asyncio.to_thread(card.get),
            "card_history": watch.points() if watch else [],
            "memory": {"budget_mb": keeper.memory_mb, "models_mb": keeper.used_mb()},
            "models": [{**m.info(), "where": "loading" if m in keeper.loading else m.where, "pinned": m.pinned,
                        "on_processor": m.on_processor} for m in keeper.models],
            "voices": [{**v.info(), "default": v.id == default_voice} for v in await asyncio.to_thread(voices.all)],
            "machines": machines(summary),
            "day": summary["total"],
            "rotate_days": keys.rotate_days,
            "rotate_choices": list(ROTATE_CHOICES),
        }

    @app.get("/activity")
    async def activity_list(after: int = 0, limit: int = 200):
        return {"items": activity.items(after, max(1, min(limit, 1000)))}

    @app.get("/logs")
    async def log_lines(after: int = 0, limit: int = 500):
        return {"lines": logs.lines(after, max(1, min(limit, 1000)))}

    @app.post("/connect")
    async def connect(body: ConnectBody):
        code, expires = keys.make_link_code(body.name)
        activity.event("link made", " ".join(body.name.split())[:60] or "A machine")
        return {"link": f"{config.address()}/connect/{code}", "expires_at": expires,
                "until": datetime.fromtimestamp(expires).strftime("%H:%M")}

    @app.post("/revoke")
    @app.post("/disconnect")
    async def revoke(body: KeyBody):
        key = keys.get(body.id)
        ok = keys.revoke(body.id)
        if ok and key:
            log.info("revoked %s's key", key.name)
            activity.event("revoked", key.name, key.id)
        return {"ok": ok}

    @app.post("/rotate")
    async def rotate(body: KeyBody):
        key = keys.get(body.id)
        ok = keys.ask_rotate(body.id)
        if ok and key:
            log.info("asked %s to take a new key", key.name)
            activity.event("rotation asked", key.name, key.id)
        return {"ok": ok}

    @app.post("/rename")
    async def rename(body: RenameBody):
        key = keys.get(body.id)
        ok = keys.rename(body.id, body.name)
        if ok and key:
            activity.event("renamed", " ".join(body.name.split())[:60], key.id, was=key.name)
        return {"ok": ok}

    @app.post("/settings")
    async def settings(body: SettingsBody):
        try:
            keys.set_rotate_days(body.rotate_days)
        except ValueError as e:
            return JSONResponse({"error": str(e)}, status_code=400)
        activity.event("rotation set", days=body.rotate_days)
        return {"rotate_days": keys.rotate_days}

    @app.post("/pause")
    async def pause():
        await asyncio.to_thread(keeper.pause)
        log.info("paused from the page: the card is free")
        activity.event("paused")
        return {"paused": True}

    @app.post("/resume")
    async def resume():
        activity.event("resumed")
        log.info("resuming from the page")
        problems = await asyncio.to_thread(keeper.resume)
        return {"paused": False, "problems": problems}

    return app
