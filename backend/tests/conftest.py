"""Test fixtures. Test videos are generated with FFmpeg; the face clip is built from
a public domain photograph (see tests/MEDIA_SOURCES.md)."""

from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path
from typing import Any, Iterator

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from viralcut import config  # noqa: E402
from viralcut.analysis import llm, pipeline  # noqa: E402
from viralcut.core import db  # noqa: E402
from viralcut.core.jobs import manager  # noqa: E402

FFMPEG = "ffmpeg"

SCRIPT = [
    "Have you ever wondered why most people never finish what they start?",
    "I did, for years.",
    "Here is the truth that nobody tells you.",
    "Motivation is not the secret.",
    "The secret is making the first step so small that you cannot fail.",
    "In 2019 I wrote just 50 words a day.",
    "By the end of the year I had a whole book.",
    "That is the power of tiny habits!",
    "Now let me explain how it works.",
    "Your brain resists big changes because they feel dangerous.",
    "Small changes slip past that alarm.",
    "So the first rule is simple.",
    "Make it so easy that saying no feels silly.",
    "The second rule is to track it every day.",
    "And the third rule is to never miss twice.",
    "Missing once is an accident.",
    "Missing twice is the start of a new habit.",
    "What happens when you get bored?",
    "Boredom is actually a sign that the habit is working.",
    "Most people quit right there, and that is the biggest mistake.",
    "Let me tell you a story about my friend Sam.",
    "Sam wanted to run a marathon but hated running.",
    "He started with one minute a day.",
    "Six months later he finished his first race.",
    "He cried at the finish line!",
    "So what is stopping you from starting today?",
    "Nothing, if the step is small enough.",
    "Try it for one week and see what changes.",
    "You will be surprised.",
    "Thanks for listening.",
]


def varied_script(n: int = 600, seed: int = 7) -> list[str]:
    """Many different sentences (for long benchmark videos), built from the script's own words."""
    import random

    rng = random.Random(seed)
    vocab = sorted({w.strip("?.!,") for line in SCRIPT for w in line.split()})
    out = []
    for i in range(n):
        k = rng.randint(6, 16)
        words = [rng.choice(vocab) for _ in range(k)]
        if i % 7 == 0:
            words.insert(0, "Why")
        out.append(" ".join(words) + ("?" if i % 7 == 0 else "!" if i % 11 == 0 else "."))
    return out


class FakeTranscriber:
    """Lays the script out at 2.6 words per second with pauses between sentences."""

    model_name = "fake"

    def __init__(self, script: list[str] | None = None, rate: float = 2.6) -> None:
        self.script = script or SCRIPT
        self.rate = rate
        self.closed = False

    def transcribe(self, audio: np.ndarray, language: str | None) -> tuple[list[dict[str, Any]], list[dict[str, Any]], str, float]:
        dur = len(audio) / 16000
        words: list[dict[str, Any]] = []
        t = 0.4
        k = 0
        while t < dur - 2:
            sent = self.script[k % len(self.script)]
            k += 1
            for tok in sent.split():
                d = 1 / self.rate
                if t + d > dur - 0.3:
                    break
                words.append({"w": tok, "s": round(t, 3), "e": round(t + d * 0.85, 3), "p": 0.93})
                t += d
            t += 0.6
        return words, [{"s": 0.0, "e": dur, "text": "", "avg_logprob": -0.2, "no_speech": 0.01}], "en", 0.99

    def close(self) -> None:
        self.closed = True


class FakeLLM:
    model = "fake-llm"

    def __init__(self, invalid_first: bool = False) -> None:
        self.calls: list[str] = []
        self.unloaded = False
        self.invalid_first = invalid_first

    def chat_json(self, schema: Any, system: str, user: str) -> Any:
        self.calls.append(schema.__name__)
        if schema is llm.MomentList:
            nums = [int(n) for n in re.findall(r"^\[(\d+)\]", user, re.M)]
            lo, hi = min(nums), max(nums)
            moments = []
            for a in range(lo, hi - 5, 9):
                moments.append({"start_sentence": a, "end_sentence": min(hi, a + 7), "category": "explanation",
                                "reason": "Clear explanation"})
            # One made-up range outside the window must be ignored.
            moments.append({"start_sentence": hi + 50, "end_sentence": hi + 60, "category": "fact", "reason": "x"})
            return schema.model_validate({"moments": moments})
        if schema is llm.ScoreAnswer:
            r = {k: 4 for k in llm.Ratings.model_fields}
            return schema.model_validate({"ratings": r, "reasons": {k: "Good" for k in r}})
        if schema is llm.TitleAnswer:
            return schema.model_validate({
                "titles": ["Why tiny habits win", "Made 9000 dollars with habits", "The secret nobody tells you",
                           "How Elon builds habits", "Never miss twice"],
                "description": "Tiny habits explained. He earned 500 dollars.",
                "hashtags": ["#habits", "#TinyHabits", "#money"],
                "hooks": ["The secret is making the first step small", "Quoted \"never seen this\" line"],
            })
        raise AssertionError(schema)

    def unload(self) -> None:
        self.unloaded = True


def gen(args: list[str], out: Path) -> Path:
    subprocess.run([FFMPEG, "-hide_banner", "-v", "error", "-y", *args, str(out)], check=True, timeout=300)
    return out


@pytest.fixture(scope="session")
def media(tmp_path_factory: pytest.TempPathFactory) -> dict[str, Path]:
    d = tmp_path_factory.mktemp("media")
    m: dict[str, Path] = {}
    # 80 s, 1280x720, speech-like tone bursts so silence detection has real gaps.
    m["talk"] = gen(["-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=80",
                     "-f", "lavfi", "-i", "sine=frequency=220:duration=80,volume='if(lt(mod(t,3),2.4),1,0.02)':eval=frame",
                     "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest"],
                    d / "talk.mp4")
    m["noaudio"] = gen(["-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=25:duration=40", "-c:v", "libx264",
                        "-preset", "ultrafast", "-pix_fmt", "yuv420p"], d / "noaudio.mp4")
    m["mkv"] = gen(["-f", "lavfi", "-i", "testsrc=size=640x360:rate=24:duration=20", "-f", "lavfi", "-i",
                    "sine=frequency=330:duration=20", "-c:v", "mpeg4", "-c:a", "mp3", "-shortest"], d / "old.mkv")
    m["corrupt"] = d / "broken.mp4"
    m["corrupt"].write_bytes(b"\x00\x00\x00\x18ftypmp42" + bytes(range(256)) * 40)
    m["textfile"] = d / "notes.mp4"
    m["textfile"].write_text("this is not a video")
    import matplotlib

    face = Path(matplotlib.get_data_path()) / "sample_data" / "grace_hopper.jpg"
    # A 1920x1080 frame with the portrait moving left to right: one clear face to follow.
    m["face"] = gen(["-loop", "1", "-i", str(face), "-f", "lavfi", "-i", "sine=frequency=200:duration=12",
                     "-filter_complex",
                     "color=c=0x223344:s=1920x1080:d=12[bg];[0:v]scale=-2:900[f];"
                     "[bg][f]overlay=x='100+t*80':y=90:shortest=1,format=yuv420p[v]",
                     "-map", "[v]", "-map", "1:a", "-t", "12", "-r", "25", "-c:v", "libx264", "-preset", "ultrafast",
                     "-c:a", "aac"], d / "face.mp4")
    m["twofaces"] = gen(["-loop", "1", "-i", str(face), "-f", "lavfi", "-i", "sine=frequency=200:duration=8",
                         "-filter_complex",
                         "color=c=0x223344:s=1920x1080:d=8[bg];[0:v]scale=-2:700,split[a][b];"
                         "[bg][a]overlay=x=60:y=190:shortest=1[t];[t][b]overlay=x=1300:y=190,format=yuv420p[v]",
                         "-map", "[v]", "-map", "1:a", "-t", "8", "-r", "25", "-c:v", "libx264", "-preset",
                         "ultrafast", "-c:a", "aac"], d / "twofaces.mp4")
    return m


@pytest.fixture()
def data_root(tmp_path: Path) -> Iterator[Path]:
    db.dispose()
    config.set_root(tmp_path / "data")
    db.init()
    yield tmp_path / "data"
    db.dispose()


@pytest.fixture()
def fakes(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    state: dict[str, Any] = {"transcribers": [], "llm": None}

    def tf(model: str, device: str) -> FakeTranscriber:
        t = FakeTranscriber()
        state["transcribers"].append(t)
        return t

    monkeypatch.setattr(pipeline, "make_transcriber", tf)
    monkeypatch.setattr(pipeline, "make_llm", lambda m, u: state["llm"])
    return state


@pytest.fixture()
def client(data_root: Path, fakes: dict[str, Any]) -> Iterator[Any]:
    from fastapi.testclient import TestClient

    from viralcut.main import create_app

    app = create_app(start_jobs=True)
    with TestClient(app) as c:
        yield c
    manager.stop()


def upload(client: Any, path: Path, rights: bool = True) -> Any:
    with open(path, "rb") as f:
        data = f.read()
    return client.post(f"/api/uploads?rights={'1' if rights else '0'}", content=data,
                       headers={"x-filename": path.name, "content-type": "application/octet-stream"})


def wait_job(job_id: str, timeout: float = 300) -> dict[str, Any]:
    return manager.wait(job_id, timeout)
