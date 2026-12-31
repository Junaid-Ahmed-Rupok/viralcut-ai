"""Vertical reframing: scene cuts, face tracking, a smooth camera path, and a layout per scene.

Faces are detected a few times per second with the MediaPipe Tasks API and
filled in between. The camera holds still inside a central zone, moves at a
limited speed, and only jumps at scene cuts. Guessing who is speaking from
mouth movement is an estimate, so when confidence is low two faces get a
split screen instead of a guess.
"""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any

import numpy as np

from ..core.models import face_model_path
from . import ffmpeg

if TYPE_CHECKING:
    from ..core.jobs import JobContext

SAMPLE_FPS = 4.0
ANALYSIS_W = 480
SCENE_THRESHOLD = 0.42
DEAD_ZONE = 0.05  # fraction of source width the subject may drift before the camera moves
MAX_SPEED = 0.30  # source widths per second
LAYOUTS = ("follow", "split", "blur", "centre")


@dataclass
class Sample:
    t: float  # clip-relative seconds
    faces: list[list[float]]  # [cx, cy, w, h, score, mouth] normalised to the source frame
    edge: float = 0.0
    motion: float = 0.0


@dataclass
class Scene:
    start: float
    end: float
    layout: str = "centre"
    confidence: float = 0.0
    why: str = ""
    path: list[list[float]] = field(default_factory=list)  # [t, crop_x_norm]
    split: list[list[float]] = field(default_factory=list)  # two face centres [cx, cy]


def _face_detector() -> Any:
    p = face_model_path("face_detector")
    if p is None:
        return None
    from mediapipe.tasks import python as mpt
    from mediapipe.tasks.python import vision

    opts = vision.FaceDetectorOptions(base_options=mpt.BaseOptions(model_asset_path=str(p)),
                                      running_mode=vision.RunningMode.VIDEO, min_detection_confidence=0.55)
    return vision.FaceDetector.create_from_options(opts)


def _landmarker() -> Any:
    p = face_model_path("face_landmarker")
    if p is None:
        return None
    from mediapipe.tasks import python as mpt
    from mediapipe.tasks.python import vision

    opts = vision.FaceLandmarkerOptions(base_options=mpt.BaseOptions(model_asset_path=str(p)),
                                        running_mode=vision.RunningMode.VIDEO, num_faces=2,
                                        min_face_detection_confidence=0.5)
    return vision.FaceLandmarker.create_from_options(opts)


def analyse(src: Path, start: float, end: float, src_w: int, src_h: int,
            ctx: "JobContext | None" = None) -> tuple[list[Sample], list[float], list[str]]:
    """Samples with faces, plus scene-cut times (clip-relative)."""
    import mediapipe as mp

    notes: list[str] = []
    aw = ANALYSIS_W
    ah = max(2, int(round(src_h * aw / max(1, src_w) / 2)) * 2)
    det = _face_detector()
    lmk = _landmarker() if det is not None else None
    if det is None:
        notes.append("Face tracking is off because the face model is not downloaded, so the crop stays centred.")
    samples: list[Sample] = []
    cuts: list[float] = []
    prev_hist: np.ndarray | None = None
    prev_gray: np.ndarray | None = None
    dur = end - start
    try:
        for k, (t, frame) in enumerate(ffmpeg.iter_frames(src, start, dur, SAMPLE_FPS, aw, ah, ctx=ctx)):
            rel = t - start
            gray = frame.mean(axis=2)
            hist = np.histogram(gray, bins=32, range=(0, 255))[0].astype(np.float32)
            hist /= hist.sum() + 1e-6
            if prev_hist is not None and 0.5 * float(np.abs(hist - prev_hist).sum()) > SCENE_THRESHOLD:
                cuts.append(round(rel, 3))
            motion = float(np.abs(gray - prev_gray).mean()) if prev_gray is not None else 0.0
            gx = np.abs(np.diff(gray, axis=1)).mean()
            gy = np.abs(np.diff(gray, axis=0)).mean()
            prev_hist, prev_gray = hist, gray
            faces: list[list[float]] = []
            if det is not None:
                img = mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(frame))
                ts_ms = int(k * 1000 / SAMPLE_FPS)
                res = det.detect_for_video(img, ts_ms)
                for d in res.detections:
                    bb = d.bounding_box
                    score = d.categories[0].score if d.categories else 0.0
                    if bb.width / aw < 0.03:
                        continue
                    faces.append([(bb.origin_x + bb.width / 2) / aw, (bb.origin_y + bb.height / 2) / ah,
                                  bb.width / aw, bb.height / ah, float(score), 0.0])
                if lmk is not None and len(faces) >= 2:
                    lr = lmk.detect_for_video(img, ts_ms)
                    for lm in lr.face_landmarks:
                        cx = float(np.mean([p.x for p in lm]))
                        top, bot = lm[10].y, lm[152].y
                        mouth = abs(lm[14].y - lm[13].y) / max(1e-3, abs(bot - top))
                        near = min(faces, key=lambda f: abs(f[0] - cx))
                        near[5] = float(mouth)
            faces.sort(key=lambda f: f[0])
            samples.append(Sample(round(rel, 3), faces[:4], float(gx + gy), motion))
            if ctx and k % 8 == 0:
                ctx.progress(min(99.0, 100 * rel / max(0.1, dur)),
                             f"Tracked subjects: {ffmpeg.mmss(rel)} of {ffmpeg.mmss(dur)}")
    finally:
        if det is not None:
            det.close()
        if lmk is not None:
            lmk.close()
    return samples, cuts, notes


def _fill_track(xs: list[float | None]) -> list[float | None]:
    """Fill short gaps between detections so a missed frame does not move the camera."""
    out = list(xs)
    known = [i for i, v in enumerate(out) if v is not None]
    if not known:
        return out
    for i in range(len(out)):
        if out[i] is None:
            prev = max((k for k in known if k < i), default=None)
            nxt = min((k for k in known if k > i), default=None)
            if prev is not None and nxt is not None:
                a, b = out[prev], out[nxt]
                assert a is not None and b is not None
                out[i] = a + (b - a) * (i - prev) / (nxt - prev)
            else:
                out[i] = out[prev if prev is not None else nxt]  # type: ignore[index]
    return out


def smooth_path(times: list[float], targets: list[float], crop_w: float, dead_zone: float = DEAD_ZONE,
                max_speed: float = MAX_SPEED) -> list[list[float]]:
    """Camera centre follows the target, holds still inside a dead zone, and moves no faster than max_speed.

    It starts moving only when the subject leaves the dead zone, then keeps
    moving until the subject is nearly centred again (hysteresis), so a
    walking subject gets one smooth move instead of stop-start jerks.
    Values are normalised: 0..1 across the source width. Returns [t, crop_left].
    """
    if not times:
        return []
    half = crop_w / 2
    lo, hi = half, 1 - half
    cur = min(hi, max(lo, targets[0]))
    out = [[times[0], round(cur - half, 5)]]
    moving = False
    for i in range(1, len(times)):
        dt = max(1e-3, times[i] - times[i - 1])
        tgt = min(hi, max(lo, targets[i]))
        diff = tgt - cur
        if not moving and abs(diff) > dead_zone:
            moving = True
        elif moving and abs(diff) < dead_zone * 0.3:
            moving = False
        if moving:
            step = min(abs(diff) * 0.35, max_speed * dt)
            cur += step if diff > 0 else -step
        cur = min(hi, max(lo, cur))
        out.append([times[i], round(cur - half, 5)])
    return out


def plan(samples: list[Sample], cut_times: list[float], duration: float, src_w: int, src_h: int, out_w: int,
         out_h: int, overrides: dict[str, str] | None = None) -> list[Scene]:
    overrides = overrides or {}
    bounds = [0.0] + [c for c in cut_times if 0.3 < c < duration - 0.3] + [duration]
    scenes: list[Scene] = []
    crop_w = min(1.0, (src_h * out_w / out_h) / max(1, src_w))
    src_aspect = src_w / max(1, src_h)
    out_aspect = out_w / out_h
    for a, b in zip(bounds, bounds[1:]):
        if b - a < 0.05:
            continue
        ss = [s for s in samples if a <= s.t < b] or [min(samples, key=lambda s: abs(s.t - a))] if samples else []
        n = max(1, len(ss))
        one = sum(1 for s in ss if len(s.faces) == 1) / n
        two = sum(1 for s in ss if len(s.faces) >= 2) / n
        any_face = sum(1 for s in ss if s.faces) / n
        edge = float(np.mean([s.edge for s in ss])) if ss else 0.0
        motion = float(np.mean([s.motion for s in ss])) if ss else 0.0
        sc = Scene(round(a, 3), round(b, 3))
        xs: list[float | None] = []
        if out_aspect >= src_aspect * 0.98:
            sc.layout, sc.confidence, sc.why = "blur", 1.0, "The output is as wide as the source, so the full frame is shown"
        elif two >= 0.5:
            mouths = np.array([[f[5] for f in s.faces[:2]] for s in ss if len(s.faces) >= 2])
            var = mouths.std(axis=0) if len(mouths) > 3 else np.zeros(2)
            ratio = float(max(var) / max(1e-4, min(var))) if var.any() else 1.0
            if ratio >= 2.0 and len(mouths) >= 8:
                spk = int(np.argmax(var))
                sc.layout, sc.confidence = "follow", min(1.0, ratio / 4)
                sc.why = "Two faces; following the one whose mouth moves most (an estimate)"
                xs = [s.faces[spk][0] if len(s.faces) >= 2 else (s.faces[0][0] if s.faces else None) for s in ss]
            else:
                sc.layout, sc.confidence = "split", 1 - min(1.0, ratio / 4)
                sc.why = "Two faces and the speaker is unclear, so both are shown"
                lefts = [[s.faces[0][0], s.faces[0][1], s.faces[0][3]] for s in ss if len(s.faces) >= 2]
                rights = [[s.faces[1][0], s.faces[1][1], s.faces[1][3]] for s in ss if len(s.faces) >= 2]
                sc.split = [list(np.median(lefts, axis=0)), list(np.median(rights, axis=0))]
                xs = []
        elif one >= 0.5 or any_face >= 0.6:
            sc.layout, sc.confidence = "follow", any_face
            sc.why = "One clear face, so the crop follows it"
            xs = [max(s.faces, key=lambda f: f[2])[0] if s.faces else None for s in ss]
        else:
            # Screen recordings have many sharp edges; wide action has a lot of motion.
            if edge > 14 or motion > 18 or src_aspect > 2.0:
                sc.layout, sc.confidence = "blur", 0.6
                sc.why = "No reliable subject (screen recording or wide action), so the full frame is shown"
            else:
                sc.layout, sc.confidence, sc.why = "centre", 0.5, "No face found, so the crop stays centred"
            xs = []
        key = f"{a:.2f}"
        choice = overrides.get(key) or overrides.get("all")
        if choice in LAYOUTS and not (choice == "split" and two < 0.2):
            sc.layout, sc.why = choice, "Layout chosen by you"
            if choice == "follow":
                xs = [max(s.faces, key=lambda f: f[2])[0] if s.faces else None for s in ss]
            if choice == "split" and not sc.split:
                lefts = [[s.faces[0][0], s.faces[0][1], s.faces[0][3]] for s in ss if len(s.faces) >= 2]
                rights = [[s.faces[1][0], s.faces[1][1], s.faces[1][3]] for s in ss if len(s.faces) >= 2]
                if lefts:
                    sc.split = [list(np.median(lefts, axis=0)), list(np.median(rights, axis=0))]
        if sc.layout == "follow":
            filled = _fill_track(xs) if xs else []
            if filled and all(v is not None for v in filled):
                sc.path = smooth_path([s.t for s in ss], [float(v) for v in filled], crop_w)  # type: ignore[arg-type]
            else:
                sc.layout, sc.why = "centre", "Face track was too short, so the crop stays centred"
        if sc.layout == "split" and not sc.split:
            sc.layout, sc.why = "centre", "Not enough two-face frames for a split screen"
        if sc.layout == "centre":
            sc.path = [[a, round((1 - crop_w) / 2, 5)]]
        scenes.append(sc)
    return scenes


def save(path: Path, scenes: list[Scene], samples: list[Sample], notes: list[str]) -> None:
    path.write_text(json.dumps({"scenes": [asdict(s) for s in scenes],
                                "samples": [asdict(s) for s in samples], "notes": notes}), "utf-8")


def load(path: Path) -> tuple[list[Scene], list[Sample], list[str]] | None:
    if not path.exists():
        return None
    d = json.loads(path.read_text("utf-8"))
    return [Scene(**s) for s in d["scenes"]], [Sample(**s) for s in d["samples"]], d.get("notes", [])


def face_boxes_out(samples: list[Sample], scenes: list[Scene], src_w: int, src_h: int, out_w: int,
                   out_h: int) -> list[tuple[float, float, float, float, float, float]]:
    """Face boxes mapped into output pixels, for keeping captions off faces."""
    crop_w = min(1.0, (src_h * out_w / out_h) / max(1, src_w))
    boxes = []
    for s in samples:
        sc = next((x for x in scenes if x.start <= s.t < x.end), None)
        if sc is None or sc.layout not in ("follow", "centre") or not sc.path:
            continue
        left = min(sc.path, key=lambda p: abs(p[0] - s.t))[1]
        for f in s.faces:
            cx, cy, w, h = f[:4]
            x0 = (cx - w / 2 - left) / crop_w * out_w
            x1 = (cx + w / 2 - left) / crop_w * out_w
            y0, y1 = (cy - h / 2) * out_h, (cy + h / 2) * out_h
            if x1 < 0 or x0 > out_w:
                continue
            boxes.append((s.t - 0.25, s.t + 0.25, x0, y0, x1, y1))
    return boxes
