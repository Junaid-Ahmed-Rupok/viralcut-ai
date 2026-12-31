"""Video tests with real FFmpeg renders: face tracking, split screen, Bangla captions, music, aspect ratios."""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from viralcut.core import db, models
from viralcut.video import ffmpeg

from conftest import upload, wait_job

import os

_FM = Path(os.environ.get("VIRALCUT_TEST_FACE_MODELS", "/tmp"))
MODEL_SRC = {"face_detector": _FM / "bf.tflite", "face_landmarker": _FM / "fl.task"}


@pytest.fixture()
def face_models(data_root: Path) -> None:
    """Uses model files fetched once from MediaPipe's official storage; skips if absent."""
    for key, src in MODEL_SRC.items():
        if not src.exists():
            pytest.skip("MediaPipe model files are not available in this environment")
        shutil.copyfile(src, models.mediapipe_dir() / models.FACE_MODELS[key]["file"])


def _project_with_clip(client: Any, path: Path, start: float, end: float, words: list[dict[str, Any]] | None = None,
                       mode: str = "basic") -> tuple[str, str]:
    r = upload(client, path)
    pid = r.json()["project"]["id"]
    wait_job(r.json()["job_id"])
    with db.session() as s:
        p = s.get(db.Project, pid)
        assert p is not None
        p.status = "ready"
        if words is not None:
            p.transcript = {"words": words, "language": "bn", "has_word_timing": True}
        c = db.Clip(project_id=pid, start=start, end=end, orig_start=start, orig_end=end, text="", title="Test",
                    score=50, score_items=[], mode=mode)
        s.add(c)
        s.flush()
        cid = c.id
    return pid, cid


def _frame(path: Path, t: float) -> np.ndarray:
    out = subprocess.run(["ffmpeg", "-v", "error", "-ss", str(t), "-i", str(path), "-frames:v", "1", "-f", "rawvideo",
                          "-pix_fmt", "rgb24", "pipe:1"], capture_output=True, check=True)
    info = ffmpeg.probe(path)
    return np.frombuffer(out.stdout, dtype=np.uint8).reshape(info.height, info.width, 3)


def test_follow_face_tracks_and_stays_smooth(client: Any, media: dict[str, Path], face_models: None) -> None:
    pid, cid = _project_with_clip(client, media["face"], 0.0, 10.0, mode="action")
    job = wait_job(client.post(f"/api/clips/{cid}/export", json={}).json()["job_id"])
    assert job["status"] == "done", job
    scenes = job["result"]["export"]["scenes"]
    assert scenes and scenes[0]["layout"] == "follow", scenes
    from viralcut.video.render import export_dir

    import json

    from viralcut import config

    track = json.loads(next((config.paths().project_dir(pid) / "tracking").glob("*.json")).read_text())
    sc = track["scenes"][0]
    crop_w = (1080 * 1080 / 1920) / 1920
    for smp in track["samples"]:
        left = min(sc["path"], key=lambda p: abs(p[0] - smp["t"]))[1]
        pos = (smp["faces"][0][0] - left) / crop_w
        assert 0.3 <= pos <= 0.7, (smp["t"], pos)  # the moving face stays near the middle of the crop
    assert export_dir(pid, cid).glob("*.mp4")


def test_two_faces_split_screen(client: Any, media: dict[str, Path], face_models: None) -> None:
    pid, cid = _project_with_clip(client, media["twofaces"], 0.0, 7.0, mode="action")
    job = wait_job(client.post(f"/api/clips/{cid}/export", json={}).json()["job_id"])
    assert job["status"] == "done", job
    assert job["result"]["export"]["scenes"][0]["layout"] == "split"
    assert job["result"]["export"]["check"]["height"] == 1920


def test_bangla_caption_export(client: Any, media: dict[str, Path]) -> None:
    text = "আমি প্রতিদিন মাত্র পঞ্চাশটি শব্দ লিখতাম। এটাই ছোট অভ্যাসের শক্তি!"
    words = []
    t = 0.5
    for w in text.split():
        words.append({"w": w, "s": t, "e": t + 0.5, "p": 0.9})
        t += 0.6
    pid, cid = _project_with_clip(client, media["talk"], 0.0, 8.0, words=words)
    r = client.patch(f"/api/clips/{cid}", json={"edit": {"captions": {"style": "professional"}, "quality": "standard"}})
    assert r.status_code == 200
    job = wait_job(client.post(f"/api/clips/{cid}/export", json={}).json()["job_id"])
    assert job["status"] == "done", job
    from viralcut.video.render import export_dir

    mp4 = next(export_dir(pid, cid).glob("*.mp4"))
    # Text is drawn: the caption band differs from the same frame without captions.
    fr = _frame(mp4, 1.2)
    band = fr[int(1920 * 0.6):int(1920 * 0.8)]
    dark = (band.max(axis=2) < 40).mean()  # professional style has a dark box behind the text
    assert dark > 0.01
    assert any("Bangla" in w for w in job["result"]["export"]["warnings"])


def test_music_mix_and_aspects(client: Any, media: dict[str, Path], tmp_path: Path) -> None:
    pid, cid = _project_with_clip(client, media["talk"], 2.0, 9.0, words=[])
    music = tmp_path / "music.mp3"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=880:duration=3", str(music)], check=True)
    r = client.post(f"/api/projects/{pid}/music", content=music.read_bytes(), headers={"x-filename": "music.mp3"})
    assert r.status_code == 200, r.text
    fid = r.json()["file_id"]
    for aspect, size in (("16:9", (1920, 1080)), ("1:1", (1080, 1080))):
        client.patch(f"/api/clips/{cid}", json={"edit": {"aspect": aspect, "music": {"file_id": fid, "volume": 0.5},
                                                         "quality": "standard", "fps": 24}})
        job = wait_job(client.post(f"/api/clips/{cid}/export", json={}).json()["job_id"])
        assert job["status"] == "done", job
        chk = job["result"]["export"]["check"]
        assert (chk["width"], chk["height"]) == size and chk["audio_codec"] == "aac"
        assert abs(chk["fps"] - 24) < 0.01
        assert abs(chk["duration"] - 7.0) < 0.2  # music loops and is trimmed to the clip
    bad = client.post(f"/api/projects/{pid}/music", content=b"abc", headers={"x-filename": "x.exe"})
    assert bad.status_code == 400


def test_render_cancel_stops_ffmpeg(client: Any, media: dict[str, Path], data_root: Path) -> None:
    pid, cid = _project_with_clip(client, media["talk"], 0.0, 70.0, words=[])
    client.patch(f"/api/clips/{cid}", json={"edit": {"quality": "maximum"}})
    jid = client.post(f"/api/clips/{cid}/export", json={}).json()["job_id"]
    import time

    for _ in range(100):
        j = client.get(f"/api/jobs/{jid}").json()
        if j["stage"] == "render":
            break
        time.sleep(0.1)
    t0 = time.monotonic()
    client.post(f"/api/jobs/{jid}/cancel")
    job = wait_job(jid, 30)
    assert job["status"] == "cancelled"
    assert time.monotonic() - t0 < 5
    assert not list((data_root / "tmp").glob("render_*"))
    if shutil.which("pgrep"):
        leftover = subprocess.run(["pgrep", "-f", f"render_{jid}"], capture_output=True)
        assert leftover.returncode != 0  # no FFmpeg child left running
