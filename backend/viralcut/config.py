"""Paths and runtime configuration.

Everything the app writes lives under one data folder, so the user's videos
never leave this computer. Override it with the VIRALCUT_DATA variable.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

PACKAGE_DIR = Path(__file__).resolve().parent
BACKEND_DIR = PACKAGE_DIR.parent
REPO_DIR = BACKEND_DIR.parent
ASSETS_DIR = PACKAGE_DIR / "assets"
FONTS_DIR = ASSETS_DIR / "fonts"


@dataclass(frozen=True)
class Paths:
    root: Path

    @property
    def db(self) -> Path:
        return self.root / "viralcut.db"

    @property
    def media(self) -> Path:
        return self.root / "media"

    @property
    def exports(self) -> Path:
        return self.root / "exports"

    @property
    def models(self) -> Path:
        return self.root / "models"

    @property
    def tmp(self) -> Path:
        return self.root / "tmp"

    @property
    def uploads(self) -> Path:
        return self.root / "uploads"

    def project_dir(self, project_id: str) -> Path:
        return self.media / project_id

    def ensure(self) -> None:
        for p in (self.root, self.media, self.exports, self.models, self.tmp, self.uploads):
            p.mkdir(parents=True, exist_ok=True)


def _default_root() -> Path:
    env = os.environ.get("VIRALCUT_DATA")
    if env:
        return Path(env).expanduser().resolve()
    return (REPO_DIR / "data").resolve()


HOST = "127.0.0.1"
PORT = int(os.environ.get("VIRALCUT_PORT", "8765"))
# Extra origins allowed to call the API (the Next.js dev server).
DEV_ORIGINS = [o for o in os.environ.get("VIRALCUT_DEV_ORIGINS", "").split(",") if o]

_paths: Paths | None = None


def paths() -> Paths:
    global _paths
    if _paths is None:
        _paths = Paths(_default_root())
        _paths.ensure()
    return _paths


def set_root(root: Path) -> Paths:
    """Used by tests to point the app at a temporary folder."""
    global _paths
    _paths = Paths(root.resolve())
    _paths.ensure()
    return _paths


def frontend_dir() -> Path:
    env = os.environ.get("VIRALCUT_FRONTEND")
    if env:
        return Path(env)
    return REPO_DIR / "frontend" / "out"
