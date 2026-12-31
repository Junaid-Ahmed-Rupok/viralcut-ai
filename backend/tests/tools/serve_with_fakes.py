"""Run the real app with a fake speech model, for interface tests where the
real faster-whisper model cannot be downloaded. Never used by start.bat."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import uvicorn  # noqa: E402

from conftest import FakeTranscriber, varied_script  # noqa: E402
from viralcut import config  # noqa: E402
from viralcut.analysis import pipeline  # noqa: E402

_script = varied_script() if "--varied" in sys.argv else None
pipeline.make_transcriber = lambda model, device: FakeTranscriber(_script)

if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 and sys.argv[1].isdigit() else 8765
    config.PORT = port
    from viralcut.main import app

    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")
