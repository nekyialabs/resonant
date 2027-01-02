"""Who may use this voice server: one key per machine, handed over by a one-time link.

On the page, "Connect a machine" makes a connect link (10 minutes, one use). The other
machine (Resonant's Settings > Hearing > Keys > Voice server) trades the link for a key with
POST /v1/connect. The key (rvk_...) is shown only to that machine; this file keeps a
SHA-256 of it, so a copy of keys.json opens nothing. Revoke removes the key at once.

Rotation: a key older than the rotation age (90 days unless changed on the page), or one
the page asked to rotate, is flagged in that machine's health check ("rotate": true). The
machine asks for a new key (POST /v1/rotate) and keeps it. Until the new key is first used,
the old one still works, so a new key lost on the way locks nobody out: the machine just
asks again.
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
DAY = 24 * 60 * 60
#: Rotation ages the page offers, in days (0: never).
ROTATE_CHOICES = (0, 30, 90, 180, 365)
ROTATE_DEFAULT = 90


def _hash(secret: str) -> str:
    return hashlib.sha256(secret.encode("utf-8")).hexdigest()


@dataclass
class Key:
    id: str
    name: str
    hash: str
    created_at: float
    last_used_at: float | None = None
    #: When the key in use was made (the first, or the last rotation).
    rotated_at: float | None = None
    #: The page asked for a new key; cleared once the machine takes one.
    rotate_asked_at: float | None = None
    #: A new key handed over but not used yet: the old one works until it is.
    next_hash: str | None = None

    def key_made_at(self) -> float:
        return self.rotated_at or self.created_at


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
        self.rotate_days = ROTATE_DEFAULT
        #: Told when a machine first uses its new key (the rotation is done).
        self.on_rotated = None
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
        known = set(Key.__dataclass_fields__)
        self._keys = [Key(**{f: v for f, v in k.items() if f in known}) for k in raw.get("keys", [])]
        self._links = [Link(**l) for l in raw.get("links", [])]
        days = raw.get("rotate_days", ROTATE_DEFAULT)
        self.rotate_days = days if days in ROTATE_CHOICES else ROTATE_DEFAULT

    def _save(self) -> None:
        self.file.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.file.with_suffix(".tmp")
        body = {"keys": [asdict(k) for k in self._keys], "links": [asdict(l) for l in self._links],
                "rotate_days": self.rotate_days}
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
        promoted = None
        with self._lock:
            self._load()
            key = next((k for k in self._keys if secrets.compare_digest(k.hash, h)), None)
            if not key:
                key = next((k for k in self._keys if k.next_hash and secrets.compare_digest(k.next_hash, h)), None)
                if key:
                    # The new key's first use: it takes over, and the old one stops working.
                    key.hash, key.next_hash = key.next_hash, None
                    key.rotated_at = self.now()
                    key.rotate_asked_at = None
                    key.last_used_at = self.now()
                    self._save()
                    promoted = key
            if key and not promoted:
                # Write the "last used" time at most once a minute per key, and always the
                # first time, so a key that has been used never reads "never".
                if key.last_used_at is None or self.now() - key.last_used_at > 60:
                    key.last_used_at = self.now()
                    self._save()
                else:
                    key.last_used_at = self.now()
        if promoted and self.on_rotated:
            try:
                self.on_rotated(promoted)
            except Exception:
                pass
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

    def get(self, key_id: str) -> Key | None:
        with self._lock:
            self._load()
            return next((k for k in self._keys if k.id == key_id), None)

    def rename(self, key_id: str, name: str) -> bool:
        name = " ".join(name.split())[:60]
        if not name:
            return False
        with self._lock:
            self._load()
            key = next((k for k in self._keys if k.id == key_id), None)
            if not key:
                return False
            key.name = name
            self._save()
            return True

    def set_rotate_days(self, days: int) -> None:
        if days not in ROTATE_CHOICES:
            raise ValueError(f"rotation is one of {', '.join(map(str, ROTATE_CHOICES))} days (0: never)")
        with self._lock:
            self._load()
            self.rotate_days = days
            self._save()

    def ask_rotate(self, key_id: str) -> bool:
        """The page's Rotate: the machine is told on its next health check."""
        with self._lock:
            self._load()
            key = next((k for k in self._keys if k.id == key_id), None)
            if not key:
                return False
            key.rotate_asked_at = self.now()
            self._save()
            return True

    def should_rotate(self, key: Key) -> bool:
        if key.rotate_asked_at:
            return True
        return bool(self.rotate_days) and self.now() - key.key_made_at() > self.rotate_days * DAY

    def rotation_due(self, key: Key) -> float | None:
        """When the key is next due a new one by age (None: never)."""
        return key.key_made_at() + self.rotate_days * DAY if self.rotate_days else None

    def rotate(self, key: Key) -> str:
        """A new key for this machine. The old one works until the new one is first used."""
        secret = KEY_PREFIX + secrets.token_urlsafe(32)
        with self._lock:
            self._load()
            mine = next((k for k in self._keys if k.id == key.id), None)
            if not mine:
                raise LookupError("this key was revoked")
            mine.next_hash = _hash(secret)
            self._save()
        return secret
