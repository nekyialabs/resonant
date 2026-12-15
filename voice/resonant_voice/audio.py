"""Audio in: any WAV, FLAC, OGG or MP3 (or more, if this machine has ffmpeg) to 16 kHz mono.

Recordings are read in memory and never written to disk by this server, except a
temporary file for ffmpeg, which is removed straight after.
"""

from __future__ import annotations

import io
import os
import shutil
import subprocess
import tempfile
from math import gcd

import numpy as np
import soundfile as sf
from scipy.signal import resample_poly

SAMPLE_RATE = 16000
MAX_SECONDS = 15 * 60
MAX_BYTES = 100 * 1024 * 1024


class AudioError(ValueError):
    """The audio couldn't be read, or is too long."""


def _to_16k_mono(data: np.ndarray, rate: int) -> np.ndarray:
    if data.ndim > 1:
        data = data.mean(axis=1)
    data = data.astype(np.float32, copy=False)
    if rate != SAMPLE_RATE:
        g = gcd(int(rate), SAMPLE_RATE)
        data = resample_poly(data, SAMPLE_RATE // g, int(rate) // g).astype(np.float32)
    return data


def _with_ffmpeg(raw: bytes) -> np.ndarray:
    ffmpeg = os.environ.get("FFMPEG") or shutil.which("ffmpeg")
    if not ffmpeg:
        raise AudioError("this format needs ffmpeg, and this machine has none (WAV, FLAC, OGG and MP3 work without it)")
    fd, path = tempfile.mkstemp(prefix="rv-")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(raw)
        out = subprocess.run(
            [ffmpeg, "-nostdin", "-v", "error", "-i", path, "-t", str(MAX_SECONDS + 1), "-ac", "1", "-ar", str(SAMPLE_RATE), "-f", "f32le", "-"],
            capture_output=True,
            timeout=120,
        )
        if out.returncode != 0:
            raise AudioError(f"ffmpeg couldn't read it: {out.stderr.decode(errors='replace').strip()[:200]}")
        return np.frombuffer(out.stdout, dtype=np.float32).copy()
    finally:
        os.unlink(path)


def decode(raw: bytes) -> np.ndarray:
    """The recording as 16 kHz mono float32 samples."""
    if not raw:
        raise AudioError("the file is empty")
    if len(raw) > MAX_BYTES:
        raise AudioError("the file is over 100 MB")
    try:
        data, rate = sf.read(io.BytesIO(raw), dtype="float32", always_2d=False)
        wave = _to_16k_mono(np.asarray(data), rate)
    except (sf.LibsndfileError, RuntimeError, TypeError):
        wave = _with_ffmpeg(raw)
    if len(wave) > (MAX_SECONDS + 1) * SAMPLE_RATE:
        raise AudioError("the recording is over 15 minutes")
    if len(wave) == 0:
        raise AudioError("the recording has no sound in it")
    return wave


def to_wav(wave: np.ndarray) -> bytes:
    """16-bit WAV of a 16 kHz wave (for tests and clients)."""
    buf = io.BytesIO()
    sf.write(buf, wave, SAMPLE_RATE, format="WAV", subtype="PCM_16")
    return buf.getvalue()
