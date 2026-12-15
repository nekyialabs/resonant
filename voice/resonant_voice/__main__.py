"""Resonant Voice from the command line.

  resonant-voice serve                 run it (the API and the page)
  resonant-voice connect "VPS"         a one-time connect link for a machine (10 minutes)
  resonant-voice machines              the machines holding a key
  resonant-voice disconnect "VPS"      take a machine's key away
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
    args = p.parse_args(argv)

    config = Config.load()
    if args.command == "serve":
        logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
        from .server import serve

        asyncio.run(serve(config))
        return 0
    keys = KeyStore(config.data_dir / "keys.json")
    if args.command == "connect":
        code, expires = keys.make_link_code(args.name)
        print(f"{config.address()}/connect/{code}")
        print(f"Works once, until {datetime.fromtimestamp(expires):%H:%M}. Paste it into Resonant: Settings > Hearing > Voice server.")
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
