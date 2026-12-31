"""Start ViralCut AI and open the browser."""

from __future__ import annotations

import argparse
import sys
import threading
import time
import urllib.request
import webbrowser

import uvicorn

sys.path.insert(0, __file__.rsplit("run.py", 1)[0] or ".")

from viralcut import config  # noqa: E402


def main() -> None:
    ap = argparse.ArgumentParser(description="ViralCut AI")
    ap.add_argument("--no-browser", action="store_true", help="do not open the browser")
    ap.add_argument("--port", type=int, default=config.PORT)
    args = ap.parse_args()
    config.PORT = args.port
    url = f"http://127.0.0.1:{args.port}/"

    if not args.no_browser:
        def _open() -> None:
            for _ in range(60):
                try:
                    urllib.request.urlopen(url + "api/health", timeout=1)
                    webbrowser.open(url)
                    return
                except Exception:
                    time.sleep(0.5)

        threading.Thread(target=_open, daemon=True).start()
    print(f"ViralCut AI is running at {url}  (press Ctrl+C to stop)")
    uvicorn.run("viralcut.main:app", host=config.HOST, port=args.port, log_level="warning", workers=1)


if __name__ == "__main__":
    main()
