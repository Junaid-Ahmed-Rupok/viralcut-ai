"""Start ViralCut AI and open the browser.

Double-clicking the start file twice is safe: if ViralCut is already running,
this just opens the browser on it. If the usual port is taken by another
program, the next free port is used.
"""

from __future__ import annotations

import argparse
import json
import os
import socket
import sys
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

# Local requests must never go through a system proxy.
_LOCAL = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _viralcut_on(port: int) -> bool:
    try:
        with _LOCAL.open(f"http://127.0.0.1:{port}/api/health", timeout=1.5) as r:
            return bool(json.loads(r.read().decode()).get("ok"))
    except Exception:
        return False


def _port_free(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        try:
            s.bind(("127.0.0.1", port))
            return True
        except OSError:
            return False


def main() -> None:
    ap = argparse.ArgumentParser(description="ViralCut AI")
    ap.add_argument("--no-browser", action="store_true", help="do not open the browser")
    ap.add_argument("--port", type=int, default=int(os.environ.get("VIRALCUT_PORT", "8765")))
    args = ap.parse_args()

    port = args.port
    if _viralcut_on(port):
        print(f"ViralCut AI is already running at http://127.0.0.1:{port}/")
        if not args.no_browser:
            webbrowser.open(f"http://127.0.0.1:{port}/")
        return
    for candidate in range(port, port + 20):
        if _port_free(candidate):
            port = candidate
            break
    else:
        print("No free port was found between", args.port, "and", args.port + 19, ". Close other programs and try again.")
        sys.exit(1)

    os.environ["VIRALCUT_PORT"] = str(port)
    from viralcut import config

    config.PORT = port
    import uvicorn

    from viralcut.main import app

    url = f"http://127.0.0.1:{port}/"
    if not args.no_browser:
        def _open() -> None:
            for _ in range(120):
                if _viralcut_on(port):
                    webbrowser.open(url)
                    return
                time.sleep(0.5)

        threading.Thread(target=_open, daemon=True).start()
    print(f"ViralCut AI is running at {url}")
    print("Keep this window open while you use ViralCut. Close it to stop the app.")
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")


if __name__ == "__main__":
    main()
