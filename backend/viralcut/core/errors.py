"""Errors that explain what happened, why, and what to do next."""

from __future__ import annotations

from typing import Any


class Cancelled(Exception):
    pass


class UserError(Exception):
    def __init__(
        self,
        title: str,
        why: str,
        next_step: str,
        details: str | None = None,
        code: str = "error",
        actions: list[dict[str, str]] | None = None,
        status: int = 400,
    ) -> None:
        super().__init__(title)
        self.title = title
        self.why = why
        self.next_step = next_step
        self.details = details
        self.code = code
        self.actions = actions or []
        self.status = status

    def to_dict(self) -> dict[str, Any]:
        return {
            "title": self.title,
            "why": self.why,
            "next": self.next_step,
            "details": self.details,
            "code": self.code,
            "actions": self.actions,
        }
