"""YouTube links: details only, never a download.

YouTube's terms do not allow downloading unless YouTube permits it, and no
app can check automatically whether someone has the rights to a video. So
ViralCut shows the title, channel and thumbnail from YouTube's public oEmbed
address, and asks the user to drop in the original file of their own video
(from YouTube Studio or Google Takeout). Import methods sit behind the
ImportProvider interface so an authorised method could be added later.
"""

from __future__ import annotations

import json
import re
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Protocol

from ..core.errors import UserError

ID = r"([A-Za-z0-9_-]{11})"
PATTERNS = [
    re.compile(rf"^https?://(?:www\.|m\.|music\.)?youtube\.com/watch\?(?:.*&)?v={ID}(?:[&#].*)?$"),
    re.compile(rf"^https?://youtu\.be/{ID}(?:[?&#].*)?$"),
    re.compile(rf"^https?://(?:www\.|m\.)?youtube\.com/shorts/{ID}(?:[/?&#].*)?$"),
    re.compile(rf"^https?://(?:www\.|m\.)?youtube\.com/live/{ID}(?:[/?&#].*)?$"),
    re.compile(rf"^https?://(?:www\.|m\.)?youtube\.com/embed/{ID}(?:[/?&#].*)?$"),
]


class ImportProvider(Protocol):
    """A way of getting a video into a project. Local files are the main one."""

    name: str

    def describe(self, ref: str) -> dict[str, Any]: ...


def video_id(url: str) -> str | None:
    url = url.strip()
    for p in PATTERNS:
        m = p.match(url)
        if m:
            return m.group(1)
    return None


def kind(url: str) -> str:
    if "/shorts/" in url:
        return "short"
    if "/live/" in url:
        return "live"
    if "youtu.be/" in url:
        return "short_link"
    return "standard"


class YouTubeDetails:
    name = "youtube_details"

    def describe(self, ref: str, timeout: float = 8.0) -> dict[str, Any]:
        vid = video_id(ref)
        if not vid:
            raise UserError(
                "That is not a YouTube video link",
                "ViralCut recognises standard, short (youtu.be), Shorts and live links.",
                "Copy the link from the video's Share button and paste it again.",
                code="invalid_link",
            )
        canonical = f"https://www.youtube.com/watch?v={vid}"
        q = urllib.parse.urlencode({"url": canonical, "format": "json"})
        try:
            with urllib.request.urlopen(f"https://www.youtube.com/oembed?{q}", timeout=timeout) as r:  # noqa: S310
                data = json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            if e.code in (401, 403, 404):
                raise UserError("YouTube would not share this video's details",
                                "The video may be private, removed or not embeddable.",
                                "Check the link, or drop in the video file instead.",
                                code="youtube_unavailable") from e
            raise UserError("Could not reach YouTube", f"YouTube answered with error {e.code}.",
                            "Try again later, or drop in the video file instead.", code="youtube_error") from e
        except (urllib.error.URLError, TimeoutError, OSError) as e:
            raise UserError("Could not reach YouTube", "You may be offline. Link previews are the one feature that "
                            "needs the internet.", "Drop in the video file instead.", code="offline") from e
        return {
            "id": vid,
            "url": canonical,
            "kind": kind(ref),
            "title": str(data.get("title", ""))[:300],
            "channel": str(data.get("author_name", ""))[:200],
            "channel_url": str(data.get("author_url", ""))[:300],
            "thumbnail": str(data.get("thumbnail_url", ""))[:500],
        }
