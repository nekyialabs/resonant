"""The voice tone helper: MOSS-Audio, in its own Python.

MOSS-Audio needs an older transformers (4.57) than Cohere Transcribe 2 (5.27), so it runs
in its own virtual environment as a child of the server (tone.py), and talks over its
stdin and stdout. This file uses only the standard library, numpy, torch, transformers
and MOSS-Audio's own code (a clone of github.com/OpenMOSS/MOSS-Audio, given by --code).

  in:  a JSON line {"id": 1, "samples": N}, then N float32 samples at 16 kHz
  out: a JSON line {"id": 1, "description": "..."} or {"id": 1, "error": "..."}
  first line out: {"ready": true} once the model is loaded and warmed up
"""

from __future__ import annotations

import argparse
import json
import os
import sys

PROMPT = (
    "Describe how this person sounds: their energy, mood, pace and tone of voice. "
    "Give plain observations of what you hear, in at most three sentences, and call them the speaker. "
    "Do not guess their age, gender, accent, personality or health, and do not diagnose."
)


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--code", required=True, help="a clone of OpenMOSS/MOSS-Audio")
    p.add_argument("--weights", required=True, help="the MOSS-Audio-4B-Instruct weights folder")
    p.add_argument("--bits", type=int, default=4, choices=(4, 16))
    args = p.parse_args()

    # Keep stdout for answers only: anything the libraries print goes to stderr.
    out = os.fdopen(os.dup(sys.stdout.fileno()), "w", buffering=1, encoding="utf-8")
    sys.stdout = sys.stderr
    inp = sys.stdin.buffer

    os.environ.setdefault("USE_HUB_KERNELS", "NO")
    sys.path.insert(0, args.code)
    import numpy as np
    import torch
    from src.modeling_moss_audio import MossAudioModel
    from src.processing_moss_audio import MossAudioProcessor

    extra = {}
    if args.bits == 4:
        from transformers import BitsAndBytesConfig

        extra["quantization_config"] = BitsAndBytesConfig(
            load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_compute_dtype=torch.bfloat16
        )
    model = MossAudioModel.from_pretrained(
        args.weights, trust_remote_code=True, dtype=torch.bfloat16, device_map="cuda:0", **extra
    )
    model.eval()
    processor = MossAudioProcessor.from_pretrained(args.weights, trust_remote_code=True, enable_time_marker=True)
    rate = processor.config.mel_sr

    def describe(wave: "np.ndarray") -> str:
        if rate != 16000:
            import scipy.signal

            wave = scipy.signal.resample_poly(wave, rate, 16000).astype(np.float32)
        inputs = processor(text=PROMPT, audios=[wave], return_tensors="pt").to(model.device)
        if inputs.get("audio_data") is not None:
            inputs["audio_data"] = inputs["audio_data"].to(torch.bfloat16)
        inputs["audio_input_mask"] = inputs["input_ids"] == processor.audio_token_id
        with torch.no_grad():
            ids = model.generate(**inputs, max_new_tokens=200, do_sample=False, num_beams=1, use_cache=True)
        return processor.decode(ids[0, inputs["input_ids"].shape[1] :], skip_special_tokens=True).strip()

    describe(np.zeros(16000 * 2, dtype=np.float32))  # the first call is slow; pay it now
    out.write(json.dumps({"ready": True}) + "\n")

    while True:
        line = inp.readline()
        if not line:
            return 0
        job = json.loads(line)
        n = int(job["samples"])
        raw = inp.read(n * 4)
        try:
            wave = np.frombuffer(raw, dtype=np.float32).copy()
            out.write(json.dumps({"id": job["id"], "description": describe(wave)}) + "\n")
        except Exception as e:  # one bad recording mustn't stop the helper
            out.write(json.dumps({"id": job["id"], "error": str(e)[:300]}) + "\n")


if __name__ == "__main__":
    sys.exit(main())
