"""Cut rules: whole sentences, small padding, snapped to silence, no duplicates."""

from __future__ import annotations

import difflib
import re
from dataclasses import dataclass, field
from typing import Any

from .transcript import Sentence

PAD = 0.2
SNAP = 0.3
AUTO_MIN, AUTO_MAX = 15.0, 90.0
TERMINAL = re.compile(r"[.!।॥…][\"'”’)\]]*$")
QUESTION = re.compile(r"[?？][\"'”’)\]]*$")


@dataclass
class Cut:
    first: int
    last: int
    start: float
    end: float
    notes: list[str] = field(default_factory=list)

    @property
    def duration(self) -> float:
        return self.end - self.start


def length_bounds(length: str | int | None) -> tuple[float, float, float | None]:
    """(min, max, target). A chosen length is a target within 20 percent."""
    if length in (None, "", "auto"):
        return AUTO_MIN, AUTO_MAX, None
    t = float(length)
    return t * 0.8, t * 1.2, t


def _span(sents: list[Sentence], a: int, b: int) -> float:
    return sents[b].end - sents[a].start


def complete_thought(sents: list[Sentence], first: int, last: int, max_extra: int = 3) -> int:
    """Extend the end so a question gets its answer and a thought reaches its conclusion."""
    n = len(sents)
    extra = 0
    while last + 1 < n and extra < max_extra:
        t = sents[last].text.strip()
        if QUESTION.search(t) or not TERMINAL.search(t):
            last += 1
            extra += 1
            continue
        break
    return last


def fit_length(sents: list[Sentence], first: int, last: int, lo: float, hi: float,
               target: float | None) -> tuple[int, int, list[str]]:
    notes: list[str] = []
    n = len(sents)
    # Grow: prefer adding the next sentence, so a conclusion is never lost.
    guard = 0
    while _span(sents, first, last) < lo and guard < 400:
        guard += 1
        if last + 1 < n and (first == 0 or _span(sents, first, last + 1) <= hi):
            last += 1
        elif first > 0 and _span(sents, first - 1, last) <= hi:
            first -= 1
        elif last + 1 < n:
            last += 1
        elif first > 0:
            first -= 1
        else:
            break
    if target is None and _span(sents, first, last) < lo:
        notes.append("shorter than 15 seconds because the video is short")
    # Shrink: drop from the end only if the new end still finishes a thought.
    guard = 0
    while _span(sents, first, last) > hi and last > first and guard < 400:
        guard += 1
        cand = last - 1
        t = sents[cand].text.strip()
        if TERMINAL.search(t) and not QUESTION.search(t) and _span(sents, first, cand) >= lo * 0.6:
            last = cand
        elif first < last:
            first += 1
        else:
            break
    if _span(sents, first, last) > hi:
        notes.append("longer than the chosen length to keep sentences whole")
    if target is not None:
        # Move toward the target by whole sentences while staying in bounds.
        best = (abs(_span(sents, first, last) - target), first, last)
        for a in range(max(0, first - 2), first + 1):
            for b in range(last, min(n, last + 3)):
                sp = _span(sents, a, b)
                if lo <= sp <= hi and abs(sp - target) < best[0]:
                    best = (abs(sp - target), a, b)
        _, first, last = best
    return first, last, notes


def _snap(t: float, lo_limit: float, hi_limit: float, silences: list[tuple[float, float]]) -> float:
    """Move t to the nearest point inside a silence, never past the limits."""
    best = t
    best_d = SNAP + 1
    for a, b in silences:
        if b < t - SNAP or a > t + SNAP:
            continue
        p = min(max(t, a), b)
        if lo_limit <= p <= hi_limit and abs(p - t) < best_d:
            best, best_d = p, abs(p - t)
    return max(lo_limit, min(hi_limit, best))


def make_cut(
    sents: list[Sentence],
    words: list[dict[str, Any]],
    first: int,
    last: int,
    length: str | int | None,
    silences: list[tuple[float, float]],
    media_duration: float,
) -> Cut:
    lo, hi, target = length_bounds(length)
    last = complete_thought(sents, first, last)
    first, last, notes = fit_length(sents, first, last, lo, hi, target)
    s_first, s_last = sents[first], sents[last]
    prev_end = words[s_first.w0 - 1]["e"] if s_first.w0 > 0 else 0.0
    next_start = words[s_last.w1 + 1]["s"] if s_last.w1 + 1 < len(words) else media_duration
    start = _snap(s_first.start - PAD, max(0.0, prev_end + 0.02), s_first.start, silences)
    end = _snap(s_last.end + PAD, s_last.end, min(media_duration, max(s_last.end, next_start - 0.02)), silences)
    return Cut(first, last, round(start, 3), round(end, 3), notes)


def overlap_ratio(a: tuple[float, float], b: tuple[float, float]) -> float:
    inter = max(0.0, min(a[1], b[1]) - max(a[0], b[0]))
    shorter = max(1e-6, min(a[1] - a[0], b[1] - b[0]))
    return inter / shorter


def _norm(t: str) -> str:
    return re.sub(r"\W+", " ", t.lower()).strip()


def similar_text(a: str, b: str) -> bool:
    na, nb = _norm(a), _norm(b)
    if not na or not nb:
        return False
    if difflib.SequenceMatcher(None, na, nb).ratio() >= 0.85:
        return True
    sa, sb = set(na.split()), set(nb.split())
    return len(sa & sb) / max(1, min(len(sa), len(sb))) >= 0.9 and min(len(sa), len(sb)) >= 6


def dedupe(items: list[dict[str, Any]], existing: list[dict[str, Any]] | None = None) -> list[dict[str, Any]]:
    """Keep the higher-scoring clip of any pair that overlaps more than 20 percent
    of the shorter one, or says nearly the same thing. `existing` clips (already
    shown or deleted) always win, so "More clips" never repeats them."""
    kept: list[dict[str, Any]] = []
    blockers = list(existing or [])
    for it in sorted(items, key=lambda x: -x["score"]):
        clash = False
        for k in blockers + kept:
            if overlap_ratio((it["start"], it["end"]), (k["start"], k["end"])) > 0.2:
                clash = True
                break
            if similar_text(it.get("text", ""), k.get("text", "")):
                clash = True
                break
        if not clash:
            kept.append(it)
    return kept
