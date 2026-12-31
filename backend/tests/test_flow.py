"""End-to-end through the real API: upload, transcribe (fake model), clips, export a real MP4."""

from __future__ import annotations

import json
import zipfile
from pathlib import Path
from typing import Any

from viralcut.video import ffmpeg

from conftest import FakeLLM, upload, wait_job


def _analyze(client: Any, pid: str, **opts: Any) -> dict[str, Any]:
    r = client.post(f"/api/projects/{pid}/analyze", json={"length": "auto", **opts})
    assert r.status_code == 200, r.text
    job = wait_job(r.json()["job_id"])
    assert job["status"] == "done", job
    return job


def _import(client: Any, path: Path) -> str:
    r = upload(client, path)
    assert r.status_code == 200, r.text
    pid = r.json()["project"]["id"]
    job = wait_job(r.json()["job_id"])
    assert job["status"] == "done", job
    return pid


def test_upload_rights_required(client: Any, media: dict[str, Path]) -> None:
    r = upload(client, media["talk"], rights=False)
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "rights_required"


def test_bad_files(client: Any, media: dict[str, Path]) -> None:
    r = upload(client, media["corrupt"])
    assert r.status_code == 400 and r.json()["error"]["code"] in ("corrupt_file", "unsupported_file")
    r = upload(client, media["textfile"])
    assert r.status_code == 400
    r = client.post("/api/uploads?rights=1", content=b"abc", headers={"x-filename": "a.txt"})
    assert r.json()["error"]["code"] == "unsupported_file"
    assert client.get("/api/projects").json()["projects"] == []  # nothing left behind


def test_full_basic_path(client: Any, media: dict[str, Path], fakes: dict[str, Any]) -> None:
    pid = _import(client, media["talk"])
    p = client.get(f"/api/projects/{pid}").json()["project"]
    assert p["status"] == "imported" and abs(p["duration"] - 80) < 0.5 and p["width"] == 1280
    wf = client.get(f"/api/projects/{pid}/waveform").json()
    assert len(wf["peaks"]) > 500 and max(wf["peaks"]) == 1.0
    assert client.get(f"/api/projects/{pid}/thumb").status_code == 200
    v = client.get(f"/api/projects/{pid}/video", headers={"range": "bytes=0-99"})
    assert v.status_code == 206 and len(v.content) == 100

    job = _analyze(client, pid)
    assert job["stages_done"] == ["import", "audio", "transcript", "find_moments", "score"]
    assert fakes["transcribers"] and all(t.closed for t in fakes["transcribers"])  # speech model unloaded
    p = client.get(f"/api/projects/{pid}").json()["project"]
    assert p["analysis_mode"] == "basic" and any("Basic mode" in n for n in p["notes"])
    clips = client.get(f"/api/projects/{pid}/clips").json()["clips"]
    assert 1 <= len(clips) <= 10
    for c in clips:
        assert 0 < c["score"] <= 100 and len(c["score_items"]) == 9
        assert 15 * 0.6 <= c["duration"] <= 92
        assert c["title"] and c["text"]
    # Transcript is stored with sentences
    tr = client.get(f"/api/projects/{pid}/transcript").json()
    assert tr["sentences"] and tr["words"]

    c0 = clips[0]
    r = client.post(f"/api/clips/{c0['id']}/export", json={"filename": "My first clip!"})
    job = wait_job(r.json()["job_id"])
    assert job["status"] == "done", job
    assert job["stages_done"] == ["track", "captions", "render", "check"]
    exp = job["result"]["export"]
    assert exp["files"] == ["My-first-clip.mp4"]
    chk = exp["check"]
    assert (chk["width"], chk["height"]) == (1080, 1920)
    assert chk["video_codec"] == "h264" and chk["audio_codec"] == "aac"
    assert abs(chk["duration"] - c0["duration"]) < 0.25
    f = client.get(f"/api/clips/{c0['id']}/files/My-first-clip.mp4")
    assert f.status_code == 200 and len(f.content) > 10000
    assert client.get(f"/api/clips/{c0['id']}/files/..%2F..%2Fviralcut.db").status_code == 404
    d = client.get("/api/dashboard").json()
    assert d["stats"]["videos_processed"] == 1 and d["stats"]["clips_made"] == 1


def test_edit_and_reexport_does_not_reanalyse(client: Any, media: dict[str, Path], fakes: dict[str, Any]) -> None:
    pid = _import(client, media["talk"])
    _analyze(client, pid, length="30")
    n_transcribers = len(fakes["transcribers"])
    clips = client.get(f"/api/projects/{pid}/clips").json()["clips"]
    c = clips[0]
    assert 24 * 0.95 <= c["duration"] <= 36 * 1.05 or c["edit"].get("notes")
    r = client.patch(f"/api/clips/{c['id']}", json={"title": "Edited title", "start": c["start"] + 1,
                                                   "edit": {"captions": {"style": "karaoke"}, "aspect": "1:1",
                                                            "quality": "standard", "srt": True}})
    assert r.status_code == 200, r.text
    cl = r.json()["clip"]
    assert cl["title"] == "Edited title" and cl["status"] == "edited" and cl["can_undo"]
    job = wait_job(client.post(f"/api/clips/{cl['id']}/export", json={}).json()["job_id"])
    assert job["status"] == "done", job
    chk = job["result"]["export"]["check"]
    assert (chk["width"], chk["height"]) == (1080, 1080)
    assert any(x.endswith(".srt") for x in job["result"]["export"]["files"])
    assert len(fakes["transcribers"]) == n_transcribers  # no new transcription
    # Undo and redo
    u = client.post(f"/api/clips/{cl['id']}/undo").json()["clip"]
    assert u["title"] == c["title"] and u["can_redo"]
    rr = client.post(f"/api/clips/{cl['id']}/redo").json()["clip"]
    assert rr["title"] == "Edited title"
    # ZIP of exported clips
    z = wait_job(client.post(f"/api/projects/{pid}/zip").json()["job_id"])
    assert z["status"] == "done"
    resp = client.get(f"/api/projects/{pid}/zip")
    assert resp.status_code == 200
    import io

    names = zipfile.ZipFile(io.BytesIO(resp.content)).namelist()
    assert any(n.endswith(".mp4") for n in names) and any(n.endswith(".srt") for n in names)


def test_delete_undo_and_more_clips(client: Any, media: dict[str, Path]) -> None:
    pid = _import(client, media["talk"])
    _analyze(client, pid, length="15", max_clips=2)
    clips = client.get(f"/api/projects/{pid}/clips").json()["clips"]
    assert len(clips) <= 2
    gone = clips[0]
    client.delete(f"/api/clips/{gone['id']}")
    assert gone["id"] not in [c["id"] for c in client.get(f"/api/projects/{pid}/clips").json()["clips"]]
    client.post(f"/api/clips/{gone['id']}/restore")
    assert gone["id"] in [c["id"] for c in client.get(f"/api/projects/{pid}/clips").json()["clips"]]
    client.delete(f"/api/clips/{gone['id']}")
    before = client.get(f"/api/projects/{pid}/clips?include_deleted=true").json()["clips"]
    job = wait_job(client.post(f"/api/projects/{pid}/more-clips?count=3").json()["job_id"])
    assert job["status"] == "done", job
    after = client.get(f"/api/projects/{pid}/clips?include_deleted=true").json()["clips"]
    new = [c for c in after if c["id"] not in {b["id"] for b in before}]
    for n in new:
        for b in before:
            inter = max(0, min(n["end"], b["end"]) - max(n["start"], b["start"]))
            assert inter <= 0.2 * min(n["duration"], b["duration"]) + 1e-6  # never repeats shown or deleted


def test_ai_mode_with_fake_llm(client: Any, media: dict[str, Path], fakes: dict[str, Any]) -> None:
    fl = FakeLLM()
    fakes["llm"] = fl
    pid = _import(client, media["talk"])
    _analyze(client, pid)
    p = client.get(f"/api/projects/{pid}").json()["project"]
    assert p["analysis_mode"] == "ai"
    assert fl.unloaded  # language model unloaded before rendering
    clips = client.get(f"/api/projects/{pid}/clips").json()["clips"]
    assert clips
    c = clips[0]
    # 4 of 5 on every item (80), audience neutral (2.5 of 5) because none was given: 80 - 4 + 2.5
    assert c["score"] == 78.5
    # Invented number (9000), name (Elon) and quote are removed; real ones stay.
    assert "Made 9000 dollars with habits" not in c["title_options"]
    assert "How Elon builds habits" not in c["title_options"]
    assert all("never seen this" not in h for h in c["hooks"])
    assert "500" not in c["description"]


def test_no_audio_goes_to_action_moments(client: Any, media: dict[str, Path]) -> None:
    pid = _import(client, media["noaudio"])
    job = _analyze(client, pid)
    p = client.get(f"/api/projects/{pid}").json()["project"]
    assert p["analysis_mode"] == "action" and not p["has_audio"]
    clips = client.get(f"/api/projects/{pid}/clips").json()["clips"]
    assert clips and all(c["mode"] == "action" for c in clips)
    assert {i["key"] for i in clips[0]["score_items"]} == {"loudness", "motion", "scenes"}
    job = wait_job(client.post(f"/api/clips/{clips[0]['id']}/export", json={}).json()["job_id"])
    assert job["status"] == "done", job
    assert job["result"]["export"]["check"]["audio_codec"] == ""


def test_unplayable_format_gets_preview(client: Any, media: dict[str, Path]) -> None:
    pid = _import(client, media["mkv"])
    p = client.get(f"/api/projects/{pid}").json()["project"]
    assert p["needs_preview"] and p["preview_ready"]
    r = client.get(f"/api/projects/{pid}/video")
    assert r.status_code == 200 and r.headers["content-type"] == "video/mp4"


def test_cancel_and_resume(client: Any, media: dict[str, Path], data_root: Path) -> None:
    from viralcut.core import db
    from viralcut.core.jobs import manager

    pid = _import(client, media["talk"])
    jid = client.post(f"/api/projects/{pid}/analyze", json={"length": "auto"}).json()["job_id"]
    client.post(f"/api/jobs/{jid}/cancel")
    job = wait_job(jid)
    assert job["status"] in ("cancelled", "done")
    assert not list((data_root / "tmp").glob("render_*"))
    # A job left "running" by a crash is queued again on start and finishes.
    with db.session() as s:
        j = db.Job(kind="analyze", lane="heavy", project_id=pid, status="running", stages=[], payload={})
        s.add(j)
        s.flush()
        jid2 = j.id
    manager.stop()
    manager.start()
    job2 = wait_job(jid2)
    assert job2["status"] == "done", job2
    assert any("resuming" in e["m"] for e in job2["log"])


def test_origin_and_host_checks(client: Any) -> None:
    assert client.get("/api/health", headers={"origin": "https://evil.example"}).status_code == 403
    assert client.get("/api/health", headers={"host": "evil.example"}).status_code == 403
    assert client.get("/api/projects/../../etc/passwd").status_code in (403, 404)
    assert client.get("/api/projects/not-an-id").status_code == 404


def test_settings_roundtrip(client: Any) -> None:
    s = client.get("/api/settings").json()
    assert s["settings"]["speech_model"] == "small" and s["settings"]["llm_model"] == "qwen3:1.7b"
    r = client.put("/api/settings", json={"changes": {"theme": "light", "quality": "maximum"}})
    assert r.json()["settings"]["theme"] == "light"
    assert client.put("/api/settings", json={"changes": {"quality": "ultra"}}).status_code == 400
    client.put("/api/settings/hf-token", json={"token": "hf_secret_token_123"})
    body = json.dumps(client.get("/api/settings").json())
    assert "hf_secret_token_123" not in body and '"hf_token_set": true' in body


def test_probe_reads_content_not_extension(media: dict[str, Path], tmp_path: Path) -> None:
    disguised = tmp_path / "video.webm"
    disguised.write_bytes(media["talk"].read_bytes())
    info = ffmpeg.probe(disguised)
    assert "mp4" in info.format_name and info.video_codec == "h264"


def test_missing_speech_model_explains_and_offers_action_path(client: Any, media: dict[str, Path],
                                                              monkeypatch: Any) -> None:
    from viralcut.analysis import pipeline as pl

    monkeypatch.setattr(pl, "make_transcriber", pl._default_transcriber)
    pid = _import(client, media["talk"])
    r = client.post(f"/api/projects/{pid}/analyze", json={"length": "auto"})
    job = wait_job(r.json()["job_id"])
    assert job["status"] == "error"
    err = job["error"]
    assert err["code"] == "no_speech_model" and err["why"] and err["next"]
    assert {a["id"] for a in err["actions"]} == {"open_settings", "analyze_action"}
    # The offered fallback works
    job2 = _analyze(client, pid, mode="action")
    assert client.get(f"/api/projects/{pid}").json()["project"]["analysis_mode"] == "action"
    assert job2["status"] == "done"


def test_face_model_download_job(client: Any) -> None:
    """Downloads the 0.3 MB MediaPipe face model from Google's official storage (needs internet)."""
    import pytest

    r = client.post("/api/models/download", json={"kind": "faces", "id": "face_detector"})
    job = wait_job(r.json()["job_id"], 120)
    if job["status"] == "error" and job["error"]["code"] == "download_failed":
        pytest.skip("No internet access to the model host")
    assert job["status"] == "done", job
    m = client.get("/api/models").json()
    assert next(x for x in m["faces"] if x["id"] == "face_detector")["installed"]
    client.delete("/api/models/faces/face_detector")
    assert not next(x for x in client.get("/api/models").json()["faces"] if x["id"] == "face_detector")["installed"]
