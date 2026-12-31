"""Shared helpers for API routes: ID checks and JSON shapes."""

from __future__ import annotations

import re
from typing import Any

from ..analysis.transcript import build_sentences
from ..core import db
from ..core.errors import UserError

ID_RE = re.compile(r"^[0-9a-f]{32}$")


def check_id(value: str) -> str:
    """IDs are generated hex strings. Anything else is refused, which blocks path traversal."""
    if not ID_RE.match(value or ""):
        raise UserError("Not found", "That item does not exist.", "Go back and try again.", code="not_found",
                        status=404)
    return value


def get_project(s: Any, pid: str) -> db.Project:
    p = s.get(db.Project, check_id(pid))
    if p is None:
        raise UserError("Project not found", "It may have been deleted.", "Open My Projects.", code="not_found",
                        status=404)
    return p


def get_clip(s: Any, cid: str) -> db.Clip:
    c = s.get(db.Clip, check_id(cid))
    if c is None:
        raise UserError("Clip not found", "It may have been deleted.", "Go back to the project.", code="not_found",
                        status=404)
    return c


def project_out(p: db.Project, clips: int | None = None) -> dict[str, Any]:
    return {
        "id": p.id,
        "name": p.name,
        "status": p.status,
        "created_at": p.created_at.isoformat() if p.created_at else None,
        "updated_at": p.updated_at.isoformat() if p.updated_at else None,
        "source_name": p.source_name,
        "size_bytes": p.size_bytes,
        "duration": p.duration,
        "width": p.width,
        "height": p.height,
        "fps": p.fps,
        "vfr": p.vfr,
        "has_audio": p.has_audio,
        "video_codec": p.video_codec,
        "audio_codec": p.audio_codec,
        "needs_preview": p.needs_preview,
        "preview_ready": p.preview_ready,
        "rights_confirmed": p.rights_confirmed,
        "rights_confirmed_at": p.rights_confirmed_at.isoformat() if p.rights_confirmed_at else None,
        "youtube": p.youtube,
        "options": p.options or {},
        "language": p.language,
        "analysis_mode": p.analysis_mode,
        "has_transcript": bool(p.transcript),
        "transcript_edited": p.transcript_edited,
        "notes": p.notes or [],
        "error": p.error,
        "clip_count": clips,
    }


def clip_out(c: db.Clip) -> dict[str, Any]:
    return {
        "id": c.id,
        "project_id": c.project_id,
        "start": c.start,
        "end": c.end,
        "duration": round(c.end - c.start, 2),
        "orig_start": c.orig_start,
        "orig_end": c.orig_end,
        "text": c.text,
        "title": c.title,
        "title_options": c.title_options or [],
        "description": c.description,
        "hashtags": c.hashtags or [],
        "hooks": c.hooks or [],
        "hook": c.hook,
        "score": c.score,
        "score_items": c.score_items or [],
        "reason": c.reason,
        "category": c.category,
        "mode": c.mode,
        "status": c.status,
        "edit": c.edit or {},
        "can_undo": bool(c.edit_history),
        "can_redo": bool(c.edit_future),
        "export": c.export,
        "rank": c.rank,
        "created_at": c.created_at.isoformat() if c.created_at else None,
        "updated_at": c.updated_at.isoformat() if c.updated_at else None,
    }


def transcript_out(p: db.Project) -> dict[str, Any]:
    t = p.transcript or {}
    words = t.get("words", [])
    sents = build_sentences(words)
    return {
        "language": t.get("language", ""),
        "language_probability": t.get("language_probability"),
        "confidence": t.get("confidence"),
        "model": t.get("model"),
        "edited": p.transcript_edited,
        "has_word_timing": t.get("has_word_timing", False),
        "sentences": [s.to_dict() | {"low_confidence": _low(words[s.w0: s.w1 + 1])} for s in sents],
        "words": words,
    }


def _low(ws: list[dict[str, Any]]) -> bool:
    ps = [w.get("p", 1.0) for w in ws if not w.get("edited")]
    return bool(ps) and sum(ps) / len(ps) < 0.6
