"""The speech helper: Qwen3-TTS, in its own Python.

qwen-tts needs transformers 4.57.3, older than the server's (5.x), so it runs in its own
virtual environment as a child of the server (speech.py), and talks over stdin and stdout.
This file uses only the standard library, numpy, torch and qwen-tts.

  in:  {"id": 1, "text": "...", "ref_audio": "path.wav", "ref_text": "...", "language": "English"}
  out: {"id": 1, "samples": N, "rate": 24000}, then N float32 samples
  in:  {"id": 2, "cmd": "park"}  the model moves to ordinary memory, the card is freed
  in:  {"id": 3, "cmd": "wake"}  back onto the card
  out: {"id": 2, "ok": true}, or {"id": 1, "error": "..."} for anything that went wrong
  first line out: {"ready": true} once the model is loaded and warmed up
"""

from __future__ import annotations

import argparse
import json
import os
import sys


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--weights", required=True, help="the Qwen3-TTS-12Hz-1.7B-Base folder")
    p.add_argument("--device", default="cuda")
    args = p.parse_args()

    # Keep stdout for answers only: anything the libraries print goes to stderr.
    out = os.fdopen(os.dup(sys.stdout.fileno()), "wb", buffering=0)
    sys.stdout = sys.stderr
    inp = sys.stdin.buffer
    # A local folder never needs the network (the tokenizer check only asks the Hub for names).
    os.environ.setdefault("HF_HUB_OFFLINE", "1")

    import numpy as np
    import torch
    from qwen_tts import Qwen3TTSModel

    device = "cuda:0" if args.device == "cuda" else "cpu"
    dtype = torch.bfloat16 if device.startswith("cuda") else torch.float32
    tts = Qwen3TTSModel.from_pretrained(args.weights, device_map=device, dtype=dtype)
    prompts: dict[tuple, object] = {}

    def send(obj: dict, data: bytes = b"") -> None:
        out.write(json.dumps(obj).encode() + b"\n" + data)

    def move(to: str) -> None:
        tts.model.to(to)
        tts.device = torch.device(to)
        st = tts.model.speech_tokenizer
        st.model.to(to)
        st.device = torch.device(to)
        prompts.clear()  # their tensors sit where the model was
        if to == "cpu" and torch.cuda.is_available():
            torch.cuda.empty_cache()

    def prompt_for(job: dict):
        path = job["ref_audio"]
        key = (path, os.path.getmtime(path), job["ref_text"])
        if key not in prompts:
            prompts.clear()  # one voice at a time is plenty
            prompts[key] = tts.create_voice_clone_prompt(ref_audio=path, ref_text=job["ref_text"])
        return prompts[key]

    def speak(job: dict):
        wavs, rate = tts.generate_voice_clone(
            text=job["text"], language=job.get("language") or "English", voice_clone_prompt=prompt_for(job)
        )
        return np.ascontiguousarray(wavs[0], dtype=np.float32), int(rate)

    # The first call is slow (the card sets up its kernels): pay it now.
    with torch.no_grad():
        silence = np.zeros(24000 * 3, dtype=np.float32)
        silence[::50] = 0.001
        try:
            tts.generate_voice_clone(text="Hello.", language="English", ref_audio=(silence, 24000), ref_text="Hello there.", max_new_tokens=24)
        except Exception as e:  # warming up is a nicety, not a must
            print(f"warm-up skipped: {e}", file=sys.stderr)
    send({"ready": True})

    while True:
        line = inp.readline()
        if not line:
            return 0
        job = json.loads(line)
        try:
            cmd = job.get("cmd")
            if cmd == "park":
                move("cpu")
                send({"id": job["id"], "ok": True})
            elif cmd == "wake":
                move(device)
                send({"id": job["id"], "ok": True})
            else:
                with torch.no_grad():
                    wave, rate = speak(job)
                send({"id": job["id"], "samples": len(wave), "rate": rate}, wave.tobytes())
        except Exception as e:  # one bad request mustn't stop the helper
            send({"id": job.get("id"), "error": f"{type(e).__name__}: {e}"[:300]})


if __name__ == "__main__":
    sys.exit(main())
