"""Getting a model onto this machine once: from its makers' own release, checked, unpacked.

Nothing is shipped with the server. sherpa-onnx's models (Silero VAD, CED) come from its
GitHub releases, checked against a SHA-256 pinned here. Hugging Face models (Cohere
Transcribe 2, MOSS-Audio) come through huggingface_hub into data/models/hf.
"""

from __future__ import annotations

import hashlib
import os
import shutil
import tarfile
import urllib.request
from pathlib import Path

RELEASES = "https://github.com/k2-fsa/sherpa-onnx/releases/download"


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def download(url: str, to: Path, sha256: str) -> Path:
    to.parent.mkdir(parents=True, exist_ok=True)
    part = to.with_name(to.name + ".part")
    with urllib.request.urlopen(url, timeout=60) as r, open(part, "wb") as f:
        shutil.copyfileobj(r, f, 1 << 20)
    got = _sha256(part)
    if got != sha256:
        part.unlink(missing_ok=True)
        raise RuntimeError(f"{url} didn't match its checksum (got {got[:12]}, expected {sha256[:12]})")
    part.replace(to)
    return to


def ensure_file(dir: Path, name: str, url: str, sha256: str) -> Path:
    path = dir / name
    if not path.is_file():
        download(url, path, sha256)
    return path


def ensure_unpacked(dir: Path, url: str, sha256: str, inside: str, files: list[str]) -> Path:
    """A .tar.bz2 release unpacked into dir, keeping only `files` from its folder `inside`."""
    if all((dir / f).is_file() for f in files):
        return dir
    dir.mkdir(parents=True, exist_ok=True)
    archive = dir / "download.tar.bz2"
    download(url, archive, sha256)
    try:
        with tarfile.open(archive, "r:bz2") as tar:
            for f in files:
                member = tar.getmember(f"{inside}/{f}")
                src = tar.extractfile(member)
                if src is None:
                    raise RuntimeError(f"{f} is missing from {url}")
                with src, open(dir / f, "wb") as out:
                    shutil.copyfileobj(src, out, 1 << 20)
    finally:
        archive.unlink(missing_ok=True)
    return dir


def hf_snapshot(repo: str, models_dir: Path, revision: str | None = None) -> Path:
    """A Hugging Face model, downloaded once into data/models/hf (or RESONANT_VOICE_HF_CACHE).
    If the Hub can't be reached, a copy already here is used, so starting needs no network."""
    from huggingface_hub import snapshot_download

    cache = os.environ.get("RESONANT_VOICE_HF_CACHE") or str(models_dir / "hf")
    try:
        return Path(snapshot_download(repo, revision=revision, cache_dir=cache))
    except Exception:
        try:
            return Path(snapshot_download(repo, revision=revision, cache_dir=cache, local_files_only=True))
        except Exception:
            pass
        raise
