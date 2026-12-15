"""The API other machines use (port 7870, published to the tailnet by Tailscale serve).

Every request needs a key ("Authorization: Bearer rvk_..."), except trading a connect
link for one. Errors come in OpenAI's shape: {"error": {"message", "type", "code"}}.
"""

from __future__ import annotations

import asyncio
import html
import logging
import threading
import time
from typing import Any

from fastapi import Depends, FastAPI, File, Form, Request, UploadFile
from fastapi.responses import HTMLResponse, JSONResponse, PlainTextResponse, Response
from pydantic import BaseModel

from . import __version__
from .audio import MAX_BYTES, SAMPLE_RATE, AudioError, decode
from .card import card_info
from .config import Config
from .jobs import BACKGROUND, QUICK, SLOW, JobQueue
from .keeper import Keeper, NoModel, NoRoom, Paused
from .keys import Key, KeyStore
from .models import JOBS, Job
from .speech import MAX_CHARS, VoiceError, Voices, encode, join, pieces

log = logging.getLogger("resonant_voice")


class Refused(Exception):
    def __init__(self, status: int, code: str, message: str):
        self.status, self.code, self.message = status, code, message


def _error(status: int, code: str, message: str) -> JSONResponse:
    kind = "invalid_request_error" if status < 500 else "server_error"
    return JSONResponse({"error": {"message": message, "type": kind, "code": code}}, status_code=status)


class ConnectBody(BaseModel):
    code: str
    name: str | None = None


class SpeechBody(BaseModel):
    """OpenAI's shape; model and speed are taken and left alone."""

    input: str = ""
    voice: str | None = "default"
    response_format: str | None = "mp3"


class CardCache:
    """nvidia-smi can take a second or more on Windows, so it never runs inside a request:
    a health check gets the last reading at once, and a fresh one is fetched behind it
    (at most every 10 seconds)."""

    def __init__(self, read=card_info) -> None:
        self.read = read
        self.at = float("-inf")
        self.value: dict[str, Any] | None = None
        self._busy = threading.Lock()

    def _refresh(self) -> None:
        try:
            self.value = self.read()
        finally:
            self.at = time.monotonic()
            self._busy.release()

    def get(self) -> dict[str, Any] | None:
        if time.monotonic() - self.at > 10 and self._busy.acquire(blocking=False):
            threading.Thread(target=self._refresh, daemon=True).start()
        return self.value


#: Seconds after the last speech before voice tone is put back on the card.
RESTORE_AFTER = 5.0


def create_api(config: Config, keys: KeyStore, keeper: Keeper, queue: JobQueue, voices: Voices | None = None,
               restore_after: float = RESTORE_AFTER) -> FastAPI:
    voices = voices or Voices(config.data_dir / "voices", config.env.get("RESONANT_VOICE_DEFAULT_VOICE"))
    speaking = {"now": 0, "turn": 0}
    background: set[asyncio.Task] = set()

    async def restore_later(turn: int) -> None:
        """Once speaking has stopped for a moment, put back what it moved off the card (voice
        tone), so the next voice note's tone isn't left waiting for it."""
        await asyncio.sleep(restore_after)
        if speaking["now"] or speaking["turn"] != turn:
            return  # more speech since: the last one to finish does this
        marked = await queue.run(keeper.restore_start, BACKGROUND)
        for m in marked:
            log.info("putting %s back on the card", m.label)
            await asyncio.to_thread(keeper.restore_finish, m)

    def after_speaking() -> None:
        speaking["now"] -= 1
        speaking["turn"] += 1
        if not speaking["now"] and keeper.wanted:
            task = asyncio.create_task(restore_later(speaking["turn"]))
            background.add(task)
            task.add_done_callback(background.discard)
    app = FastAPI(title="Resonant Voice", version=__version__, docs_url=None, redoc_url=None)
    card = CardCache()
    card.get()  # first reading starts now, not on the first health check

    @app.exception_handler(Refused)
    async def refused(_: Request, e: Refused):
        return _error(e.status, e.code, e.message)

    def caller(request: Request) -> Key:
        auth = request.headers.get("authorization", "")
        secret = auth[7:].strip() if auth.lower().startswith("bearer ") else None
        key = keys.check(secret)
        if not key:
            log.warning("refused %s %s: %s", request.method, request.url.path, "unknown key" if secret else "no key")
            raise Refused(401, "invalid_api_key", "a voice server key is needed (Authorization: Bearer rvk_...)")
        return key

    async def heard(file: UploadFile):
        raw = await file.read(MAX_BYTES + 1)
        try:
            return await asyncio.to_thread(decode, raw)
        except AudioError as e:
            raise Refused(400, "bad_audio", str(e))

    async def do(job: Job, wave, priority: int = QUICK, **opts: Any) -> dict[str, Any]:
        try:
            model = keeper.for_job(job)
        except NoModel as e:
            raise Refused(503, "no_model", str(e))

        def work():
            return keeper.ready(model).run(wave, **opts)

        try:
            return await queue.run(work, priority)
        except Paused as e:
            raise Refused(503, "paused", str(e))
        except NoRoom as e:
            raise Refused(503, "no_room", str(e))

    @app.get("/connect/{code}", response_class=HTMLResponse, include_in_schema=False)
    async def connect_page(code: str):
        # Only a pointer for someone who opens the link in a browser; it doesn't use the code up.
        return HTMLResponse(
            "<!doctype html><meta charset=utf-8><title>Resonant Voice</title>"
            "<body style='font:16px system-ui;max-width:32rem;margin:4rem auto;line-height:1.5'>"
            f"<h1 style='font-size:1.3rem'>Connect to {html.escape(config.name)}'s voice server</h1>"
            "<p>Paste this page's address into Resonant: Settings &gt; Hearing &gt; Voice server. "
            "The link works once, for 10 minutes.</p></body>"
        )

    @app.post("/v1/connect")
    async def connect(body: ConnectBody):
        traded = keys.trade(body.code, body.name)
        if not traded:
            await asyncio.sleep(0.5)
            raise Refused(400, "bad_link", "this connect link is used up or too old; make a new one on the voice server's page")
        key, secret = traded
        log.info("connected %s", key.name)
        return {"key": secret, "name": key.name, "server": config.name, "url": config.address()}

    @app.post("/v1/disconnect")
    async def disconnect(me: Key = Depends(caller)):
        """A machine gives its own key back (Resonant's Disconnect)."""
        keys.revoke(me.id)
        return {"ok": True}

    @app.get("/v1/health")
    async def health(_: Key = Depends(caller)):
        return {
            "ok": not keeper.paused,
            "paused": keeper.paused,
            "name": config.name,
            "version": __version__,
            "jobs": [j for j in JOBS if keeper.has(j)],
            "card": card.get(),
            "memory": {"budget_mb": keeper.memory_mb, "models_mb": keeper.used_mb()},
            "models": [{**m.info(), "where": "loading" if m in keeper.loading else m.where} for m in keeper.models],
            "queue": {"waiting": queue.waiting, "busy": queue.busy},
        }

    @app.get("/v1/models")
    async def models(_: Key = Depends(caller)):
        return {
            "object": "list",
            "data": [{"id": m.id, "object": "model", "owned_by": "resonant-voice", "job": m.job, "label": m.label} for m in keeper.models],
        }

    @app.post("/v1/audio/transcriptions")
    async def transcriptions(
        file: UploadFile = File(...),
        model: str | None = Form(None),
        language: str | None = Form(None),
        response_format: str = Form("json"),
        _: Key = Depends(caller),
    ):
        wave = await heard(file)
        words = await do("words", wave, language=language)
        if response_format == "text":
            return PlainTextResponse(words["text"])
        if response_format == "verbose_json":
            return {
                "task": "transcribe",
                "language": words.get("language"),
                "duration": round(len(wave) / SAMPLE_RATE, 2),
                "text": words["text"],
                "segments": [{"id": i, **s} for i, s in enumerate(words["segments"])],
                "spans": words["spans"],
                "model": words["model"],
            }
        if response_format != "json":
            raise Refused(400, "bad_format", "response_format is json, text or verbose_json")
        return {"text": words["text"]}

    @app.post("/v1/audio/sounds")
    async def sounds(file: UploadFile = File(...), _: Key = Depends(caller)):
        return await do("sounds", await heard(file))

    @app.post("/v1/audio/tone")
    async def tone(file: UploadFile = File(...), _: Key = Depends(caller)):
        return await do("tone", await heard(file), SLOW)

    @app.post("/v1/audio/listen")
    async def listen(
        file: UploadFile = File(...),
        parts: str = Form("words,sounds,tone"),
        language: str | None = Form(None),
        me: Key = Depends(caller),
    ):
        started = time.monotonic()
        want = [p.strip() for p in parts.split(",") if p.strip()]
        unknown = [p for p in want if p not in ("words", "sounds", "tone")]
        if unknown or not want:
            raise Refused(400, "bad_parts", "parts is any of words, sounds, tone")
        wave = await heard(file)
        if keeper.paused:
            raise Refused(503, "paused", "the voice server is paused")

        async def part(name: str):
            try:
                return name, await do(name, wave, SLOW if name == "tone" else QUICK, language=language), None
            except Refused as e:
                return name, None, e.message
            except Exception as e:  # one part failing mustn't lose the others
                return name, None, str(e)[:300] or "it failed"

        done = await asyncio.gather(*(part(p) for p in want))
        out: dict[str, Any] = {"duration": round(len(wave) / SAMPLE_RATE, 2), "heard_on": config.name}
        errors = {}
        for name, result, err in done:
            out[name] = result
            if err:
                errors[name] = err
        out["errors"] = errors
        log.info("heard %.1f s for %s in %.1f s%s", out["duration"], me.name, time.monotonic() - started,
                 f" (not: {', '.join(errors)})" if errors else "")
        return out

    @app.get("/v1/voices")
    async def list_voices(_: Key = Depends(caller)):
        return {"voices": [v.info() for v in voices.all()], "default": voices.default_id()}

    @app.post("/v1/audio/speech")
    async def speech(body: SpeechBody, me: Key = Depends(caller)):
        started = time.monotonic()
        text = body.input or ""
        if not text.strip():
            raise Refused(400, "no_text", "there's nothing to say (input is empty)")
        if len(text) > MAX_CHARS:
            raise Refused(413, "too_long", f"input is {len(text)} characters; at most {MAX_CHARS} at a time")
        fmt = (body.response_format or "mp3").lower()
        if fmt not in ("mp3", "wav"):
            raise Refused(400, "bad_format", "response_format is mp3 or wav")
        try:
            model = keeper.for_job("voice")
        except NoModel:
            raise Refused(503, "no_model", "speaking is off on this voice server")
        if keeper.paused:
            raise Refused(503, "paused", "the voice server is paused")
        try:
            voice = voices.get(body.voice)
        except VoiceError as e:
            raise Refused(e.status, e.code, e.message)
        said = pieces(text)
        if not said:
            raise Refused(400, "no_text", "there are no words in it to say")
        waves, rate = [], 24000
        speaking["now"] += 1
        try:
            # A piece at a time, each on the card's turn, so a voice note waiting is heard in between.
            for piece in said:
                def work(piece=piece):
                    return keeper.ready(model).speak(piece, voice)

                try:
                    wave, rate = await queue.run(work, SLOW)
                except Paused as e:
                    raise Refused(503, "paused", str(e))
                except NoRoom as e:
                    raise Refused(503, "no_room", str(e))
                except RuntimeError as e:
                    log.warning("speaking failed for %s: %s", me.name, e)
                    raise Refused(500, "speech_failed", str(e)[:300] or "speaking failed")
                waves.append(wave)
        finally:
            after_speaking()
        whole = join(waves, rate)
        data, media = await asyncio.to_thread(encode, whole, rate, fmt)
        seconds = len(whole) / rate
        log.info("spoke %d characters (%.1f s of speech) for %s in %.1f s", len(text), seconds, me.name, time.monotonic() - started)
        return Response(data, media_type=media, headers={"X-Audio-Seconds": f"{seconds:.2f}", "X-Voice": voice.id})

    return app
