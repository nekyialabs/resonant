"""Settings, from the environment (or a .env file beside the program).

RESONANT_VOICE_DATA       where keys and models live (default: ./data)
RESONANT_VOICE_PORT       the API, for other machines (default 7870, this machine only;
                          Tailscale serve publishes it to the tailnet)
RESONANT_VOICE_PAGE_PORT  the page on this machine (default 7871, never published)
RESONANT_VOICE_URL        the address other machines use, put in connect links
                          (default: this machine's Tailscale name, port 8443)
RESONANT_VOICE_MEMORY_MB  the most graphics memory the models may use together (default 13000)
RESONANT_VOICE_NAME       how this machine names itself to clients (default: its host name)

The models (server.py): RESONANT_VOICE_WORDS, RESONANT_VOICE_SOUNDS, RESONANT_VOICE_TONE,
RESONANT_VOICE_TONE_PYTHON, RESONANT_VOICE_MOSS_CODE, RESONANT_VOICE_DEVICE.
"""

from __future__ import annotations

import json
import os
import socket
import subprocess
from dataclasses import dataclass, field
from pathlib import Path


def _read_env_file(path: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    if not path.is_file():
        return out
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        out[k.strip()] = v.strip().strip('"').strip("'")
    return out


def tailscale_name() -> str | None:
    """This machine's Tailscale HTTPS name, if Tailscale is up."""
    try:
        out = subprocess.run(
            ["tailscale", "status", "--json"], capture_output=True, text=True, timeout=5, check=True
        ).stdout
        name = (json.loads(out).get("Self") or {}).get("DNSName")
        return name.rstrip(".") if name else None
    except Exception:
        return None


@dataclass
class Config:
    data_dir: Path = field(default_factory=lambda: Path("data"))
    host: str = "127.0.0.1"
    port: int = 7870
    page_port: int = 7871
    public_url: str | None = None
    memory_mb: int = 13000
    name: str = field(default_factory=socket.gethostname)
    #: Every setting read (environment over .env), for the model choices in server.py.
    env: dict[str, str] = field(default_factory=dict)

    @classmethod
    def load(cls, env: dict[str, str] | None = None, env_file: Path | None = Path(".env")) -> "Config":
        e = {**(_read_env_file(env_file) if env_file else {}), **(env if env is not None else os.environ)}
        c = cls()
        c.env = dict(e)
        if e.get("RESONANT_VOICE_DATA"):
            c.data_dir = Path(e["RESONANT_VOICE_DATA"])
        if e.get("RESONANT_VOICE_PORT"):
            c.port = int(e["RESONANT_VOICE_PORT"])
        if e.get("RESONANT_VOICE_PAGE_PORT"):
            c.page_port = int(e["RESONANT_VOICE_PAGE_PORT"])
        if e.get("RESONANT_VOICE_URL"):
            c.public_url = e["RESONANT_VOICE_URL"].rstrip("/")
        if e.get("RESONANT_VOICE_MEMORY_MB"):
            c.memory_mb = int(e["RESONANT_VOICE_MEMORY_MB"])
        if e.get("RESONANT_VOICE_NAME"):
            c.name = e["RESONANT_VOICE_NAME"]
        return c

    def address(self) -> str:
        """Where other machines reach the API."""
        if self.public_url:
            return self.public_url
        ts = tailscale_name()
        if ts:
            return f"https://{ts}:8443"
        return f"http://{self.name}:{self.port}"
