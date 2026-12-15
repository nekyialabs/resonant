"""What a model is to the server, and stand-ins for tests and trying the server out.

Each model does one job:
  words   speech to text, with times, and where the talking is (spans)
  sounds  sound names with scores, in windows (2 s long, 1 s apart, as Resonant hears)
  tone    how the voice sounds, in a few plain sentences
  voice   text to speech, in a voice cloned from one reference clip (speech.py)

A model says how much graphics memory it needs (size_mb) and where it runs. The keeper
(keeper.py) loads it onto the card when a job needs it, parks it in ordinary memory when
room is needed, and lets it go on Pause.
"""

from __future__ import annotations

from typing import Any, Literal

import numpy as np

from .audio import SAMPLE_RATE

Job = Literal["words", "sounds", "tone", "voice"]
Where = Literal["off", "parked", "card", "processor"]

JOBS: tuple[Job, ...] = ("words", "sounds", "tone", "voice")
SOUND_WINDOW = 2.0
SOUND_HOP = 1.0


class VoiceModel:
    """One model. Subclasses fill in _load, _park, _unload and run."""

    job: Job = "words"
    id: str = "model"
    label: str = "A model"
    #: Graphics memory it takes while on the card, in MB (an estimate until measured).
    size_mb: int = 0
    #: Runs on the processor, so it never counts against the card's budget.
    on_processor: bool = False
    #: Never parked to make room (speech and sounds stay ready).
    pinned: bool = False

    def __init__(self) -> None:
        self.where: Where = "off"
        self.last_used = 0.0

    # The keeper calls these.
    def load(self) -> None:
        if self.where in ("card", "processor"):
            return
        self._load()
        self.where = "processor" if self.on_processor else "card"

    def park(self) -> None:
        if self.where != "card":
            return
        self._park()
        self.where = "parked"

    def unload(self) -> None:
        if self.where == "off":
            return
        self._unload()
        self.where = "off"

    def _load(self) -> None: ...

    def _park(self) -> None: ...

    def _unload(self) -> None: ...

    def run(self, wave: np.ndarray, **opts: Any) -> dict[str, Any]:
        raise NotImplementedError

    def info(self) -> dict[str, Any]:
        return {"id": self.id, "job": self.job, "label": self.label, "where": self.where, "size_mb": self.size_mb}


def talk_spans(wave: np.ndarray, threshold_db: float = -45.0, min_gap: float = 0.5) -> list[dict[str, float]]:
    """Rough stretches of sound by loudness, for the stand-ins (the real models use Silero VAD)."""
    frame = SAMPLE_RATE // 20
    n = len(wave) // frame
    if n == 0:
        return []
    frames = wave[: n * frame].reshape(n, frame)
    db = 10 * np.log10(np.maximum((frames**2).mean(axis=1), 1e-10))
    loud = db > threshold_db
    spans: list[list[float]] = []
    for i, on in enumerate(loud):
        if not on:
            continue
        t = i * frame / SAMPLE_RATE
        if spans and t - spans[-1][1] <= min_gap:
            spans[-1][1] = t + frame / SAMPLE_RATE
        else:
            spans.append([t, t + frame / SAMPLE_RATE])
    return [{"start": round(a, 2), "end": round(b, 2)} for a, b in spans]


class StandInWords(VoiceModel):
    """Says "hello" for each stretch of sound. For tests, and for trying the server without models."""

    job = "words"
    id = "stand-in-words"
    label = "Stand-in words"
    size_mb = 100
    pinned = True

    def run(self, wave: np.ndarray, **opts: Any) -> dict[str, Any]:
        spans = talk_spans(wave)
        segments = [{"start": s["start"], "end": s["end"], "text": "hello"} for s in spans]
        return {
            "text": " ".join(s["text"] for s in segments),
            "language": opts.get("language") or "en",
            "segments": segments,
            "spans": spans,
            "model": self.label,
        }


class StandInSounds(VoiceModel):
    """Names "Speech" where there is sound and "Silence" where there isn't."""

    job = "sounds"
    id = "stand-in-sounds"
    label = "Stand-in sounds"
    size_mb = 50
    pinned = True

    def run(self, wave: np.ndarray, **opts: Any) -> dict[str, Any]:
        w, h = int(SOUND_WINDOW * SAMPLE_RATE), int(SOUND_HOP * SAMPLE_RATE)
        rows = []
        i = 0
        while i == 0 or i + w // 2 <= len(wave):
            piece = wave[i : i + w]
            loud = float(np.sqrt((piece**2).mean())) if len(piece) else 0.0
            name = "Speech" if loud > 0.005 else "Silence"
            rows.append({"at": round(i / SAMPLE_RATE, 2), "scores": [{"label": name, "score": 0.9}]})
            i += h
        return {"model": self.label, "window": SOUND_WINDOW, "hop": SOUND_HOP, "rows": rows}


class StandInTone(VoiceModel):
    """A fixed sentence. Big on purpose, so tests see the keeper make room."""

    job = "tone"
    id = "stand-in-tone"
    label = "Stand-in tone"
    size_mb = 3500

    def run(self, wave: np.ndarray, **opts: Any) -> dict[str, Any]:
        return {"model": self.label, "description": "A steady voice at an even pace."}


class StandInVoice(VoiceModel):
    """Speaks a hum, a tenth of a second per character. Counts what it was asked to say."""

    job = "voice"
    id = "stand-in-voice"
    label = "Stand-in voice"
    size_mb = 200
    rate = 24000

    def __init__(self) -> None:
        super().__init__()
        self.said: list[tuple[str, str]] = []

    def speak(self, text: str, voice: Any) -> tuple[np.ndarray, int]:
        self.said.append((text, voice.id))
        t = np.arange(int(len(text) * 0.1 * self.rate)) / self.rate
        return (0.2 * np.sin(2 * np.pi * 180 * t)).astype(np.float32), self.rate


def stand_ins() -> list[VoiceModel]:
    return [StandInWords(), StandInSounds(), StandInTone(), StandInVoice()]
