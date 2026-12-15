"""What the graphics card is and how full it is, if this machine has an NVIDIA card."""

from __future__ import annotations

import shutil
import subprocess
from typing import Any


def card_info() -> dict[str, Any] | None:
    # nvidia-smi first: it counts every program on the card, the tone helper
    # included. torch only sees its own process on Windows.
    smi = shutil.which("nvidia-smi")
    if smi:
        try:
            out = subprocess.run(
                [smi, "--query-gpu=name,memory.total,memory.used", "--format=csv,noheader,nounits"],
                capture_output=True, text=True, timeout=5, check=True,
            ).stdout.strip().splitlines()[0]
            name, total, used = (p.strip() for p in out.split(","))
            return {"name": name, "total_mb": int(total), "used_mb": int(used)}
        except Exception:
            pass
    try:
        import torch  # only there once the models are installed

        if torch.cuda.is_available():
            free, total = torch.cuda.mem_get_info()
            return {
                "name": torch.cuda.get_device_name(0),
                "total_mb": total // 2**20,
                "used_mb": (total - free) // 2**20,
            }
    except Exception:
        pass
    return None
