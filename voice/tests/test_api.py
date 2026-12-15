from resonant_voice.audio import to_wav

from .conftest import tone_wave


def test_needs_a_key(api, wav):
    assert api.get("/v1/health").status_code == 401
    r = api.post("/v1/audio/transcriptions", files={"file": ("a.wav", wav)}, headers={"Authorization": "Bearer rvk_wrong"})
    assert r.status_code == 401 and r.json()["error"]["code"] == "invalid_api_key"


def test_connect_with_a_link(api, parts):
    code, _ = parts.keys.make_link_code("VPS")
    r = api.post("/v1/connect", json={"code": code, "name": "Home server"})
    assert r.status_code == 200
    body = r.json()
    assert body["key"].startswith("rvk_") and body["name"] == "Home server" and body["server"] == "pc"
    assert api.get("/v1/health", headers={"Authorization": f"Bearer {body['key']}"}).json()["ok"]
    again = api.post("/v1/connect", json={"code": code, "name": "Laptop"})
    assert again.status_code == 400 and again.json()["error"]["code"] == "bad_link"
    refused = parts.activity.items()[0]
    assert refused["what"] == "link refused" and refused["machine"] == "Laptop" and code not in str(refused)
    assert "Voice server" in api.get(f"/connect/{code}").text


def test_health_and_models(api, key):
    h = api.get("/v1/health", headers=key).json()
    assert h["ok"] and h["jobs"] == ["words", "sounds", "tone", "voice"] and h["memory"]["budget_mb"] == 4000
    ids = [m["id"] for m in api.get("/v1/models", headers=key).json()["data"]]
    assert ids == ["stand-in-words", "stand-in-sounds", "stand-in-tone", "stand-in-voice"]


def test_transcriptions_in_openais_shapes(api, key, wav):
    f = {"file": ("note.wav", wav, "audio/wav")}
    assert api.post("/v1/audio/transcriptions", files=f, headers=key).json() == {"text": "hello hello"}
    assert api.post("/v1/audio/transcriptions", files=f, data={"response_format": "text"}, headers=key).text == "hello hello"
    v = api.post("/v1/audio/transcriptions", files=f, data={"response_format": "verbose_json"}, headers=key).json()
    assert v["duration"] == 3.0 and len(v["segments"]) == 2 and v["segments"][1]["id"] == 1
    assert v["spans"][0]["start"] == 0.0 and v["spans"][1]["start"] == 2.0


def test_listen_gives_every_part(api, key, wav):
    r = api.post("/v1/audio/listen", files={"file": ("n.wav", wav)}, headers=key).json()
    assert r["words"]["text"] == "hello hello"
    assert r["sounds"]["window"] == 2.0 and [row["at"] for row in r["sounds"]["rows"]] == [0.0, 1.0, 2.0]
    assert r["tone"]["description"] and r["errors"] == {} and r["heard_on"] == "pc"
    only = api.post("/v1/audio/listen", files={"file": ("n.wav", wav)}, data={"parts": "words"}, headers=key).json()
    assert "sounds" not in only and only["words"]


def test_one_part_failing_keeps_the_others(api, key, parts, wav):
    parts.keeper.memory_mb = 1000  # no room for the tone model
    r = api.post("/v1/audio/listen", files={"file": ("n.wav", wav)}, headers=key).json()
    assert r["words"] and r["sounds"] and r["tone"] is None and "3500 MB" in r["errors"]["tone"]


def test_paused_and_bad_audio(api, key, parts, wav):
    bad = api.post("/v1/audio/sounds", files={"file": ("n.wav", b"not audio")}, headers=key)
    assert bad.status_code == 400 and bad.json()["error"]["code"] == "bad_audio"
    parts.keeper.pause()
    r = api.post("/v1/audio/listen", files={"file": ("n.wav", wav)}, headers=key)
    assert r.status_code == 503 and r.json()["error"]["code"] == "paused"
    assert api.get("/v1/health", headers=key).json()["paused"]


def test_other_sample_rates(api, key):
    import io

    import numpy as np
    import soundfile as sf

    buf = io.BytesIO()
    t = np.arange(44100) / 44100
    sf.write(buf, np.stack([np.sin(2 * np.pi * 440 * t)] * 2, axis=1) * 0.3, 44100, format="FLAC")
    v = api.post("/v1/audio/transcriptions", files={"file": ("a.flac", buf.getvalue())}, data={"response_format": "verbose_json"}, headers=key).json()
    assert v["duration"] == 1.0 and v["text"] == "hello"


def test_a_machine_can_give_its_key_back(api, key):
    assert api.post("/v1/disconnect", headers=key).json() == {"ok": True}
    assert api.get("/v1/health", headers=key).status_code == 401


def test_card_reading_never_holds_up_a_request():
    import threading
    import time

    from resonant_voice.api import CardCache

    gate = threading.Event()

    def slow():
        gate.wait(5)
        return {"name": "Card", "total_mb": 16000, "used_mb": 2000}

    cache = CardCache(read=slow)
    started = time.monotonic()
    assert cache.get() is None  # nothing yet, and no waiting for it
    assert cache.get() is None
    assert time.monotonic() - started < 0.5
    gate.set()
    for _ in range(50):
        if cache.value:
            break
        time.sleep(0.02)
    assert cache.get()["used_mb"] == 2000


def test_rotate_a_key_through_the_api(api, parts, key):
    me = parts.keys.keys()[0]
    assert api.get("/v1/health", headers=key).json()["rotate"] is False
    parts.keys.ask_rotate(me.id)
    assert api.get("/v1/health", headers=key).json()["rotate"] is True
    new = api.post("/v1/rotate", headers=key).json()["key"]
    fresh = {"Authorization": f"Bearer {new}"}
    assert api.get("/v1/health", headers=fresh).json()["rotate"] is False
    assert api.get("/v1/health", headers=key).status_code == 401, "the old key is retired"
    assert [i["what"] for i in parts.activity.items() if i["kind"] == "event"][:2] == ["refused", "key rotated"]


def test_requests_are_noted_for_the_page_without_what_was_said(api, parts, key, wav, tmp_path):
    from .test_speech import make_clip

    parts.voices.add("calm", make_clip(tmp_path / "c.wav"), "Words.")
    assert api.post("/v1/audio/listen", files={"file": ("n.wav", wav)}, headers=key).status_code == 200
    r = api.post("/v1/audio/speech", json={"input": "A private line to say."}, headers=key)
    assert r.status_code == 200
    api.get("/v1/health", headers={"Authorization": "Bearer rvk_wrong"})
    parts.keeper.pause()
    assert api.post("/v1/audio/listen", files={"file": ("n.wav", wav)}, headers=key).status_code == 503
    items = parts.activity.items()
    paused, refused, spoke, heard = items[0], items[1], items[2], items[3]
    assert heard["what"] == "listen" and heard["machine"] == "VPS" and heard["status"] == 200 and heard["audio_s"] == 3.0
    assert spoke["what"] == "speech" and spoke["chars"] == 22 and spoke["audio_s"] > 0
    assert refused["kind"] == "event" and refused["what"] == "refused" and refused["why"] == "unknown key"
    assert paused["status"] == 503 and paused["code"] == "paused"
    stored = (parts.config.data_dir / "activity.jsonl").read_text()
    assert "private line" not in stored and "hello" not in stored
    day = parts.activity.summary()["total"]
    assert day["requests"] == 3 and day["problems"] == 1 and day["by_what"]["listen"]["n"] == 2
