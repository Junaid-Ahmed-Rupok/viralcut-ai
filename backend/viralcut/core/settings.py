"""User settings with recommended defaults.

Each default is the choice that suits an 8 GB laptop with no graphics card.
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field

from . import db


class Settings(BaseModel):
    # General
    theme: str = Field("dark", pattern="^(dark|light|system)$")
    ui_language: str = Field("en", pattern="^(en|bn)$")
    export_folder: str = ""  # empty = data/exports
    # AI
    speech_model: str = Field("small", pattern="^(base|small|medium)$")
    llm_model: str = Field("qwen3:1.7b", pattern="^(qwen3:1\\.7b|qwen3:4b)$")
    device: str = Field("auto", pattern="^(auto|cpu|gpu)$")
    ollama_url: str = "http://127.0.0.1:11434"
    speaker_labels: bool = False
    # Video
    default_length: str = Field("auto", pattern="^(auto|15|30|45|60|90)$")
    aspect: str = Field("9:16", pattern="^(9:16|1:1|16:9)$")
    quality: str = Field("high", pattern="^(standard|high|maximum)$")
    # Limits
    max_upload_gb: float = Field(4.0, ge=0.1, le=64)
    max_duration_hours: float = Field(2.0, ge=0.05, le=12)
    ffmpeg_path: str = ""  # empty = find on PATH


RECOMMENDED: dict[str, Any] = Settings().model_dump()

# Keys that are secrets: stored in the database, never sent to the browser.
SECRET_KEYS = {"hf_token"}


def load() -> Settings:
    with db.session() as s:
        rows = {r.key: r.value for r in s.query(db.Setting).all() if r.key not in SECRET_KEYS}
    merged = {**RECOMMENDED, **{k: v for k, v in rows.items() if k in RECOMMENDED}}
    try:
        return Settings(**merged)
    except Exception:
        return Settings()


def save(changes: dict[str, Any]) -> Settings:
    current = load().model_dump()
    current.update({k: v for k, v in changes.items() if k in RECOMMENDED})
    validated = Settings(**current)
    with db.session() as s:
        for k, v in validated.model_dump().items():
            row = s.get(db.Setting, k)
            if row is None:
                s.add(db.Setting(key=k, value=v))
            else:
                row.value = v
    return validated


def get_secret(key: str) -> str | None:
    assert key in SECRET_KEYS
    with db.session() as s:
        row = s.get(db.Setting, key)
        return row.value if row else None


def set_secret(key: str, value: str | None) -> None:
    assert key in SECRET_KEYS
    with db.session() as s:
        row = s.get(db.Setting, key)
        if value is None:
            if row is not None:
                s.delete(row)
        elif row is None:
            s.add(db.Setting(key=key, value=value))
        else:
            row.value = value
