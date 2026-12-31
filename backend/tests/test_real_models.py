r"""End-to-end with the REAL speech model, REAL language model and a real export.

Skipped automatically when the models are not installed (they could not be
downloaded in the build environment). Run on your own computer after setup:
    .venv\Scripts\python -m pytest backend/tests/test_real_models.py -s
Set VIRALCUT_REAL_VIDEO to a short talking video of your own.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import pytest

from viralcut.analysis import llm, pipeline
from viralcut.analysis.transcribe import model_installed
from viralcut.core import settings


@pytest.fixture()
def real_client(data_root: Path) -> Any:
    from fastapi.testclient import TestClient

    from viralcut.core.jobs import manager
    from viralcut.main import create_app

    src_models = Path(os.environ.get("VIRALCUT_MODELS", ""))
    if src_models.exists():
        import shutil

        shutil.copytree(src_models, data_root / "models", dirs_exist_ok=True)
    pipeline.make_transcriber = pipeline._default_transcriber
    pipeline.make_llm = pipeline._default_llm
    with TestClient(create_app()) as c:
        yield c
    manager.stop()


def test_real_speech_and_language_model(real_client: Any) -> None:
    video = os.environ.get("VIRALCUT_REAL_VIDEO")
    st = settings.load()
    if not video or not model_installed(st.speech_model):
        pytest.skip("Needs VIRALCUT_REAL_VIDEO and an installed speech model (VIRALCUT_MODELS=path to data/models)")
    if not llm.model_present(llm.ollama_status(st.ollama_url), st.llm_model):
        pytest.skip("Needs Ollama running with the language model pulled")
    from conftest import upload, wait_job

    r = upload(real_client, Path(video))
    pid = r.json()["project"]["id"]
    assert wait_job(r.json()["job_id"], 3600)["status"] == "done"
    job = wait_job(real_client.post(f"/api/projects/{pid}/analyze", json={"length": "auto"}).json()["job_id"], 7200)
    assert job["status"] == "done", job
    p = real_client.get(f"/api/projects/{pid}").json()["project"]
    assert p["analysis_mode"] == "ai" and p["has_transcript"]
    clips = real_client.get(f"/api/projects/{pid}/clips").json()["clips"]
    assert clips
    ex = wait_job(real_client.post(f"/api/clips/{clips[0]['id']}/export", json={}).json()["job_id"], 3600)
    assert ex["status"] == "done", ex
    print("\nlog:", *[e["m"] for e in job["log"]], sep="\n  ")
