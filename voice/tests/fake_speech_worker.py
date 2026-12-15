"""Stands in for speech_worker.py: same protocol, no model. Speaks a hum, 0.05 s per character."""
import json
import sys

import numpy as np

out = sys.stdout.buffer
inp = sys.stdin.buffer
out.write(json.dumps({"ready": True}).encode() + b"\n")
out.flush()
where = "card"
while True:
    line = inp.readline()
    if not line:
        break
    job = json.loads(line)
    if job.get("cmd") in ("park", "wake"):
        where = "cpu" if job["cmd"] == "park" else "card"
        out.write(json.dumps({"id": job["id"], "ok": True, "where": where}).encode() + b"\n")
    elif job["text"] == "fail":
        out.write(json.dumps({"id": job["id"], "error": "RuntimeError: no"}).encode() + b"\n")
    else:
        assert open(job["ref_audio"], "rb").read(4) == b"RIFF" and job["ref_text"]
        n = int(len(job["text"]) * 0.05 * 24000)
        wave = (0.2 * np.sin(np.arange(n) * 0.05)).astype(np.float32)
        out.write(json.dumps({"id": job["id"], "samples": n, "rate": 24000}).encode() + b"\n" + wave.tobytes())
    out.flush()
