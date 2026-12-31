"""AI models: what each one costs to download and run, and its license.

Nothing is downloaded until the user agrees in the setup screen.
"""

from __future__ import annotations

import shutil
import urllib.request
from pathlib import Path
from typing import Any

from .. import config
from ..analysis import llm
from ..analysis.transcribe import model_installed, whisper_dir
from .errors import UserError
from .jobs import JobContext, register

SPEECH_MODELS: dict[str, dict[str, Any]] = {
    "base": {"label": "Base (faster)", "download_mb": 145, "ram_gb": 1.0, "recommended": False,
             "license": "MIT (commercial use allowed)", "note": "Fastest, less accurate, weaker for Bangla"},
    "small": {"label": "Small (recommended)", "download_mb": 484, "ram_gb": 1.5, "recommended": True,
              "license": "MIT (commercial use allowed)", "note": "Good balance for an 8 GB laptop"},
    "medium": {"label": "Medium (better quality)", "download_mb": 1530, "ram_gb": 3.5, "recommended": False,
               "license": "MIT (commercial use allowed)",
               "note": "Best quality here, but slow and needs about 3.5 GB of free memory"},
}

FACE_MODELS: dict[str, dict[str, Any]] = {
    "face_detector": {
        "file": "blaze_face_short_range.tflite",
        "url": "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/latest/"
               "blaze_face_short_range.tflite",
        "download_mb": 0.3, "license": "Apache 2.0 (commercial use allowed)", "label": "Face Detector",
    },
    "face_landmarker": {
        "file": "face_landmarker.task",
        "url": "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/latest/"
               "face_landmarker.task",
        "download_mb": 3.7, "license": "Apache 2.0 (commercial use allowed)", "label": "Face Landmarker",
    },
}


def mediapipe_dir() -> Path:
    d = config.paths().models / "mediapipe"
    d.mkdir(parents=True, exist_ok=True)
    return d


def face_model_path(key: str) -> Path | None:
    p = mediapipe_dir() / FACE_MODELS[key]["file"]
    return p if p.exists() and p.stat().st_size > 1000 else None


def status(ollama_url: str) -> dict[str, Any]:
    ost = llm.ollama_status(ollama_url)
    return {
        "speech": [{"id": k, **v, "installed": model_installed(k)} for k, v in SPEECH_MODELS.items()],
        "llm": [{"id": k, **v, "installed": llm.model_present(ost, k)} for k, v in llm.MODELS.items()],
        "faces": [{"id": k, **{x: y for x, y in v.items() if x != "url"}, "installed": face_model_path(k) is not None}
                  for k, v in FACE_MODELS.items()],
        "ollama": {"running": ost["running"]},
    }


def _download(url: str, dst: Path, ctx: JobContext, label: str) -> None:
    tmp = dst.with_suffix(dst.suffix + ".part")
    with urllib.request.urlopen(url, timeout=60) as r, open(tmp, "wb") as f:  # noqa: S310 - fixed official URL
        total = int(r.headers.get("Content-Length") or 0)
        got = 0
        while True:
            ctx.check_cancel()
            chunk = r.read(1 << 16)
            if not chunk:
                break
            f.write(chunk)
            got += len(chunk)
            if total:
                ctx.progress(100 * got / total, f"Downloaded {got / 1e6:.1f} of {total / 1e6:.1f} MB of {label}")
    tmp.replace(dst)


@register("download", ["download"])
def download(ctx: JobContext) -> dict[str, Any]:
    kind, mid = ctx.payload.get("kind"), ctx.payload.get("id")
    ctx.stage("download", "Starting the download")
    try:
        if kind == "faces" and mid in FACE_MODELS:
            m = FACE_MODELS[mid]
            _download(m["url"], mediapipe_dir() / m["file"], ctx, m["label"])
        elif kind == "speech" and mid in SPEECH_MODELS:
            from faster_whisper import download_model

            ctx.progress(1, f"Downloading the {mid} speech model (about {SPEECH_MODELS[mid]['download_mb']} MB). "
                            "Exact progress is not available for this download.")
            target = whisper_dir() / mid
            part = whisper_dir() / f"{mid}.part"
            part.mkdir(parents=True, exist_ok=True)
            download_model(mid, output_dir=str(part))
            if target.exists():
                shutil.rmtree(target, ignore_errors=True)
            part.replace(target)
        elif kind == "llm" and mid in llm.MODELS:
            from . import settings

            url = settings.load().ollama_url
            if not llm.ollama_status(url)["running"]:
                raise UserError("Ollama is not running", "The language model is downloaded through Ollama.",
                                "Install and start Ollama (see the README), then try again.", code="no_ollama")
            llm.pull(url, mid, lambda pct, st: ctx.progress(pct, f"Ollama: {st} {pct:.0f}%"),
                     lambda: ctx.cancelled)
        else:
            raise UserError("Unknown model", "That model is not in ViralCut's list.", "Pick a model from Settings.")
    except UserError:
        raise
    except Exception as e:  # noqa: BLE001
        if ctx.cancelled:
            raise
        raise UserError("The download failed", "The model could not be downloaded. You may be offline.",
                        "Check your internet connection and try again.", details=str(e), code="download_failed") from e
    ctx.stage_done("download", "Downloaded")
    return {"message": "Downloaded"}


def delete_model(kind: str, mid: str, ollama_url: str) -> None:
    if kind == "speech" and mid in SPEECH_MODELS:
        shutil.rmtree(whisper_dir() / mid, ignore_errors=True)
        for p in whisper_dir().glob(f"models--Systran--faster-whisper-{mid}"):
            shutil.rmtree(p, ignore_errors=True)
    elif kind == "faces" and mid in FACE_MODELS:
        p = mediapipe_dir() / FACE_MODELS[mid]["file"]
        p.unlink(missing_ok=True)
    elif kind == "llm" and mid in llm.MODELS:
        import json

        req = urllib.request.Request(ollama_url.rstrip("/") + "/api/delete", data=json.dumps({"model": mid}).encode(),
                                     headers={"Content-Type": "application/json"}, method="DELETE")
        llm._open(req, 20)
    else:
        raise UserError("Unknown model", "That model is not in ViralCut's list.", "Pick a model from Settings.")
