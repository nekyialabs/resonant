"""Voice tone: how someone sounds, in a few plain sentences, from MOSS-Audio 4B Instruct.

MOSS-Audio runs in its own Python (tone_worker.py explains why), started when tone is first
needed and stopped to free the card. Its words are kept to plain observations: at most three
sentences, no guesses about age, accent or personality. The agent knows the person, and reads
the rest itself.
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
import threading
from pathlib import Path
from typing import Any

import numpy as np

from .models import VoiceModel

WEIGHTS = "OpenMOSS-Team/MOSS-Audio-4B-Instruct"
LOAD_TIMEOUT = 300
JOB_TIMEOUT = 45  # half a minute of voice takes a few seconds; past this the helper is stuck
# Sentences that guess at who someone is rather than how they sound.
GUESSES = re.compile(
    r"\b(personality|accent|native|years? old|middle-aged|elderly|young (man|woman|adult)|age[ds]?\b|gender|diagnos|disorder|depress|anxiety|introvert|extrovert|confiden|shy\b)",
    re.I,
)
PRONOUN = re.compile(r"\b(she|he|her|his|him|hers|herself|himself)\b", re.I)


def _neutral(s: str) -> str:
    """Says it of "the speaker", or the voice, never he or she."""
    s = re.sub(r"\b(She|He)(?='s\b| \w+)", "The speaker", s)
    s = re.sub(r"\b(she|he)(?='s\b| \w+)", "the speaker", s)
    s = re.sub(r"\b(Her|His) (?=\w)", "The ", s)
    s = re.sub(r"\bhis (?=\w)", "the ", s)  # lower-case "her" may be "heard her": left, so dropped below
    return s


def plain(text: str) -> str:
    """At most three sentences of observation, said of "the speaker"."""
    text = re.sub(r"\s+", " ", text).strip()
    sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", text) if s.strip()]
    kept = [_neutral(s) for s in sentences if not GUESSES.search(s)]
    kept = [s for s in kept if not PRONOUN.search(s)]  # anything still gendered goes
    return " ".join(kept[:3])


TONE_SECONDS = 30
SAMPLE_RATE = 16000


def listen_window(wave: np.ndarray) -> np.ndarray:
    """How a voice sounds shows in half a minute; a four-minute note would only make the tone
    model slow and hungry. From where the talking starts, at most TONE_SECONDS."""
    loud = np.flatnonzero(np.abs(wave) > 0.02)
    if not len(loud):
        return wave[:0]  # nothing loud enough to be a voice
    start = max(0, int(loud[0]) - SAMPLE_RATE // 4)
    return wave[start : start + TONE_SECONDS * SAMPLE_RATE]


class MossTone(VoiceModel):
    job = "tone"
    id = "moss-audio-4b"
    label = "MOSS-Audio 4B"
    pinned = False

    def __init__(self, python: str, code: Path, weights: Path | None, models_dir: Path, bits: int = 4, worker: Path | None = None):
        super().__init__()
        self.python = python
        self.code = code
        self.weights = weights
        self.models_dir = models_dir
        self.worker = worker or Path(__file__).with_name("tone_worker.py")
        self.bits = bits
        self.size_mb = 6700 if bits == 4 else 13300
        self.proc: subprocess.Popen | None = None
        self._lock = threading.Lock()
        self._next = 1

    def _load(self) -> None:
        if self.weights is None:
            from .fetch import hf_snapshot

            self.weights = hf_snapshot(WEIGHTS, self.models_dir)
        self.proc = subprocess.Popen(
            [self.python, str(self.worker), "--code", str(self.code), "--weights", str(self.weights), "--bits", str(self.bits)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=sys.stderr,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        ready = self._read_line(LOAD_TIMEOUT)
        if not ready or not ready.get("ready"):
            self._unload()
            raise RuntimeError("the voice tone helper didn't start (see the server's log)")

    def _read_line(self, timeout: float) -> dict[str, Any] | None:
        box: list[bytes] = []
        t = threading.Thread(target=lambda: box.append(self.proc.stdout.readline()), daemon=True)
        t.start()
        t.join(timeout)
        if not box or not box[0]:
            return None
        return json.loads(box[0])

    # A 4-bit model can't be moved off the card and back, so parking stops the helper too.
    def park(self) -> None:
        if self.where == "card":
            self._unload()
            self.where = "off"

    def _unload(self) -> None:
        p, self.proc = self.proc, None
        if p and p.poll() is None:
            try:
                p.stdin.close()
                p.wait(10)
            except Exception:
                p.kill()

    def run(self, wave: np.ndarray, **opts: Any) -> dict[str, Any]:
        with self._lock:
            if not self.proc or self.proc.poll() is not None:
                self.where = "off"
                raise RuntimeError("the voice tone helper stopped")
            data = np.ascontiguousarray(listen_window(wave), dtype=np.float32)
            if len(data) < SAMPLE_RATE // 2:
                raise RuntimeError("there's no voice in it to hear")
            job = self._next
            self._next += 1
            self.proc.stdin.write(json.dumps({"id": job, "samples": len(data)}).encode() + b"\n")
            self.proc.stdin.write(data.tobytes())
            self.proc.stdin.flush()
            reply = self._read_line(JOB_TIMEOUT)
            if not reply:
                self._unload()
                self.where = "off"
                raise RuntimeError("the voice tone helper took too long")
            if "error" in reply:
                raise RuntimeError(reply["error"])
            return {"model": self.label, "description": plain(reply["description"])}
