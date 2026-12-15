"""Speaking: text to speech in a voice made from one reference clip, with Qwen3-TTS.

A voice is a folder in the server's data folder, never in the repository:

  data/voices/<id>/reference.wav   10-30 seconds of one person talking, nothing else in it
  data/voices/<id>/reference.txt   exactly what they say in it
  data/voices/<id>/voice.json      optional: {"label": "...", "language": "English"}
  data/voices/default              optional: the id of the voice used when none is named

`resonant-voice add-voice` makes one. Only clone a voice with its owner's consent.

Qwen3-TTS runs in its own Python (speech_worker.py explains why), started when speech is
first needed. Long text is cut at sentence ends into pieces, each spoken on the card's turn
(so a voice note can be heard in between), and the pieces are joined with a short pause.
"""

from __future__ import annotations

import io
import json
import re
import shutil
import subprocess
import sys
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

from .models import VoiceModel

WEIGHTS = "Qwen/Qwen3-TTS-12Hz-1.7B-Base"
MAX_CHARS = 4000
PIECE_CHARS = 280
PAUSE_SECONDS = 0.3
LOAD_TIMEOUT = 600  # the first start may download the model (about 4.5 GB)
VOICE_ID = re.compile(r"^[a-z0-9][a-z0-9_-]{0,39}$")


class VoiceError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


# Cutting text into pieces


SENTENCE_END = re.compile(r"(?<=[.!?…])\s+|(?<=[.!?…][\"'”’)\]])\s+")


def _clean(text: str) -> str:
    """Speakable text: markdown marks, links and code fences dropped, spaces evened."""
    text = re.sub(r"```.*?```", "\n", text, flags=re.S)
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", " ", text)  # pictures
    text = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", text)  # links keep their words
    text = re.sub(r"`([^`]*)`", r"\1", text)
    text = re.sub(r"(\*\*|__|\*|_|~~)(?=\S)(.+?)(?<=\S)\1", r"\2", text)
    text = re.sub(r"^\s{0,3}(#{1,6}|>|[-*•]|\d+[.)])\s+", "", text, flags=re.M)
    text = re.sub(r"\s*https?://\S*[^\s.,;:!?)\]]", "", text)
    text = re.sub(r"[ \t]+", " ", text)
    # Each line (a heading, a list item, a paragraph) ends as a sentence does, so it's said as one.
    lines = [l.strip() for l in text.splitlines() if l.strip()]
    return " ".join(l if re.search(r"[.!?…:;,][\"'”’)\]]*$", l) else l + "." for l in lines)


def _split_long(sentence: str, limit: int) -> list[str]:
    """A sentence longer than a piece, cut at commas and the like, then between words."""
    out: list[str] = []
    for part in re.split(r"(?<=[,;:—–])\s+", sentence):
        while len(part) > limit:
            cut = part.rfind(" ", 0, limit)
            cut = cut if cut > limit // 2 else limit
            out.append(part[:cut].strip())
            part = part[cut:].strip()
        if part:
            out.append(part)
    pieces: list[str] = []
    for p in out:  # put short bits back together
        if pieces and len(pieces[-1]) + 1 + len(p) <= limit:
            pieces[-1] += " " + p
        else:
            pieces.append(p)
    return pieces


def pieces(text: str, limit: int = PIECE_CHARS) -> list[str]:
    """The text in pieces of whole sentences, each at most `limit` characters where it can be."""
    sentences = [s.strip() for s in SENTENCE_END.split(_clean(text)) if s and s.strip()]
    out: list[str] = []
    for s in sentences:
        if not re.search(r"\w", s):
            continue
        for part in _split_long(s, limit) if len(s) > limit else [s]:
            if out and len(out[-1]) + 1 + len(part) <= limit:
                out[-1] += " " + part
            else:
                out.append(part)
    return out


def trim(wave: np.ndarray, rate: int, threshold_db: float = -45.0, margin: float = 0.05) -> np.ndarray:
    """Near-silence at either end taken off, keeping a little margin."""
    if not len(wave):
        return wave
    level = 10 ** (threshold_db / 20)
    loud = np.flatnonzero(np.abs(wave) > level)
    if not len(loud):
        return wave[:0]
    m = int(margin * rate)
    return wave[max(0, int(loud[0]) - m) : int(loud[-1]) + m + 1]


def join(waves: list[np.ndarray], rate: int, pause: float = PAUSE_SECONDS) -> np.ndarray:
    gap = np.zeros(int(pause * rate), dtype=np.float32)
    parts: list[np.ndarray] = []
    for w in waves:
        w = trim(np.asarray(w, dtype=np.float32), rate)
        if not len(w):
            continue
        if parts:
            parts.append(gap)
        parts.append(w)
    return np.concatenate(parts) if parts else np.zeros(0, dtype=np.float32)


def encode(wave: np.ndarray, rate: int, fmt: str) -> tuple[bytes, str]:
    """The wave as MP3 or WAV bytes, and its media type."""
    import soundfile as sf

    wave = np.clip(wave, -1.0, 1.0)
    buf = io.BytesIO()
    if fmt == "wav":
        sf.write(buf, wave, rate, format="WAV", subtype="PCM_16")
        return buf.getvalue(), "audio/wav"
    try:
        sf.write(buf, wave, rate, format="MP3", subtype="MPEG_LAYER_III")
        return buf.getvalue(), "audio/mpeg"
    except Exception:  # an old libsndfile without MP3: ffmpeg, if there is one
        ffmpeg = shutil.which("ffmpeg")
        if not ffmpeg:
            raise
        wav = io.BytesIO()
        sf.write(wav, wave, rate, format="WAV", subtype="PCM_16")
        out = subprocess.run([ffmpeg, "-nostdin", "-v", "error", "-f", "wav", "-i", "-", "-f", "mp3", "-b:a", "96k", "-"],
                             input=wav.getvalue(), capture_output=True, timeout=120, check=True)
        return out.stdout, "audio/mpeg"


# Voices


@dataclass
class Voice:
    id: str
    label: str
    clip: Path
    text: str
    language: str = "English"

    def info(self) -> dict[str, str]:
        return {"id": self.id, "label": self.label}


class Voices:
    """The voices in data/voices, read fresh each time (adding one needs no restart)."""

    def __init__(self, folder: Path, default: str | None = None):
        self.folder = folder
        self._default = default

    def all(self) -> list[Voice]:
        if not self.folder.is_dir():
            return []
        out = []
        for d in sorted(p for p in self.folder.iterdir() if p.is_dir() and VOICE_ID.match(p.name)):
            v = self._read(d)
            if v:
                out.append(v)
        return out

    def _read(self, d: Path) -> Voice | None:
        clip, txt = d / "reference.wav", d / "reference.txt"
        if not clip.is_file() or not txt.is_file():
            return None
        text = txt.read_text(encoding="utf-8-sig").strip()
        if not text:
            return None
        extra: dict[str, Any] = {}
        meta = d / "voice.json"
        if meta.is_file():
            try:
                extra = json.loads(meta.read_text(encoding="utf-8-sig"))
            except ValueError:
                extra = {}
        return Voice(d.name, str(extra.get("label") or d.name.replace("-", " ").title()), clip, text,
                     str(extra.get("language") or "English"))

    def default_id(self) -> str | None:
        voices = self.all()
        ids = [v.id for v in voices]
        chosen = self.folder / "default"
        for want in (chosen.read_text(encoding="utf-8-sig").strip() if chosen.is_file() else None, self._default):
            if want in ids:
                return want
        return ids[0] if ids else None

    def set_default(self, id: str) -> None:
        self.get(id)  # it must exist
        (self.folder / "default").write_text(id + "\n", encoding="utf-8")

    def get(self, id: str | None) -> Voice:
        if not id or id == "default":
            d = self.default_id()
            if not d:
                raise VoiceError(503, "no_voice", "no voice is set up on this server yet (resonant-voice add-voice)")
            id = d
        if not VOICE_ID.match(id):
            raise VoiceError(404, "unknown_voice", "there's no voice by that name")
        v = self._read(self.folder / id)
        if not v:
            raise VoiceError(404, "unknown_voice", f"there's no voice called {id}")
        return v

    def add(self, id: str, clip: Path, text: str, label: str | None = None, language: str = "English") -> Voice:
        """A voice from a recording (any format soundfile reads) and its exact words."""
        import soundfile as sf

        if not VOICE_ID.match(id):
            raise ValueError("a voice id is lower-case letters, digits, - and _ (up to 40)")
        if not text.strip():
            raise ValueError("the reference clip needs its exact words")
        data, rate = sf.read(str(clip), dtype="float32", always_2d=False)
        if data.ndim > 1:
            data = data.mean(axis=1)
        seconds = len(data) / rate
        if not 3 <= seconds <= 60:
            raise ValueError(f"the clip is {seconds:.0f} s long; 10-30 s of clear talking works best")
        d = self.folder / id
        d.mkdir(parents=True, exist_ok=True)
        sf.write(str(d / "reference.wav"), data, rate, subtype="PCM_16")
        (d / "reference.txt").write_text(text.strip() + "\n", encoding="utf-8")
        (d / "voice.json").write_text(json.dumps({"label": label or id.replace("-", " ").title(), "language": language}, indent=2) + "\n", encoding="utf-8")
        v = self._read(d)
        assert v
        return v


# The model


class QwenVoice(VoiceModel):
    """Qwen3-TTS 12Hz 1.7B Base in its own helper process."""

    job = "voice"
    id = "qwen3-tts-1.7b"
    label = "Qwen3-TTS 1.7B"
    size_mb = 6400  # measured: 6.35 GB at its peak while speaking

    def __init__(self, python: str, weights: Path | None, models_dir: Path, worker: Path | None = None, device: str = "cuda"):
        super().__init__()
        self.python = python
        self.weights = weights
        self.models_dir = models_dir
        self.worker = worker or Path(__file__).with_name("speech_worker.py")
        self.device = device
        self.on_processor = device == "cpu"
        self.proc: subprocess.Popen | None = None
        self._lock = threading.Lock()
        self._next = 1

    def _load(self) -> None:
        if self.proc and self.proc.poll() is None:  # parked: back onto the card
            self._ask({"cmd": "wake"}, LOAD_TIMEOUT)
            return
        if self.weights is None:
            from .fetch import hf_snapshot

            self.weights = hf_snapshot(WEIGHTS, self.models_dir)
        self.proc = subprocess.Popen(
            [self.python, str(self.worker), "--weights", str(self.weights), "--device", self.device],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=sys.stderr,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        ready = self._read_json(LOAD_TIMEOUT)
        if not ready or not ready.get("ready"):
            self._unload()
            raise RuntimeError("the speech helper didn't start (see the server's log)")

    def _park(self) -> None:
        # The helper moves the model to ordinary memory; a failure there just stops it.
        try:
            self._ask({"cmd": "park"}, 60)
        except Exception:
            self._unload()
            self.where = "off"

    def park(self) -> None:
        if self.where != "card":
            return
        self._park()
        if self.where == "card":
            self.where = "parked"

    def _unload(self) -> None:
        p, self.proc = self.proc, None
        if p and p.poll() is None:
            try:
                p.stdin.close()
                p.wait(15)
            except Exception:
                p.kill()

    def _read_exact(self, n: int, timeout: float) -> bytes | None:
        box: list[bytes] = []

        def read():
            chunks, left = [], n
            while left:
                b = self.proc.stdout.read(left)
                if not b:
                    break
                chunks.append(b)
                left -= len(b)
            box.append(b"".join(chunks))

        t = threading.Thread(target=read, daemon=True)
        t.start()
        t.join(timeout)
        return box[0] if box and len(box[0]) == n else None

    def _read_json(self, timeout: float) -> dict[str, Any] | None:
        box: list[bytes] = []
        t = threading.Thread(target=lambda: box.append(self.proc.stdout.readline()), daemon=True)
        t.start()
        t.join(timeout)
        if not box or not box[0]:
            return None
        return json.loads(box[0])

    def _ask(self, msg: dict[str, Any], timeout: float) -> dict[str, Any]:
        """One request to the helper and its answer line. Holds the lock."""
        with self._lock:
            if not self.proc or self.proc.poll() is not None:
                self.proc = None
                self.where = "off"
                raise RuntimeError("the speech helper stopped")
            msg = {"id": self._next, **msg}
            self._next += 1
            self.proc.stdin.write(json.dumps(msg).encode() + b"\n")
            self.proc.stdin.flush()
            reply = self._read_json(timeout)
            if not reply:
                self._unload()
                self.where = "off"
                raise RuntimeError("the speech helper took too long")
            if "error" in reply:
                raise RuntimeError(reply["error"])
            if "samples" in reply:
                raw = self._read_exact(int(reply["samples"]) * 4, 30)
                if raw is None:
                    self._unload()
                    self.where = "off"
                    raise RuntimeError("the speech helper's audio came back cut short")
                reply["wave"] = np.frombuffer(raw, dtype=np.float32).copy()
            return reply

    def speak(self, text: str, voice: Voice) -> tuple[np.ndarray, int]:
        """One piece of text (a few sentences) in the voice."""
        timeout = 30 + 0.3 * len(text)
        reply = self._ask({"text": text, "ref_audio": str(voice.clip), "ref_text": voice.text, "language": voice.language}, timeout)
        return reply["wave"], int(reply["rate"])

    def run(self, wave: np.ndarray, **opts: Any) -> dict[str, Any]:
        raise RuntimeError("the voice model speaks text: use speak()")
