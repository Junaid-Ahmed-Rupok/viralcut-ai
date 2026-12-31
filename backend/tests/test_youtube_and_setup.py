"""YouTube details (oEmbed mocked: tests never call YouTube), setup checks and model list."""

from __future__ import annotations

import io
import json
import urllib.error
from typing import Any

import pytest

from viralcut.importers import youtube


class _Resp(io.BytesIO):
    def __enter__(self) -> "_Resp":
        return self

    def __exit__(self, *a: Any) -> None:
        return None


def test_oembed_details(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[str] = []

    def fake(url: str, timeout: float = 0) -> _Resp:
        seen.append(url)
        return _Resp(json.dumps({"title": "My talk", "author_name": "Junaid", "thumbnail_url": "https://i.ytimg.com/x.jpg"}).encode())

    monkeypatch.setattr(youtube.urllib.request, "urlopen", fake)
    d = youtube.YouTubeDetails().describe("https://youtu.be/dQw4w9WgXcQ?si=1")
    assert d["title"] == "My talk" and d["channel"] == "Junaid" and d["id"] == "dQw4w9WgXcQ"
    assert seen[0].startswith("https://www.youtube.com/oembed?") and "duration" not in d


def test_oembed_errors(monkeypatch: pytest.MonkeyPatch) -> None:
    def notfound(url: str, timeout: float = 0) -> None:
        raise urllib.error.HTTPError(url, 404, "nf", {}, None)  # type: ignore[arg-type]

    monkeypatch.setattr(youtube.urllib.request, "urlopen", notfound)
    with pytest.raises(youtube.UserError) as e:
        youtube.YouTubeDetails().describe("https://www.youtube.com/watch?v=dQw4w9WgXcQ")
    assert e.value.code == "youtube_unavailable"

    def offline(url: str, timeout: float = 0) -> None:
        raise urllib.error.URLError("no network")

    monkeypatch.setattr(youtube.urllib.request, "urlopen", offline)
    with pytest.raises(youtube.UserError) as e:
        youtube.YouTubeDetails().describe("https://www.youtube.com/shorts/dQw4w9WgXcQ")
    assert e.value.code == "offline"
    with pytest.raises(youtube.UserError):
        youtube.YouTubeDetails().describe("https://vimeo.com/123")


def test_setup_check_and_models(client: Any) -> None:
    c = client.get("/api/system/check").json()
    ids = {x["id"] for x in c["checks"]}
    assert {"ffmpeg", "libass", "ollama", "memory", "disk"} <= ids
    m = c["models"]
    small = next(x for x in m["speech"] if x["id"] == "small")
    assert small["recommended"] and small["download_mb"] and "MIT" in small["license"]
    assert any(x["id"] == "qwen3:1.7b" and x["download_gb"] == 1.4 for x in m["llm"])
    # Nothing is downloaded until the user asks.
    assert not any(x["installed"] for x in m["speech"])


def test_project_rename_search_delete(client: Any, media: dict[str, Any]) -> None:
    from conftest import upload, wait_job

    r = upload(client, media["talk"])
    pid = r.json()["project"]["id"]
    wait_job(r.json()["job_id"])
    assert client.patch(f"/api/projects/{pid}", json={"name": "Podcast 12"}).json()["project"]["name"] == "Podcast 12"
    assert [p["id"] for p in client.get("/api/projects?q=podcast").json()["projects"]] == [pid]
    assert client.get("/api/projects?q=zzz").json()["projects"] == []
    yt = {"id": "dQw4w9WgXcQ", "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "title": "T", "channel": "C"}
    assert client.patch(f"/api/projects/{pid}", json={"youtube": yt}).json()["project"]["youtube"]["title"] == "T"
    assert client.delete(f"/api/projects/{pid}").json()["deleted"]
    assert client.get(f"/api/projects/{pid}").status_code == 404
