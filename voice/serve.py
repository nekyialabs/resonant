"""Runs the voice server (for PM2: ecosystem.config.cjs). Same as `resonant-voice serve`."""

import sys

from resonant_voice.__main__ import main

sys.exit(main(["serve"]))
