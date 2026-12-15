from __future__ import annotations

import numpy as np
import pytest
from fastapi.testclient import TestClient

from resonant_voice.api import create_api
from resonant_voice.audio import SAMPLE_RATE, to_wav
from resonant_voice.config import Config
from resonant_voice.page import create_page
from resonant_voice.server import Parts
from resonant_voice.models import stand_ins


@pytest.fixture
def parts(tmp_path):
    config = Config(data_dir=tmp_path, public_url="https://pc.example.ts.net:8443", name="pc", memory_mb=4000)
    return Parts(config, stand_ins())


@pytest.fixture
def api(parts):
    with TestClient(create_api(parts.config, parts.keys, parts.keeper, parts.queue, parts.voices,
                               activity=parts.activity, card=parts.card)) as c:
        yield c


@pytest.fixture
def page(parts):
    page = create_page(parts.config, parts.keys, parts.keeper, queue=parts.queue, voices=parts.voices,
                       activity=parts.activity, logs=parts.logs, card=parts.card, watch=parts.watch, started=parts.started)
    with TestClient(page, base_url="http://localhost:7871") as c:
        yield c


@pytest.fixture
def key(parts):
    code, _ = parts.keys.make_link_code("VPS")
    _, secret = parts.keys.trade(code)
    return {"Authorization": f"Bearer {secret}"}


def tone_wave(seconds: float = 3.0, gap: tuple[float, float] | None = (1.0, 2.0)) -> np.ndarray:
    t = np.arange(int(seconds * SAMPLE_RATE)) / SAMPLE_RATE
    wave = 0.2 * np.sin(2 * np.pi * 220 * t).astype(np.float32)
    if gap:
        wave[int(gap[0] * SAMPLE_RATE) : int(gap[1] * SAMPLE_RATE)] = 0
    return wave


@pytest.fixture
def wav():
    return to_wav(tone_wave())
