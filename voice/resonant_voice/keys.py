"""Who may use this voice server: one key per machine, handed over by a one-time link.

On the page, "Connect a machine" makes a connect link (10 minutes, one use). The other
machine (Resonant's Settings > Hearing > Voice server) trades the link for a key with
POST /v1/connect. The key (rvk_...) is shown only to that machine; this file keeps a
SHA-256 of it, so a copy of keys.json opens nothing. Disconnect removes the key at once.
"""

from __future__ import annotations

import hashlib
import json
import os
import secrets
import threading
import time
from dataclasses import asdict, dataclass
from pathlib import Path

KEY_PREFIX = "rvk_"
LINK_MINUTES = 10


def _hash(secret: str) -> str:
    return hashlib.sha256(secret.encode("utf-8")).hexdigest()


@dataclass
class Key:
    id: str
    name: str
    hash: str
    created_at: float
    last_used_at: float | None = None


@dataclass
class Link:
    hash: str
    name: str
    expires_at: float


class KeyStore:
    def __init__(self, file: Path, now=time.time):
        self.file = file
        self.now = now
        self._lock = threading.Lock()
        self._keys: list[Key] = []
        self._links: list[Link] = []
        self._seen: str | None = None
        self._load()

    def _load(self) -> None:
        """Read the file, if it changed since last read (the command line may have written it).

        Compared by content, not modification time: Windows can give two quick writes the same time.
        """
        try:
            text = self.file.read_text(encoding="utf-8")
        except FileNotFoundError:
            return
        if text == self._seen:
            return
        self._seen = text
        raw = json.loads(text)
        self._keys = [Key(**k) for k in raw.get("keys", [])]
        self._links = [Link(**l) for l in raw.get("links", [])]

    def _save(self) -> None:
        self.file.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.file.with_suffix(".tmp")
        body = {"keys": [asdict(k) for k in self._keys], "links": [asdict(l) for l in self._links]}
        text = json.dumps(body, indent=2)
        tmp.write_text(text, encoding="utf-8")
        os.replace(tmp, self.file)
        self._seen = text

    def make_link_code(self, name: str) -> tuple[str, float]:
        """A one-time code for a connect link, and when it stops working."""
        name = " ".join(name.split())[:60] or "A machine"
        code = secrets.token_urlsafe(24)
        expires = self.now() + LINK_MINUTES * 60
        with self._lock:
            self._load()
            self._links = [l for l in self._links if l.expires_at > self.now()]
            self._links.append(Link(hash=_hash(code), name=name, expires_at=expires))
            self._save()
        return code, expires

    def trade(self, code: str, name: str | None = None) -> tuple[Key, str] | None:
        """Trade a link's code for a new key. None if the code is unknown, used or too old."""
        h = _hash(code or "")
        with self._lock:
            self._load()
            link = next((l for l in self._links if secrets.compare_digest(l.hash, h)), None)
            self._links = [l for l in self._links if l is not link and l.expires_at > self.now()]
            if not link or link.expires_at <= self.now():
                self._save()
                return None
            secret = KEY_PREFIX + secrets.token_urlsafe(32)
            label = " ".join((name or "").split())[:60] or link.name
            key = Key(id=secrets.token_hex(4), name=label, hash=_hash(secret), created_at=self.now())
            self._keys.append(key)
            self._save()
            return key, secret

    def check(self, secret: str | None) -> Key | None:
        """The key this secret belongs to, or None. Notes when it was used."""
        if not secret or not secret.startswith(KEY_PREFIX):
            return None
        h = _hash(secret)
        with self._lock:
            self._load()
            key = next((k for k in self._keys if secrets.compare_digest(k.hash, h)), None)
            if key:
                # Write the "last used" time at most once a minute per key, and always the
                # first time, so a key that has been used never reads "never".
                if key.last_used_at is None or self.now() - key.last_used_at > 60:
                    key.last_used_at = self.now()
                    self._save()
                else:
                    key.last_used_at = self.now()
            return key

    def keys(self) -> list[Key]:
        with self._lock:
            self._load()
            return list(self._keys)

    def revoke(self, key_id_or_name: str) -> bool:
        with self._lock:
            self._load()
            before = len(self._keys)
            self._keys = [k for k in self._keys if k.id != key_id_or_name and k.name != key_id_or_name]
            if len(self._keys) == before:
                return False
            self._save()
            return True
