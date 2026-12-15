import io
import sys
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from resonant_voice.speech import MAX_CHARS, QwenVoice, Voices, join, pieces

HERE = Path(__file__).parent


def make_clip(path: Path, seconds: float = 12.0, rate: int = 24000) -> Path:
    t = np.arange(int(seconds * rate)) / rate
    sf.write(str(path), (0.2 * np.sin(2 * np.pi * 150 * t)).astype(np.float32), rate)
    return path


@pytest.fixture
def voices(parts, tmp_path):
    v = parts.voices
    v.add("calm", make_clip(tmp_path / "calm.wav"), "Once upon a time, there was a small fox.", "Calm")
    return v


def test_pieces_keep_whole_sentences():
    text = "Hello there. " * 40
    got = pieces(text, limit=100)
    assert all(len(p) <= 100 for p in got) and all(p.endswith(".") for p in got)
    assert " ".join(got) == text.strip()
    assert pieces("One. Two? Three!") == ["One. Two? Three!"]
    assert pieces("A short line.\n\nAnother paragraph", limit=20) == ["A short line.", "Another paragraph."]


def test_pieces_cut_a_very_long_sentence_at_commas_then_words():
    long = ", ".join(["the fox ran over the hill"] * 30) + "."
    got = pieces(long, limit=120)
    assert all(len(p) <= 120 for p in got) and len(got) > 3
    assert " ".join(got).replace("  ", " ") == long


def test_pieces_drop_markdown_and_links():
    got = pieces("**Bold** and _soft_. See [the page](https://example.com) or https://x.y/z.\n\n```\ncode\n```\n- a list item")
    assert " ".join(got) == "Bold and soft. See the page or. a list item."
    assert pieces('Dr. Smith said "yes." Then we left!') == ['Dr. Smith said "yes." Then we left!']
    assert pieces("# A heading\nSome words\n\n1. first\n2. second") == ["A heading. Some words. first. second."]
    assert pieces("...") == [] and pieces("   ") == []


def test_join_trims_and_pauses():
    rate = 1000
    a = np.concatenate([np.zeros(500), np.ones(100) * 0.5, np.zeros(500)]).astype(np.float32)
    got = join([a, a], rate, pause=0.2)
    assert len(got) == (100 + 2 * 50) * 2 + 200


def test_voices_on_disk(tmp_path):
    v = Voices(tmp_path / "voices")
    assert v.all() == [] and v.default_id() is None
    with pytest.raises(Exception) as e:
        v.get("default")
    assert e.value.code == "no_voice"
    v.add("river", make_clip(tmp_path / "a.wav", rate=44100), "Exact words.", "River")
    v.add("other", make_clip(tmp_path / "b.wav"), "More words.")
    assert [x.id for x in v.all()] == ["other", "river"] and v.default_id() == "other"
    v.set_default("river")
    assert v.get("default").id == "river" and v.get(None).label == "River"
    assert (tmp_path / "voices" / "river" / "reference.txt").read_text().strip() == "Exact words."
    for bad in ("nobody", "../keys"):
        with pytest.raises(Exception) as e:
            v.get(bad)
        assert e.value.code == "unknown_voice"
    with pytest.raises(ValueError, match="10-30 s"):
        v.add("short", make_clip(tmp_path / "c.wav", seconds=1), "Hi.")
    with pytest.raises(ValueError):
        v.add("Bad Name", make_clip(tmp_path / "d.wav"), "Hi.")


def test_speech_endpoint(api, key, voices, parts):
    r = api.post("/v1/audio/speech", json={"input": "Hello there. How are you today?"}, headers=key)
    assert r.status_code == 200 and r.headers["content-type"] == "audio/mpeg"
    assert r.headers["x-voice"] == "calm" and 2.0 < float(r.headers["x-audio-seconds"]) < 4.0
    wave, rate = sf.read(io.BytesIO(r.content))
    assert rate == 24000 and len(wave) > rate
    w = api.post("/v1/audio/speech", json={"input": "Hi.", "voice": "calm", "response_format": "wav"}, headers=key)
    assert w.status_code == 200 and w.content[:4] == b"RIFF"
    said = parts.keeper.for_job("voice").said
    assert said[-1] == ("Hi.", "calm")


def test_long_text_is_spoken_piece_by_piece(api, key, voices, parts):
    text = "This is one sentence of a longer reply. " * 20
    r = api.post("/v1/audio/speech", json={"input": text}, headers=key)
    assert r.status_code == 200
    said = parts.keeper.for_job("voice").said
    assert len(said) >= 3 and " ".join(s for s, _ in said) == text.strip()


def test_speech_refusals(api, key, parts, tmp_path):
    def code(body, status):
        r = api.post("/v1/audio/speech", json=body, headers=key)
        assert r.status_code == status, r.text
        return r.json()["error"]["code"]

    assert code({"input": "Hello."}, 503) == "no_voice"
    parts.voices.add("calm", make_clip(tmp_path / "c.wav"), "Words.")
    assert code({"input": "  "}, 400) == "no_text"
    assert code({"input": "x" * (MAX_CHARS + 1)}, 413) == "too_long"
    assert code({"input": "Hello.", "response_format": "opus"}, 400) == "bad_format"
    assert code({"input": "Hello.", "voice": "nobody"}, 404) == "unknown_voice"
    parts.keeper.pause()
    assert code({"input": "Hello."}, 503) == "paused"
    parts.keeper.resume()
    parts.keeper.models = [m for m in parts.keeper.models if m.job != "voice"]
    assert code({"input": "Hello."}, 503) == "no_model"
    assert api.post("/v1/audio/speech", json={"input": "Hello."}).status_code == 401


def test_voices_endpoint(api, key, voices):
    assert api.get("/v1/voices", headers=key).json() == {"voices": [{"id": "calm", "label": "Calm"}], "default": "calm"}
    assert api.get("/v1/voices").status_code == 401


def test_speech_helper_round_trip(tmp_path, voices):
    m = QwenVoice(sys.executable, tmp_path, tmp_path, worker=HERE / "fake_speech_worker.py")
    m.load()
    try:
        assert m.where == "card"
        wave, rate = m.speak("Hello there.", voices.get("calm"))
        assert rate == 24000 and len(wave) == int(12 * 0.05 * 24000)
        m.park()
        assert m.where == "parked" and m.proc.poll() is None, "parked, not stopped"
        m.load()
        assert m.where == "card"
        with pytest.raises(RuntimeError, match="no"):
            m.speak("fail", voices.get("calm"))
        assert len(m.speak("Still here.", voices.get("calm"))[0]) > 0
    finally:
        m.unload()
    assert m.where == "off" and m.proc is None


def test_speaking_parks_the_tone_model(parts):
    k = parts.keeper
    k.memory_mb = 3800  # words 100 + sounds 50 + tone 3500 fill it
    for job in ("words", "sounds", "tone"):
        k.ready(k.for_job(job))
    k.ready(k.for_job("voice"))
    assert k.for_job("tone").where == "parked" and k.for_job("voice").where == "card"


def test_tone_comes_back_after_speaking(parts, tmp_path):
    import time

    from fastapi.testclient import TestClient

    from resonant_voice.api import create_api

    parts.voices.add("calm", make_clip(tmp_path / "c.wav"), "Words.")
    k = parts.keeper
    k.memory_mb = 3800  # words + sounds + tone fill it
    k.warm()
    assert k.wanted == [k.for_job("tone")]
    app = create_api(parts.config, parts.keys, k, parts.queue, parts.voices, restore_after=0.1)
    code, _ = parts.keys.make_link_code("VPS")
    _, secret = parts.keys.trade(code)
    with TestClient(app) as c:
        r = c.post("/v1/audio/speech", json={"input": "Hello."}, headers={"Authorization": f"Bearer {secret}"})
        assert r.status_code == 200
        for _ in range(50):
            if k.for_job("tone").where == "card":
                break
            time.sleep(0.05)
        assert k.for_job("tone").where == "card" and k.for_job("voice").where == "parked"
