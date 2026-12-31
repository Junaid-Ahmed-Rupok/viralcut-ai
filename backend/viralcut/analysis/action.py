"""Action moments: for gameplay, music or anything with little speech.

Moments are picked from loudness peaks, scene changes and motion only, and
scored on those three signals. These clips have no captions.
"""

from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING, Any

import numpy as np

from ..video import ffmpeg
from .audio_features import HOP

if TYPE_CHECKING:
    from ..core.jobs import JobContext

ACTION_ITEMS = [("loudness", "Loudness peaks", 40), ("motion", "Motion", 35), ("scenes", "Scene changes", 25)]
SAMPLE_FPS = 2.0


def visual_signals(src: Path, duration: float, ctx: "JobContext | None" = None) -> tuple[np.ndarray, np.ndarray]:
    """Per-second motion (mean frame difference) and scene-change counts."""
    n_sec = int(np.ceil(duration)) + 1
    motion = np.zeros(n_sec)
    scenes = np.zeros(n_sec)
    counts = np.zeros(n_sec)
    prev: np.ndarray | None = None
    prev_hist: np.ndarray | None = None
    for t, fr in ffmpeg.iter_frames(src, 0, duration, SAMPLE_FPS, 96, 54, ctx=ctx, gray=True):
        sec = min(n_sec - 1, int(t))
        f = fr.astype(np.int16)
        hist = np.histogram(fr, bins=32, range=(0, 255))[0].astype(np.float32)
        hist /= hist.sum() + 1e-6
        if prev is not None and prev_hist is not None:
            motion[sec] += float(np.abs(f - prev).mean())
            counts[sec] += 1
            if 0.5 * float(np.abs(hist - prev_hist).sum()) > 0.45:
                scenes[sec] += 1
        prev, prev_hist = f, hist
        if ctx and int(t * SAMPLE_FPS) % 20 == 0:
            ctx.progress(min(99.0, 100 * t / max(1.0, duration)),
                         f"Measured motion and scene changes: {ffmpeg.mmss(t)} of {ffmpeg.mmss(duration)}")
    motion = np.where(counts > 0, motion / np.maximum(counts, 1), 0.0)
    return motion, scenes


def loudness_per_second(curve: np.ndarray, duration: float) -> np.ndarray:
    n_sec = int(np.ceil(duration)) + 1
    out = np.full(n_sec, -60.0)
    per = int(round(1 / HOP))
    for s in range(n_sec):
        seg = curve[s * per:(s + 1) * per]
        if len(seg):
            out[s] = float(seg.max())
    return out


def _norm01(a: np.ndarray) -> np.ndarray:
    if len(a) == 0:
        return a
    lo, hi = np.percentile(a, 5), np.percentile(a, 98)
    if hi - lo < 1e-6:
        return np.zeros_like(a)
    return np.clip((a - lo) / (hi - lo), 0, 1)


def find_action_moments(
    duration: float,
    loud_sec: np.ndarray | None,
    motion: np.ndarray,
    scenes: np.ndarray,
    lo: float,
    hi: float,
    target: float | None,
    max_clips: int = 8,
) -> list[dict[str, Any]]:
    length = target or min(30.0, max(lo, duration / 4))
    length = max(min(length, duration), 3.0)
    n = len(motion)
    L = loud_sec if loud_sec is not None and len(loud_sec) else np.full(n, -60.0)
    L = L[:n] if len(L) >= n else np.pad(L, (0, n - len(L)), constant_values=-60.0)
    nl, nm = _norm01(L), _norm01(motion)
    scene_times = [i for i in range(n) if scenes[i] > 0]
    has_audio = loud_sec is not None and np.ptp(L) > 3
    w = int(round(length))
    cands = []
    for s in range(0, max(1, n - w), 1):
        e = s + w
        peak_l = float(nl[s:e].max()) if has_audio else 0.0
        mot = float(nm[s:e].mean())
        sc = float(min(1.0, scenes[s:e].sum() / max(1.0, w / 6)))
        ratings = {"loudness": peak_l * 5, "motion": mot * 5, "scenes": sc * 5}
        weights = {k: wt for k, _, wt in ACTION_ITEMS}
        if not has_audio:  # no sound: share loudness weight between the other two
            weights = {"loudness": 0, "motion": 55, "scenes": 45}
        score = sum(ratings[k] / 5 * weights[k] for k in ratings)
        cands.append((score, s, e, ratings, weights))
    cands.sort(key=lambda c: -c[0])
    out: list[dict[str, Any]] = []
    for score, s, e, ratings, weights in cands:
        start, end = float(s), float(min(e, duration))
        # Start on a nearby scene cut so the clip opens on a clean frame.
        near = [t for t in scene_times if abs(t - start) <= 2]
        if near:
            shift = near[0] - start
            start, end = max(0.0, start + shift), min(duration, end + shift)
        if any(min(end, o["end"]) - max(start, o["start"]) > 0.2 * min(end - start, o["end"] - o["start"])
               for o in out):
            continue
        items = []
        labels = {k: lab for k, lab, _ in ACTION_ITEMS}
        reasons = {
            "loudness": "No sound track" if not has_audio else f"Peak loudness is {ratings['loudness'] / 5:.0%} of the video's range",
            "motion": f"Motion is {ratings['motion'] / 5:.0%} of the video's range",
            "scenes": f"{int(scenes[s:e].sum())} scene changes",
        }
        for k in ("loudness", "motion", "scenes"):
            items.append({"key": k, "label": labels[k], "weight": weights[k], "rating": round(ratings[k], 1),
                          "points": round(ratings[k] / 5 * weights[k], 1), "reason": reasons[k]})
        out.append({"start": round(start, 2), "end": round(end, 2), "score": round(score, 1), "items": items,
                    "text": "", "category": "action"})
        if len(out) >= max_clips:
            break
    return out
