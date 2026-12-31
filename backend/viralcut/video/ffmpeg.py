"""FFmpeg and FFprobe, always called with argument lists and timeouts (never a shell)."""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Callable, Iterator

import numpy as np

from ..core.errors import Cancelled, UserError

if TYPE_CHECKING:
    from ..core.jobs import JobContext

VIDEO_EXTS = {"mp4", "mov", "mkv", "avi", "webm"}
# format_name values FFprobe reports for the accepted containers
ALLOWED_FORMATS = {"mov", "mp4", "m4a", "3gp", "3g2", "mj2", "matroska", "webm", "avi"}
BROWSER_VIDEO = {"h264", "vp8", "vp9", "av1"}
BROWSER_AUDIO = {"aac", "mp3", "opus", "vorbis", ""}
BROWSER_FORMATS = {"mp4", "mov", "webm"}

_CREATE_FLAGS = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0  # type: ignore[attr-defined]


def _custom_path() -> str:
    try:
        from ..core import settings

        return settings.load().ffmpeg_path
    except Exception:
        return ""


def find_binary(name: str) -> str | None:
    custom = _custom_path()
    if custom:
        p = Path(custom)
        cand = p / (name + (".exe" if sys.platform == "win32" else "")) if p.is_dir() else None
        if cand and cand.exists():
            return str(cand)
        if p.is_file() and name in p.name:
            return str(p)
        if p.is_file() and name == "ffprobe":
            sib = p.with_name(p.name.replace("ffmpeg", "ffprobe"))
            if sib.exists():
                return str(sib)
    # The Windows ready-to-use version keeps FFmpeg in a folder next to the app.
    from .. import config

    exe = name + (".exe" if sys.platform == "win32" else "")
    for d in (config.REPO_DIR / "ffmpeg" / "bin", config.REPO_DIR.parent / "ffmpeg" / "bin"):
        if (d / exe).exists():
            return str(d / exe)
    return shutil.which(name)


def ffmpeg_bin() -> str:
    b = find_binary("ffmpeg")
    if not b:
        raise UserError(
            "FFmpeg is not installed",
            "ViralCut needs FFmpeg to read and write video, and it was not found on this computer.",
            "Install FFmpeg (see the README), then restart ViralCut. You can also set its folder in Settings.",
            code="no_ffmpeg",
        )
    return b


def ffprobe_bin() -> str:
    b = find_binary("ffprobe")
    if not b:
        raise UserError(
            "FFprobe is not installed",
            "FFprobe comes with FFmpeg and was not found on this computer.",
            "Install FFmpeg (see the README), then restart ViralCut.",
            code="no_ffmpeg",
        )
    return b


def version() -> str | None:
    b = find_binary("ffmpeg")
    if not b:
        return None
    try:
        out = subprocess.run([b, "-hide_banner", "-version"], capture_output=True, timeout=15,
                             creationflags=_CREATE_FLAGS)
        first = out.stdout.decode("utf-8", "replace").splitlines()[0]
        return first.strip()
    except Exception:
        return None


def has_libass() -> bool:
    b = find_binary("ffmpeg")
    if not b:
        return False
    try:
        out = subprocess.run([b, "-hide_banner", "-filters"], capture_output=True, timeout=15,
                             creationflags=_CREATE_FLAGS)
        return bool(re.search(r"\sass\s", out.stdout.decode("utf-8", "replace")))
    except Exception:
        return False


def run(
    args: list[str],
    ctx: "JobContext | None" = None,
    timeout: float = 600,
    on_progress: Callable[[float], None] | None = None,
    cwd: Path | None = None,
    what: str = "FFmpeg",
) -> str:
    """Run FFmpeg. Reports progress in seconds of output via `-progress pipe:1`.

    Returns the tail of stderr. Raises UserError on failure, Cancelled on cancel.
    """
    cmd = [ffmpeg_bin(), "-hide_banner", "-nostdin", "-y"]
    if on_progress:
        cmd += ["-progress", "pipe:1", "-nostats"]
    cmd += args
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE if on_progress else subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        cwd=str(cwd) if cwd else None,
        creationflags=_CREATE_FLAGS,
    )
    if ctx:
        ctx.register_process(proc)
    err_chunks: list[bytes] = []

    def _drain_err() -> None:
        assert proc.stderr is not None
        for line in proc.stderr:
            err_chunks.append(line)
            if len(err_chunks) > 400:
                del err_chunks[:200]

    t = threading.Thread(target=_drain_err, daemon=True)
    t.start()
    start = time.monotonic()
    try:
        if on_progress and proc.stdout is not None:
            for raw in proc.stdout:
                line = raw.decode("utf-8", "replace").strip()
                if line.startswith("out_time_us=") or line.startswith("out_time_ms="):
                    try:
                        us = int(line.split("=", 1)[1])
                        on_progress(us / 1_000_000)
                    except ValueError:
                        pass
                if time.monotonic() - start > timeout:
                    proc.kill()
                    break
                if ctx and ctx.cancelled:
                    proc.kill()
                    break
        remaining = max(1.0, timeout - (time.monotonic() - start))
        try:
            proc.wait(timeout=remaining)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(5)
    finally:
        if ctx:
            ctx.unregister_process(proc)
        t.join(2)
    if ctx and ctx.cancelled:
        raise Cancelled()
    tail = b"".join(err_chunks).decode("utf-8", "replace")[-4000:]
    if time.monotonic() - start > timeout:
        raise UserError(
            f"{what} took too long",
            "The video step did not finish in the expected time, so it was stopped.",
            "Try again. For very long videos, try a shorter clip or a lower quality.",
            details=tail,
            code="ffmpeg_timeout",
        )
    if proc.returncode != 0:
        raise UserError(
            f"{what} failed",
            "FFmpeg could not finish this video step.",
            "Check that the file opens in a video player. Try again, or try another file.",
            details=tail,
            code="ffmpeg_failed",
        )
    return tail


@dataclass
class ProbeInfo:
    format_name: str
    duration: float
    size: int
    width: int
    height: int
    fps: float
    vfr: bool
    video_codec: str
    audio_codec: str
    has_audio: bool
    has_video: bool
    rotation: int
    title: str

    def browser_playable(self) -> bool:
        fmt = self.format_name.split(",")[0]
        return (
            any(f in BROWSER_FORMATS for f in self.format_name.split(","))
            and fmt != "avi"
            and self.video_codec in BROWSER_VIDEO
            and self.audio_codec in BROWSER_AUDIO
        )


def _ratio(s: str | None) -> float:
    if not s or s in ("0/0", "N/A"):
        return 0.0
    if "/" in s:
        a, b = s.split("/", 1)
        try:
            return float(a) / float(b) if float(b) else 0.0
        except ValueError:
            return 0.0
    try:
        return float(s)
    except ValueError:
        return 0.0


def probe(path: Path, timeout: float = 60) -> ProbeInfo:
    """Read the real content of a file, not its extension."""
    try:
        out = subprocess.run(
            [ffprobe_bin(), "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path)],
            capture_output=True,
            timeout=timeout,
            creationflags=_CREATE_FLAGS,
        )
    except subprocess.TimeoutExpired as e:
        raise UserError(
            "Could not read this file",
            "FFprobe took too long to read it.",
            "Check that the file is not on a disconnected drive, then try again.",
            code="probe_timeout",
        ) from e
    if out.returncode != 0:
        raise UserError(
            "This file is not a video ViralCut can read",
            "FFprobe could not read it. It may be damaged or not a video.",
            "Try another file, or re-export it as MP4 from your editor.",
            details=out.stderr.decode("utf-8", "replace")[-2000:],
            code="corrupt_file",
        )
    data = json.loads(out.stdout.decode("utf-8", "replace") or "{}")
    fmt = data.get("format", {})
    streams = data.get("streams", [])
    vids = [s for s in streams if s.get("codec_type") == "video" and not s.get("disposition", {}).get("attached_pic")]
    auds = [s for s in streams if s.get("codec_type") == "audio"]
    v = vids[0] if vids else {}
    a = auds[0] if auds else {}
    avg = _ratio(v.get("avg_frame_rate"))
    rr = _ratio(v.get("r_frame_rate"))
    fps = avg or rr
    vfr = bool(avg and rr and abs(avg - rr) / max(avg, rr) > 0.02)
    rotation = 0
    for sd in v.get("side_data_list", []) or []:
        if "rotation" in sd:
            try:
                rotation = int(float(sd["rotation"]))
            except (TypeError, ValueError):
                pass
    tags = v.get("tags", {}) or {}
    if "rotate" in tags:
        try:
            rotation = int(tags["rotate"])
        except ValueError:
            pass
    w, h = int(v.get("width") or 0), int(v.get("height") or 0)
    if abs(rotation) in (90, 270):
        w, h = h, w
    dur = _ratio(fmt.get("duration")) or _ratio(v.get("duration"))
    return ProbeInfo(
        format_name=str(fmt.get("format_name", "")),
        duration=dur,
        size=int(fmt.get("size") or 0),
        width=w,
        height=h,
        fps=round(fps, 3),
        vfr=vfr,
        video_codec=str(v.get("codec_name", "")),
        audio_codec=str(a.get("codec_name", "")),
        has_audio=bool(auds),
        has_video=bool(vids),
        rotation=rotation,
        title=str((fmt.get("tags") or {}).get("title", "")),
    )


def validate_video(info: ProbeInfo, max_hours: float) -> None:
    formats = set(info.format_name.split(","))
    if not (formats & ALLOWED_FORMATS) or not info.has_video:
        raise UserError(
            "Unsupported file",
            "ViralCut accepts MP4, MOV, MKV, AVI and WEBM videos. This file's content is a different type"
            + (" or has no video track." if not info.has_video else "."),
            "Convert it to MP4, then drop it in again.",
            details=f"format={info.format_name} video={info.video_codec} audio={info.audio_codec}",
            code="unsupported_file",
        )
    if info.duration <= 0.5:
        raise UserError(
            "This video is too short or damaged",
            "FFprobe could not find a usable length for it.",
            "Try re-exporting it from your editor, then drop it in again.",
            code="corrupt_file",
        )
    if info.duration > max_hours * 3600 + 1:
        raise UserError(
            "This video is longer than your limit",
            f"It is {info.duration / 3600:.1f} hours long, and the limit is {max_hours:g} hours.",
            "Raise the limit in Settings, or trim the video first.",
            code="too_long",
        )


def extract_audio(src: Path, dst: Path, duration: float, ctx: "JobContext | None" = None) -> None:
    """16 kHz mono 16-bit PCM WAV, the input faster-whisper expects."""
    tmp = dst.with_suffix(".part.wav")

    def prog(sec: float) -> None:
        if ctx and duration > 0:
            ctx.progress(100 * sec / duration, f"Extracted audio: {_mmss(sec)} of {_mmss(duration)}")

    run(["-i", str(src), "-vn", "-map", "0:a:0", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(tmp)],
        ctx=ctx, timeout=max(300, duration * 2), on_progress=prog, what="Audio extraction")
    tmp.replace(dst)


def thumbnail(src: Path, dst: Path, at: float, width: int = 640) -> None:
    run(["-ss", f"{max(0, at):.3f}", "-i", str(src), "-frames:v", "1", "-vf", f"scale={width}:-2", "-q:v", "4",
         str(dst)], timeout=60, what="Thumbnail")


def frame_png(src: Path, dst: Path, at: float, vf: str | None = None, cwd: Path | None = None) -> None:
    args = ["-ss", f"{max(0, at):.3f}", "-i", str(src), "-frames:v", "1"]
    if vf:
        args += ["-vf", vf]
    run(args + [str(dst)], timeout=120, cwd=cwd, what="Frame preview")


def make_preview(src: Path, dst: Path, duration: float, ctx: "JobContext | None" = None) -> None:
    """Small H.264 copy for formats the browser cannot play."""
    tmp = dst.with_name(dst.stem + ".part.mp4")

    def prog(sec: float) -> None:
        if ctx and duration > 0:
            ctx.progress(100 * sec / duration, f"Made a playable preview: {_mmss(sec)} of {_mmss(duration)}")

    run(["-i", str(src), "-map", "0:v:0", "-map", "0:a:0?", "-vf", "scale=-2:'min(540,ih)'", "-c:v", "libx264",
         "-preset", "veryfast", "-crf", "30", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "96k",
         "-movflags", "+faststart", str(tmp)],
        ctx=ctx, timeout=max(600, duration * 4), on_progress=prog, what="Preview copy")
    tmp.replace(dst)


def audio_peaks(src: Path, duration: float, n_peaks: int = 1600, ctx: "JobContext | None" = None,
                rate: int = 4000) -> list[float]:
    """Real waveform peaks, streamed (never the whole file in memory)."""
    cmd = [ffmpeg_bin(), "-hide_banner", "-nostdin", "-v", "error", "-i", str(src), "-vn", "-map", "0:a:0",
           "-ac", "1", "-ar", str(rate), "-f", "s16le", "pipe:1"]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, creationflags=_CREATE_FLAGS)
    if ctx:
        ctx.register_process(proc)
    total = max(1, int(duration * rate))
    per_peak = max(1, total // n_peaks)
    peaks: list[float] = []
    buf = np.zeros(0, dtype=np.int16)
    read = 0
    try:
        assert proc.stdout is not None
        while True:
            chunk = proc.stdout.read(rate * 2 * 10)
            if not chunk:
                break
            arr = np.frombuffer(chunk[: len(chunk) // 2 * 2], dtype=np.int16)
            buf = np.concatenate([buf, arr])
            read += len(arr)
            k = len(buf) // per_peak
            if k:
                block = np.abs(buf[: k * per_peak].astype(np.int32)).reshape(k, per_peak)
                peaks.extend((block.max(axis=1) / 32768.0).tolist())
                buf = buf[k * per_peak:]
            if ctx:
                ctx.check_cancel()
                ctx.progress(min(99.0, 100 * read / total), f"Drew the waveform: {_mmss(read / rate)} of {_mmss(duration)}")
        if len(buf):
            peaks.append(float(np.abs(buf.astype(np.int32)).max() / 32768.0))
        proc.wait(30)
    finally:
        if proc.poll() is None:
            proc.kill()
        if ctx:
            ctx.unregister_process(proc)
    if ctx and ctx.cancelled:
        raise Cancelled()
    if peaks:
        mx = max(peaks) or 1.0
        peaks = [round(p / mx, 3) for p in peaks]
    return peaks


def iter_frames(
    src: Path,
    start: float,
    duration: float,
    fps: float,
    width: int,
    height: int,
    ctx: "JobContext | None" = None,
    gray: bool = False,
) -> Iterator[tuple[float, np.ndarray]]:
    """Stream frames as numpy arrays (RGB or gray), one at a time."""
    pix = "gray" if gray else "rgb24"
    ch = 1 if gray else 3
    cmd = [ffmpeg_bin(), "-hide_banner", "-nostdin", "-v", "error", "-ss", f"{start:.3f}", "-t", f"{duration:.3f}",
           "-i", str(src), "-an", "-vf", f"fps={fps},scale={width}:{height}", "-f", "rawvideo", "-pix_fmt", pix,
           "pipe:1"]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, creationflags=_CREATE_FLAGS)
    if ctx:
        ctx.register_process(proc)
    size = width * height * ch
    i = 0
    try:
        assert proc.stdout is not None
        while True:
            raw = proc.stdout.read(size)
            if len(raw) < size:
                break
            frame = np.frombuffer(raw, dtype=np.uint8).reshape((height, width) if gray else (height, width, 3))
            yield start + i / fps, frame
            i += 1
            if ctx and ctx.cancelled:
                break
    finally:
        if proc.poll() is None:
            proc.kill()
        proc.wait(10)
        if ctx:
            ctx.unregister_process(proc)
    if ctx and ctx.cancelled:
        raise Cancelled()


def _mmss(sec: float) -> str:
    sec = max(0, int(sec))
    h, rem = divmod(sec, 3600)
    m, s = divmod(rem, 60)
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m}:{s:02d}"


def mmss(sec: float) -> str:
    return _mmss(sec)
