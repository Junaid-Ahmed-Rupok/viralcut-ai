"""Speech to text with faster-whisper, in resumable chunks.

The audio is cut into chunks of about five minutes at quiet points. Each
chunk's result is saved as soon as it is done, so an interrupted job picks up
at the next chunk instead of starting over.
"""

from __future__ import annotations

import gc
import json
import time
import wave
from pathlib import Path
from typing import TYPE_CHECKING, Any, Protocol

import numpy as np

from .. import config
from ..core.errors import UserError
from ..video.ffmpeg import mmss

if TYPE_CHECKING:
    from ..core.jobs import JobContext

SR = 16000
CHUNK_SEC = 300.0
SEARCH_SEC = 15.0


class Transcriber(Protocol):
    model_name: str

    def transcribe(self, audio: np.ndarray, language: str | None) -> tuple[list[dict[str, Any]], list[dict[str, Any]], str, float]:
        """Returns (words, segments, language, language_probability), times relative to the chunk."""
        ...

    def close(self) -> None: ...


def whisper_dir() -> Path:
    return config.paths().models / "whisper"


def model_path(name: str) -> Path | None:
    """A model folder with model.bin: either a plain folder (data/models/whisper/small)
    or the Hugging Face cache layout."""
    d = whisper_dir()
    plain = d / name
    if (plain / "model.bin").exists():
        return plain
    if d.exists():
        for p in d.glob(f"models--Systran--faster-whisper-{name}/snapshots/*/model.bin"):
            if p.exists():
                return p.parent
    return None


def model_installed(name: str) -> bool:
    return model_path(name) is not None


def _gpu_available() -> bool:
    try:
        import ctranslate2

        return ctranslate2.get_cuda_device_count() > 0
    except Exception:
        return False


class WhisperTranscriber:
    def __init__(self, model_name: str, device_pref: str = "auto") -> None:
        from faster_whisper import WhisperModel

        self.model_name = model_name
        use_gpu = device_pref in ("auto", "gpu") and _gpu_available()
        device = "cuda" if use_gpu else "cpu"
        compute = "int8_float16" if use_gpu else "int8"
        local = model_path(model_name)
        try:
            self._model = WhisperModel(
                str(local) if local else model_name,
                device=device,
                compute_type=compute,
                download_root=str(whisper_dir()),
                local_files_only=True,
            )
        except Exception as e:  # noqa: BLE001
            raise UserError(
                "The speech model is not installed",
                f"The '{model_name}' speech model has not been downloaded yet.",
                "Open Settings, AI, and download the speech model. Or analyse without speech for Action moments.",
                details=str(e),
                code="no_speech_model",
                actions=[{"id": "open_settings", "label": "Open Settings"},
                         {"id": "analyze_action", "label": "Analyse without speech"}],
            ) from e

    def transcribe(self, audio: np.ndarray, language: str | None) -> tuple[list[dict[str, Any]], list[dict[str, Any]], str, float]:
        segs, info = self._model.transcribe(
            audio,
            language=language or None,
            vad_filter=True,
            word_timestamps=True,
            beam_size=1,  # greedy decoding: much faster on a laptop processor
            condition_on_previous_text=False,
        )
        words: list[dict[str, Any]] = []
        segments: list[dict[str, Any]] = []
        for seg in segs:
            segments.append({"s": round(seg.start, 3), "e": round(seg.end, 3), "text": seg.text.strip(),
                             "avg_logprob": round(seg.avg_logprob, 3), "no_speech": round(seg.no_speech_prob, 3)})
            for w in seg.words or []:
                tok = w.word.strip()
                if tok:
                    words.append({"w": tok, "s": round(w.start, 3), "e": round(w.end, 3),
                                  "p": round(w.probability, 3)})
        return words, segments, info.language, float(info.language_probability)

    def close(self) -> None:
        del self._model
        gc.collect()


def _read_wav(path: Path) -> tuple[wave.Wave_read, int]:
    wf = wave.open(str(path), "rb")
    if wf.getframerate() != SR or wf.getnchannels() != 1 or wf.getsampwidth() != 2:
        wf.close()
        raise ValueError("expected 16 kHz mono 16-bit WAV")
    return wf, wf.getnframes()


def plan_chunks(path: Path) -> list[tuple[float, float]]:
    """Chunk boundaries placed at the quietest 50 ms near each 5-minute mark."""
    wf, n = _read_wav(path)
    total = n / SR
    bounds = [0.0]
    try:
        t = CHUNK_SEC
        while t < total - 30:
            a = max(0.0, t - SEARCH_SEC)
            wf.setpos(int(a * SR))
            seg = np.frombuffer(wf.readframes(int(2 * SEARCH_SEC * SR)), dtype=np.int16).astype(np.float32)
            win = int(0.05 * SR)
            if len(seg) > win * 2:
                k = len(seg) // win
                rms = np.sqrt((seg[: k * win].reshape(k, win) ** 2).mean(axis=1))
                best = a + (int(np.argmin(rms)) + 0.5) * 0.05
            else:
                best = t
            bounds.append(round(best, 3))
            t = best + CHUNK_SEC
    finally:
        wf.close()
    bounds.append(total)
    return [(bounds[i], bounds[i + 1]) for i in range(len(bounds) - 1)]


def load_chunk(path: Path, start: float, end: float) -> np.ndarray:
    wf, _ = _read_wav(path)
    try:
        wf.setpos(int(start * SR))
        raw = wf.readframes(int((end - start) * SR))
    finally:
        wf.close()
    return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0


def transcribe_file(
    audio_path: Path,
    work_dir: Path,
    transcriber_factory: Any,
    language: str | None,
    ctx: "JobContext | None" = None,
) -> dict[str, Any]:
    chunks = plan_chunks(audio_path)
    total = chunks[-1][1] if chunks else 0.0
    cdir = work_dir / "transcript_chunks"
    cdir.mkdir(parents=True, exist_ok=True)
    done_sec = 0.0
    model: Transcriber | None = None
    detected_lang = language or ""
    lang_prob = 1.0 if language else 0.0
    t_start = time.monotonic()
    processed_now = 0.0
    try:
        for idx, (a, b) in enumerate(chunks):
            out = cdir / f"{idx:04d}.json"
            if out.exists():
                done_sec = b
                data = json.loads(out.read_text("utf-8"))
                detected_lang = detected_lang or data.get("language", "")
                continue
            if ctx:
                ctx.check_cancel()
            if model is None:
                model = transcriber_factory()
            audio = load_chunk(audio_path, a, b)
            words, segs, lang, prob = model.transcribe(audio, language or (detected_lang or None))
            del audio
            if not detected_lang:
                detected_lang, lang_prob = lang, prob
            for w in words:
                w["s"] = round(w["s"] + a, 3)
                w["e"] = round(w["e"] + a, 3)
            for sg in segs:
                sg["s"] = round(sg["s"] + a, 3)
                sg["e"] = round(sg["e"] + a, 3)
            tmp = out.with_suffix(".part")
            tmp.write_text(json.dumps({"start": a, "end": b, "words": words, "segments": segs,
                                       "language": lang, "language_probability": prob}), "utf-8")
            tmp.replace(out)
            done_sec = b
            processed_now += b - a
            if ctx:
                elapsed = time.monotonic() - t_start
                speed = processed_now / elapsed if elapsed > 0 else 0
                eta = (total - done_sec) / speed if speed > 0 else None
                ctx.progress(100 * done_sec / total if total else 100,
                             f"Transcribed {mmss(done_sec)} of {mmss(total)}", eta=eta)
                ctx.emit({"event": "transcribed", "until": done_sec})
    finally:
        if model is not None:
            model.close()
    words_all: list[dict[str, Any]] = []
    segs_all: list[dict[str, Any]] = []
    probs: list[float] = []
    for idx in range(len(chunks)):
        data = json.loads((cdir / f"{idx:04d}.json").read_text("utf-8"))
        words_all.extend(data["words"])
        segs_all.extend(data["segments"])
        if data.get("language_probability"):
            probs.append(float(data["language_probability"]))
    words_all.sort(key=lambda w: w["s"])
    confidence = float(np.mean([w.get("p", 0) for w in words_all])) if words_all else 0.0
    return {
        "language": detected_lang,
        "language_probability": round(lang_prob or (probs[0] if probs else 0.0), 3),
        "confidence": round(confidence, 3),
        "words": words_all,
        "segments": segs_all,
        "has_word_timing": bool(words_all),
        "duration": total,
    }
