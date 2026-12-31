#!/usr/bin/env bash
# ViralCut AI setup for Linux and macOS
set -euo pipefail
cd "$(dirname "$0")"
PY=""
for c in python3.12 python3; do
  if command -v "$c" >/dev/null 2>&1 && "$c" -c 'import sys; sys.exit(0 if sys.version_info[:2]==(3,12) else 1)'; then PY="$c"; break; fi
done
if [ -z "$PY" ]; then
  echo "Python 3.12 was not found. Install it (python.org, or your package manager), then run ./setup.sh again."
  exit 1
fi
echo "Using $($PY --version)"
[ -x .venv/bin/python ] || "$PY" -m venv .venv
.venv/bin/python -m pip install --upgrade pip >/dev/null
.venv/bin/python -m pip install -r backend/requirements.lock.txt
command -v ffmpeg >/dev/null 2>&1 || echo "FFmpeg was not found. Install it (macOS: brew install ffmpeg; Ubuntu: sudo apt install ffmpeg)."
if [ "$(uname)" = "Linux" ] && ! ldconfig -p 2>/dev/null | grep -q libEGL.so.1; then
  echo "Face tracking needs libEGL on Linux. On Ubuntu: sudo apt install libegl1"
fi
if [ ! -f frontend/out/index.html ] && command -v npm >/dev/null 2>&1; then
  (cd frontend && npm ci && npm run build)
fi
echo "Setup finished. Run ./start.sh to open ViralCut."
