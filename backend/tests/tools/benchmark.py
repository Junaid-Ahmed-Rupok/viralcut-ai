"""Time a full run on a long video: import, analysis, and one export.

Usage: python tests/tools/benchmark.py VIDEO [--fake-speech]
With --fake-speech the speech step uses the test stand-in (for machines
without the real model); the report says so.
"""

from __future__ import annotations

import json
import resource
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi.testclient import TestClient  # noqa: E402

from viralcut import config  # noqa: E402
from viralcut.analysis import pipeline  # noqa: E402
from viralcut.core import db, system  # noqa: E402
from viralcut.core.jobs import manager  # noqa: E402


def main() -> None:
    video = Path(sys.argv[1])
    fake = "--fake-speech" in sys.argv
    if fake:
        from conftest import FakeTranscriber

        pipeline.make_transcriber = lambda m, d: FakeTranscriber()
    root = Path(tempfile.mkdtemp(prefix="vc-bench-"))
    config.set_root(root)
    db.init()
    from viralcut.main import create_app

    report: dict[str, object] = {"video": video.name, "speech_model": "stand-in" if fake else "faster-whisper",
                                 "computer": system.cpu(), "memory": system.memory()}
    with TestClient(create_app()) as c:
        t0 = time.monotonic()
        def chunks():  # stream the file so the benchmark itself does not hold it in memory
            with open(video, "rb") as f:
                while b := f.read(1 << 20):
                    yield b

        r = c.post("/api/uploads?rights=1", content=chunks(),
                   headers={"x-filename": video.name, "content-length": str(video.stat().st_size)})
        pid = r.json()["project"]["id"]
        report["upload_s"] = round(time.monotonic() - t0, 1)
        j = manager.wait(r.json()["job_id"], 3600)
        report["import_job"] = j["status"]
        report["duration_min"] = round(c.get(f"/api/projects/{pid}").json()["project"]["duration"] / 60, 1)

        t1 = time.monotonic()
        jid = c.post(f"/api/projects/{pid}/analyze", json={"length": "auto"}).json()["job_id"]
        stage_start: dict[str, float] = {}
        seen = set()
        while True:
            jj = c.get(f"/api/jobs/{jid}").json()
            if jj["stage"] and jj["stage"] not in seen:
                seen.add(jj["stage"])
                stage_start[jj["stage"]] = time.monotonic()
            if jj["status"] in ("done", "error", "cancelled"):
                break
            time.sleep(0.2)
        end = time.monotonic()
        order = [s for s in ["audio", "transcript", "find_moments", "score"] if s in stage_start]
        stages = {}
        for i, s in enumerate(order):
            nxt = stage_start[order[i + 1]] if i + 1 < len(order) else end
            stages[s] = round(nxt - stage_start[s], 1)
        report["analysis_status"] = jj["status"]
        report["analysis_total_s"] = round(end - t1, 1)
        report["analysis_stages_s"] = stages
        clips = c.get(f"/api/projects/{pid}/clips").json()["clips"]
        report["clips"] = len(clips)
        if clips:
            t2 = time.monotonic()
            ej = manager.wait(c.post(f"/api/clips/{clips[0]['id']}/export", json={}).json()["job_id"], 3600)
            report["export_status"] = ej["status"]
            report["export_s"] = round(time.monotonic() - t2, 1)
            report["export_clip_s"] = clips[0]["duration"]
    manager.stop()
    report["peak_memory_mb_app"] = system.peak_rss_mb()
    ch = resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss
    report["peak_memory_mb_largest_ffmpeg"] = round(ch / 1024, 1)
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
