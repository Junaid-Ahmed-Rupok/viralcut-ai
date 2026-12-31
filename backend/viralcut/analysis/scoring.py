"""Clip score: the app, not the language model, does the maths.

Score = sum over items of (rating / 5 x weight). Ratings are 0 to 5.
The score is an estimate of how well a clip stands on its own, not a
prediction of views.
"""

from __future__ import annotations

from typing import Any

ITEMS: list[tuple[str, str, int]] = [
    ("hook", "Opening hook", 20),
    ("standalone", "Makes sense on its own", 15),
    ("complete", "Complete thought or story", 15),
    ("ending", "Strong ending", 10),
    ("emotion", "Emotional intensity", 10),
    ("useful", "Useful information", 10),
    ("curiosity", "Curiosity", 10),
    ("shareable", "Shareability", 5),
    ("audience", "Fit with the target audience", 5),
]
ITEM_KEYS = [k for k, _, _ in ITEMS]
WEIGHTS = {k: w for k, _, w in ITEMS}
LABELS = {k: label for k, label, _ in ITEMS}
NEUTRAL = 2.5

assert sum(WEIGHTS.values()) == 100


def clamp_rating(v: Any) -> float:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return NEUTRAL
    if f != f:  # NaN
        return NEUTRAL
    return max(0.0, min(5.0, f))


def compute_score(ratings: dict[str, Any]) -> float:
    total = 0.0
    for k in ITEM_KEYS:
        r = clamp_rating(ratings.get(k, NEUTRAL))
        total += r / 5.0 * WEIGHTS[k]
    return round(total, 1)


def score_items(ratings: dict[str, Any], reasons: dict[str, str]) -> list[dict[str, Any]]:
    out = []
    for k, label, w in ITEMS:
        r = clamp_rating(ratings.get(k, NEUTRAL))
        out.append({"key": k, "label": label, "weight": w, "rating": round(r, 1),
                    "points": round(r / 5.0 * w, 1), "reason": (reasons.get(k) or "").strip()[:200]})
    return out
