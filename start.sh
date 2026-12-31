#!/usr/bin/env bash
cd "$(dirname "$0")"
if [ ! -x .venv/bin/python ]; then echo "Run ./setup.sh first."; exit 1; fi
echo "Starting ViralCut AI. Press Ctrl+C to stop."
exec .venv/bin/python backend/run.py "$@"
