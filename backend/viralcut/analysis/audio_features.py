"""Loudness and silence from the 16 kHz mono WAV, read in blocks."""

from __future__ import annotations

import wave
from pathlib import Path

import numpy as np

HOP = 0.05  # seconds per loudness value


def loudness_curve(wav_path: Path) -> np.ndarray:
    """RMS in dBFS every 50 ms."""
    wf = wave.open(str(wav_path), "rb")
    try:
        sr = wf.getframerate()
        hop = int(sr * HOP)
        vals: list[np.ndarray] = []
        while True:
            raw = wf.readframes(hop * 2000)
            if not raw:
                break
            a = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
            k = len(a) // hop
            if k == 0:
                break
            rms = np.sqrt((a[: k * hop].reshape(k, hop) ** 2).mean(axis=1) + 1e-12)
            vals.append(20 * np.log10(rms + 1e-9))
    finally:
        wf.close()
    return np.concatenate(vals) if vals else np.zeros(0)


def silences(curve: np.ndarray, threshold_db: float | None = None, min_len: float = 0.15) -> list[tuple[float, float]]:
    """Quiet stretches, using a threshold relative to the speech level."""
    if len(curve) == 0:
        return []
    if threshold_db is None:
        speech = np.percentile(curve, 70)
        threshold_db = max(-60.0, speech - 22)
    quiet = curve < threshold_db
    out: list[tuple[float, float]] = []
    i = 0
    n = len(quiet)
    while i < n:
        if quiet[i]:
            j = i
            while j < n and quiet[j]:
                j += 1
            if (j - i) * HOP >= min_len:
                out.append((i * HOP, j * HOP))
            i = j
        else:
            i += 1
    return out


def mean_loudness(curve: np.ndarray, start: float, end: float) -> float:
    a, b = int(start / HOP), max(int(start / HOP) + 1, int(end / HOP))
    seg = curve[a:b]
    return float(seg.mean()) if len(seg) else -60.0
