"""Resonant Voice from the command line.

  resonant-voice serve                 run it (the API and the page)
  resonant-voice connect "VPS"         a one-time connect link for a machine (10 minutes)
  resonant-voice machines              the machines holding a key
  resonant-voice disconnect "VPS"      take a machine's key away
  resonant-voice add-voice ID CLIP --text "exact words" [--label "Name"] [--default]
                                       a voice to speak in, from 10-30 s of one person talking
  resonant-voice voices                the voices set up here
"""

from __future__ import annotations

import argparse
import asyncio
import logging
import sys
from datetime import datetime

from .config import Config
from .keys import KeyStore


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="resonant-voice", description="Voice models on this machine's graphics card.")
    sub = p.add_subparsers(dest="command", required=True)
    sub.add_parser("serve", help="run the voice server")
    c = sub.add_parser("connect", help="make a one-time connect link")
    c.add_argument("name", help='what to call the machine, e.g. "VPS"')
    sub.add_parser("machines", help="list connected machines")
    d = sub.add_parser("disconnect", help="take a machine's key away")
    d.add_argument("name", help="its name (or id)")
    a = sub.add_parser("add-voice", help="set up a voice to speak in (only with its owner's consent)")
    a.add_argument("id", help="a short name: lower-case letters, digits, - and _")
    a.add_argument("clip", help="10-30 s of one person talking, nothing else in it")
    words = a.add_mutually_exclusive_group(required=True)
    words.add_argument("--text", help="exactly what they say in the clip")
    words.add_argument("--text-file", help="a file holding exactly what they say in the clip")
    a.add_argument("--label", help="how the voice is shown")
    a.add_argument("--language", default="English")
    a.add_argument("--default", action="store_true", help="make it the voice used when none is named")
    sub.add_parser("voices", help="list the voices set up here")
    args = p.parse_args(argv)

    config = Config.load()
    if args.command == "serve":
        logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
        from .server import serve

        asyncio.run(serve(config))
        return 0
    if args.command in ("add-voice", "voices"):
        from pathlib import Path

        from .speech import Voices

        voices = Voices(config.data_dir / "voices", config.env.get("RESONANT_VOICE_DEFAULT_VOICE"))
        if args.command == "add-voice":
            text = args.text if args.text is not None else Path(args.text_file).read_text(encoding="utf-8-sig")
            try:
                v = voices.add(args.id, Path(args.clip), text, args.label, args.language)
            except (ValueError, OSError) as e:
                print(f"Couldn't add it: {e}")
                return 1
            print(f"Added {v.label} ({v.id}).")
            if args.default:
                voices.set_default(v.id)
                print("It's the default voice now.")
            return 0
        default = voices.default_id()
        for v in voices.all():
            print(f"{v.id}  {v.label}{'  (default)' if v.id == default else ''}")
        return 0
    keys = KeyStore(config.data_dir / "keys.json")
    if args.command == "connect":
        code, expires = keys.make_link_code(args.name)
        print(f"{config.address()}/connect/{code}")
        print(f"Works once, until {datetime.fromtimestamp(expires):%H:%M}. Paste it into Resonant: Settings > Hearing > Keys > Voice server.")
        return 0
    if args.command == "machines":
        for k in keys.keys():
            used = datetime.fromtimestamp(k.last_used_at).strftime("%Y-%m-%d %H:%M") if k.last_used_at else "never"
            print(f"{k.id}  {k.name}  (last used {used})")
        return 0
    if args.command == "disconnect":
        ok = keys.revoke(args.name)
        print("Disconnected." if ok else "No machine by that name.")
        return 0 if ok else 1
    return 2


if __name__ == "__main__":
    sys.exit(main())
