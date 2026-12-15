"""The real hearing models: words (Cohere Transcribe 2), where the talking is (Silero VAD),
and sounds (CED). They hear the way Resonant does on its own, so a note heard here and a
note heard there read the same: talk cut into pieces of at most 20 seconds, sounds in
2-second windows a second apart, a quiet recording turned up before the sound model hears it.
"""

from __future__ import annotations

import csv
import gc
import os
import re
from pathlib import Path
from typing import Any

import numpy as np

from .audio import SAMPLE_RATE
from .fetch import RELEASES, ensure_file, ensure_unpacked, hf_snapshot
from .models import SOUND_HOP, SOUND_WINDOW, VoiceModel

MAX_PIECE_SECONDS = 20
# Pieces heard together in one pass on the card.
BATCH = 16
VAD_WINDOW = 512
VAD = {"file": "silero_vad.onnx", "sha256": "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6"}
CED = {
    "base": {
        "label": "CED base",
        "archive": "sherpa-onnx-ced-base-audio-tagging-2024-04-19",
        "sha256": "8d961778eff7ac71bde8ef99a27c979ec86d16bc226b20c138f583a2b66735ff",
        "onnx": "model.onnx",
        "size_mb": 500,
    },
    "small": {
        "label": "CED small",
        "archive": "sherpa-onnx-ced-small-audio-tagging-2024-04-19",
        "sha256": "a3c9ef3e7f8dcf2720b148bb3c32a882a896a4abb00450a6c091772c54d11ef5",
        "onnx": "model.int8.onnx",
        "size_mb": 150,
    },
}
COHERE = {
    "cohere": {"repo": "CohereLabs/cohere-transcribe-2.0", "label": "Cohere Transcribe 2", "size_mb": 5800},
    "cohere-nano": {"repo": "CohereLabs/cohere-transcribe-2.0-nano", "label": "Cohere Transcribe 2 Nano", "size_mb": 2700},
}
COHERE_LANGUAGES = {"ar", "de", "el", "en", "es", "fr", "it", "ja", "ko", "nl", "pl", "pt", "vi", "zh"}
# The sound model hears a recording at this loudness (its loud parts), as in Resonant's models.ts.
TARGET_DB = -20.0
MAX_GAIN_DB = 30.0
NOT_WORDS = re.compile(r"^[\s\W♪♫]*$|^\s*[\[(][^\])]*[\])]\s*$")


def even_out(wave: np.ndarray) -> np.ndarray:
    """The wave made as loud as the clips the sound model learnt from (Resonant's evenOut)."""
    frame = SAMPLE_RATE // 20
    n = len(wave) // frame
    if n == 0:
        return wave
    frames = wave[: n * frame].reshape(n, frame)
    peak = float(np.abs(frames).max())
    if peak == 0:
        return wave
    levels = np.sort((frames.astype(np.float64) ** 2).mean(axis=1))
    loud = 10 * np.log10(max(float(levels[int(len(levels) * 0.95)]), 1e-10))
    gain = min(10 ** (min(MAX_GAIN_DB, TARGET_DB - loud) / 20), 0.99 / peak)
    return (wave * gain).astype(np.float32) if gain > 1.05 else wave


def _cuda_dlls() -> None:
    """On Windows, let sherpa-onnx's onnxruntime find the CUDA 12 libraries that pip put in
    site-packages/nvidia/*/bin (install.ps1 installs them)."""
    if os.name != "nt":
        return
    import site

    for base in site.getsitepackages():
        root = Path(base) / "nvidia"
        if not root.is_dir():
            continue
        for bin_dir in sorted(root.glob("*/bin")):
            os.add_dll_directory(str(bin_dir))
            os.environ["PATH"] = f"{bin_dir}{os.pathsep}{os.environ.get('PATH', '')}"


_dlls_ready = False


def _sherpa():
    global _dlls_ready
    if not _dlls_ready:
        _cuda_dlls()
        _dlls_ready = True
    import sherpa_onnx

    return sherpa_onnx


class Silero:
    """Where someone talks: pieces of at most 20 seconds, as Resonant cuts them."""

    def __init__(self, models_dir: Path):
        self.models_dir = models_dir
        self.file: Path | None = None

    def pieces(self, wave: np.ndarray) -> list[tuple[int, np.ndarray]]:
        so = _sherpa()
        if self.file is None:
            self.file = ensure_file(self.models_dir, VAD["file"], f"{RELEASES}/asr-models/{VAD['file']}", VAD["sha256"])
        config = so.VadModelConfig()
        config.silero_vad.model = str(self.file)
        config.silero_vad.threshold = 0.5
        config.silero_vad.min_speech_duration = 0.25
        config.silero_vad.min_silence_duration = 0.5
        config.silero_vad.max_speech_duration = MAX_PIECE_SECONDS
        config.silero_vad.window_size = VAD_WINDOW
        config.sample_rate = SAMPLE_RATE
        config.num_threads = 1
        config.provider = "cpu"
        vad = so.VoiceActivityDetector(config, buffer_size_in_seconds=MAX_PIECE_SECONDS * 3)
        out: list[tuple[int, np.ndarray]] = []

        def drain():
            while not vad.empty():
                s = vad.front
                out.append((int(s.start), np.array(s.samples, dtype=np.float32)))
                vad.pop()

        for i in range(0, len(wave), VAD_WINDOW):
            vad.accept_waveform(wave[i : i + VAD_WINDOW])
            drain()
        vad.flush()
        drain()
        return out


class CedSounds(VoiceModel):
    """CED, run on the card with sherpa-onnx: AudioSet's sound names, with scores."""

    job = "sounds"
    pinned = True

    def __init__(self, models_dir: Path, size: str = "base", provider: str = "cuda"):
        super().__init__()
        spec = CED[size]
        self.spec = spec
        self.id = f"ced-{size}"
        self.label = spec["label"]
        self.size_mb = spec["size_mb"]
        self.provider = provider
        self.on_processor = provider == "cpu"
        self.dir = models_dir / self.id
        self.net = None
        self.names: list[str] = []

    def _load(self) -> None:
        so = _sherpa()
        ensure_unpacked(
            self.dir,
            f"{RELEASES}/audio-tagging-models/{self.spec['archive']}.tar.bz2",
            self.spec["sha256"],
            self.spec["archive"],
            [self.spec["onnx"], "class_labels_indices.csv"],
        )
        with open(self.dir / "class_labels_indices.csv", encoding="utf-8") as f:
            rows = list(csv.reader(f))[1:]
        self.names = [r[2] for r in sorted(rows, key=lambda r: int(r[0]))]
        config = so.AudioTaggingConfig(
            model=so.AudioTaggingModelConfig(ced=str(self.dir / self.spec["onnx"]), num_threads=2, provider=self.provider),
            labels=str(self.dir / "class_labels_indices.csv"),
            top_k=len(self.names),
        )
        self.net = so.AudioTagging(config)

    def _park(self) -> None:
        self._unload()

    def _unload(self) -> None:
        self.net = None
        gc.collect()

    def run(self, wave: np.ndarray, **opts: Any) -> dict[str, Any]:
        rows = []
        if len(wave) >= SAMPLE_RATE // 10:
            even = even_out(wave)
            w, h = int(SOUND_WINDOW * SAMPLE_RATE), int(SOUND_HOP * SAMPLE_RATE)
            i = 0
            while i == 0 or i + w // 2 <= len(even):
                s = self.net.create_stream()
                s.accept_waveform(sample_rate=SAMPLE_RATE, waveform=even[i : i + w])
                found = self.net.compute(s, len(self.names))
                scores = [{"label": e.name, "score": round(float(e.prob), 4)} for e in found if e.prob >= 0.01]
                rows.append({"at": round(i / SAMPLE_RATE, 2), "scores": scores})
                i += h
        return {"model": self.label, "window": SOUND_WINDOW, "hop": SOUND_HOP, "rows": rows}


class CohereWords(VoiceModel):
    """Cohere Transcribe 2 on the card, hearing the pieces Silero cut, in one batch."""

    job = "words"
    pinned = True

    def __init__(self, models_dir: Path, which: str = "cohere", device: str = "cuda", mode: str = "verbatim"):
        super().__init__()
        spec = COHERE[which]
        self.spec = spec
        self.id = which
        self.label = spec["label"]
        self.size_mb = spec["size_mb"]
        self.device = device
        self.on_processor = device == "cpu"
        self.mode = mode
        self.models_dir = models_dir
        self.silero = Silero(models_dir)
        self.model = None
        self.processor = None

    def _load(self) -> None:
        os.environ.setdefault("USE_HUB_KERNELS", "NO")
        import torch
        from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor

        if self.model is None:
            path = hf_snapshot(self.spec["repo"], self.models_dir)
            self.processor = AutoProcessor.from_pretrained(path)
            self.model = AutoModelForSpeechSeq2Seq.from_pretrained(path, torch_dtype=torch.bfloat16)
            self.model.eval()
        self.model.to(self.device)
        # The first call is slow (it sets up the card's kernels): pay it now, not on a voice note.
        self._transcribe([np.zeros(SAMPLE_RATE, dtype=np.float32)], "en")

    def _park(self) -> None:
        import torch

        self.model.to("cpu")
        torch.cuda.empty_cache()

    def _unload(self) -> None:
        import torch

        self.model = None
        self.processor = None
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()

    def _transcribe(self, clips: list[np.ndarray], language: str | None) -> list[str]:
        import torch

        inputs = self.processor.apply_transcription_request(list(clips), language=language, transcript_mode=self.mode)
        inputs = inputs.to(self.model.device, dtype=self.model.dtype)
        with torch.inference_mode():
            out = self.model.generate(**inputs)
        texts = self.processor.decode(out, skip_special_tokens=True, audio_chunk_index=inputs["audio_chunk_index"])
        return [t.strip() for t in (texts if isinstance(texts, list) else [texts])]

    def run(self, wave: np.ndarray, **opts: Any) -> dict[str, Any]:
        lang = (opts.get("language") or "").lower() or None
        if lang and lang not in COHERE_LANGUAGES:
            lang = None
        pieces = self.silero.pieces(wave)
        segments: list[dict[str, Any]] = []
        spans = [{"start": round(s / SAMPLE_RATE, 2), "end": round((s + len(p)) / SAMPLE_RATE, 2)} for s, p in pieces]
        if pieces:
            # Short pieces are hard to tell the language of: say English unless told otherwise.
            clips = [p for _, p in pieces]
            texts: list[str] = []
            for i in range(0, len(clips), BATCH):
                texts += self._transcribe(clips[i : i + BATCH], lang or "en")
            for (start, piece), text in zip(pieces, texts):
                if not text or NOT_WORDS.match(text):
                    continue
                at = round(start / SAMPLE_RATE, 1)
                segments.append({"start": at, "end": round(at + len(piece) / SAMPLE_RATE, 1), "text": text})
        return {
            "text": " ".join(s["text"] for s in segments),
            "language": lang or "en",
            "segments": segments,
            "spans": spans,
            "model": self.label,
        }
