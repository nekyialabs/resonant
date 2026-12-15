import logging

from resonant_voice.watch import Activity, CardWatch, LogRing, attach_log


def test_activity_outlives_a_restart_and_stays_small(tmp_path):
    f = tmp_path / "activity.jsonl"
    a = Activity(f, keep=10)
    for n in range(25):
        a.request("VPS", "k1", "listen", 100 + n, 200, audio_s=1.0)
    assert len(a.items(limit=100)) == 10 and a.items()[0]["ms"] == 124
    assert len(f.read_text().splitlines()) <= 20, "the file is cut back as it grows"
    b = Activity(f, keep=10)
    assert [i["ms"] for i in b.items(limit=3)] == [124, 123, 122]
    after = b.items()[1]["id"]
    assert [i["ms"] for i in b.items(after=after)] == [124]


def test_summary_keeps_kinds_apart(tmp_path):
    a = Activity(None, now=lambda: 10_000.0)
    a.request("VPS", "k1", "listen", 4000, 200)
    a.request("VPS", "k1", "listen", 2000, 200)
    a.request("VPS", "k1", "listen", 5, 503, "paused")
    a.request("Laptop", "k2", "speech", 30000, 200)
    a.event("paused")
    s = a.summary()
    assert s["total"]["requests"] == 4 and s["total"]["problems"] == 1
    assert s["total"]["by_what"]["listen"] == {"n": 3, "ok": 2, "problems": 1, "avg_ms": 3000}
    assert s["machines"]["k2"]["by_what"]["speech"]["avg_ms"] == 30000


def test_log_ring_keeps_the_last_lines():
    ring = LogRing(keep=3)
    attach_log(ring, "rv-test")
    log = logging.getLogger("rv-test")
    log.setLevel(logging.INFO)
    for n in range(5):
        log.info("line %d", n)
    log.warning("careful")
    lines = ring.lines()
    assert [l["msg"] for l in lines] == ["line 3", "line 4", "careful"] and lines[-1]["level"] == "warning"
    assert [l["msg"] for l in ring.lines(after=lines[1]["id"])] == ["careful"]
    log.removeHandler(ring)


def test_card_watch_keeps_an_hour():
    w = CardWatch(lambda: {"name": "card", "total_mb": 16000, "used_mb": 9000}, keep=2)
    for _ in range(3):
        w.sample(8000)
    assert len(w.points()) == 2 and w.points()[0][1:] == [9000, 8000]
    CardWatch(lambda: None).sample(0)  # no card: nothing kept, nothing breaks
