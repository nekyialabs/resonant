"""Stands in for tone_worker.py: same protocol, no model."""
import json
import sys

out = sys.stdout
inp = sys.stdin.buffer
out.write(json.dumps({"ready": True}) + "\n")
out.flush()
while True:
    line = inp.readline()
    if not line:
        break
    job = json.loads(line)
    raw = inp.read(int(job["samples"]) * 4)
    if job["samples"] == 0:
        out.write(json.dumps({"id": job["id"], "error": "nothing to hear"}) + "\n")
    else:
        text = f"Her voice is soft and she speaks slowly over {len(raw) // 4} samples. She sounds middle-aged with a reserved personality. The pace is even. The pitch is low. It ends quietly."
        out.write(json.dumps({"id": job["id"], "description": text}) + "\n")
    out.flush()
