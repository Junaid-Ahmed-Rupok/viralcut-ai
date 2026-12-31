"""Export: reframe, burn captions, mix audio, encode, then verify with FFprobe."""

from __future__ import annotations

import re
import shutil
import time
import zipfile
from pathlib import Path
from typing import Any

from .. import config
from ..captions import ass as ass_mod
from ..core import db, settings
from ..core.errors import UserError
from ..core.jobs import JobContext, register
from . import ffmpeg, reframe

QUALITY = {
    # Documented encoder settings (libx264 CRF: lower is better quality and bigger files)
    "standard": {"preset": "veryfast", "crf": 23, "audio": "128k"},
    "high": {"preset": "medium", "crf": 20, "audio": "160k"},
    "maximum": {"preset": "slow", "crf": 17, "audio": "192k"},
}
ASPECTS = {"9:16": (1080, 1920), "1:1": (1080, 1080), "16:9": (1920, 1080)}
RENDER_STAGES = ["track", "captions", "render", "check"]
RESERVED = {"con", "prn", "aux", "nul", *(f"com{i}" for i in range(1, 10)), *(f"lpt{i}" for i in range(1, 10))}


def safe_filename(name: str, fallback: str = "clip") -> str:
    s = re.sub(r"[^\w\u0980-\u09FF\- ]+", "", name, flags=re.U).strip()
    s = re.sub(r"\s+", "-", s)[:80].strip("-.")
    if not s or s.lower() in RESERVED:
        s = fallback
    return s


def default_edit(st: settings.Settings) -> dict[str, Any]:
    return {
        "captions": ass_mod.CaptionSettings().model_dump(),
        "aspect": st.aspect,
        "crop": {"overrides": {}, "offset_x": 0.0},
        "overlays": [],
        "music": None,
        "voice_volume": 1.0,
        "quality": st.quality,
        "fps": "source",
        "srt": False,
    }


def merged_edit(clip_edit: dict[str, Any], st: settings.Settings) -> dict[str, Any]:
    e = default_edit(st)
    for k, v in (clip_edit or {}).items():
        if k in ("captions", "crop") and isinstance(v, dict):
            e[k] = {**e[k], **v}
        elif k in e:
            e[k] = v
    return e


def export_dir(project_id: str, clip_id: str) -> Path:
    st = settings.load()
    root = Path(st.export_folder) if st.export_folder else config.paths().exports
    d = root / project_id / clip_id
    d.mkdir(parents=True, exist_ok=True)
    return d


def clip_words(project: db.Project, clip: db.Clip, edit: dict[str, Any]) -> list[dict[str, Any]]:
    if edit.get("caption_words"):
        return list(edit["caption_words"])
    if not project.transcript:
        return []
    return [w for w in project.transcript.get("words", []) if w["e"] > clip.start and w["s"] < clip.end]


def _out_fps(project: db.Project, edit: dict[str, Any]) -> float:
    f = edit.get("fps", "source")
    if f in (24, 30, 60, "24", "30", "60"):
        return float(f)
    fps = project.fps or 30.0
    if fps > 61:
        fps = 60.0
    return round(fps, 3)


def crop_chain(scene: reframe.Scene, src_w: int, src_h: int, W: int, H: int, offset_x: float,
               cmd_name: str | None, label: str) -> str:
    """A filter chain from [in] to [label] for one scene's layout."""
    crop_w_px = min(src_w, int(round(src_h * W / H / 2)) * 2)
    crop_h_px = min(src_h, int(round(crop_w_px * H / W / 2)) * 2)
    y0 = (src_h - crop_h_px) // 2
    if scene.layout in ("follow", "centre"):
        x_norm = scene.path[0][1] if scene.path else (1 - crop_w_px / src_w) / 2
        x0 = int(max(0, min(src_w - crop_w_px, (x_norm + offset_x) * src_w)))
        cmd = f"sendcmd=f={cmd_name}," if cmd_name else ""
        return (f"{cmd}crop@vc=w={crop_w_px}:h={crop_h_px}:x={x0}:y={y0},"
                f"scale={W}:{H}:flags=lanczos,setsar=1[{label}]")
    if scene.layout == "split":
        ph = H // 2
        parts = []
        for i, face in enumerate(scene.split[:2]):
            cx, cy = face[0], face[1]
            fh = face[2] if len(face) > 2 else 0.3
            # Frame each person from about the chest up: a panel about 2.8 face heights tall.
            ph_src = int(max(0.35 * src_h, min(0.95 * src_h, fh * src_h * 2.8)) / 2) * 2
            pw_src = int(round(ph_src * W / ph / 2)) * 2
            if pw_src > src_w:
                pw_src = src_w // 2 * 2
                ph_src = int(round(pw_src * ph / W / 2)) * 2
            x = int(max(0, min(src_w - pw_src, cx * src_w - pw_src / 2)))
            y = int(max(0, min(src_h - ph_src, cy * src_h - ph_src * 0.42)))
            parts.append(f"[s{label}{i}]crop={pw_src}:{ph_src}:{x}:{y},scale={W}:{ph}:flags=lanczos,setsar=1[p{label}{i}]")
        return (f"split=2[s{label}0][s{label}1];" + ";".join(parts) +
                f";[p{label}0][p{label}1]vstack=inputs=2,setsar=1[{label}]")
    # blur: full frame over a blurred, darkened copy of itself
    bw, bh = max(2, W // 4 // 2 * 2), max(2, H // 4 // 2 * 2)
    return (f"split=2[b{label}][f{label}];[b{label}]scale={bw}:{bh}:force_original_aspect_ratio=increase,"
            f"crop={bw}:{bh},boxblur=12:2,eq=brightness=-0.06,scale={W}:{H}[bb{label}];"
            f"[f{label}]scale={W}:{H}:force_original_aspect_ratio=decrease:flags=lanczos[ff{label}];"
            f"[bb{label}][ff{label}]overlay=(W-w)/2:(H-h)/2,setsar=1[{label}]")


def write_sendcmd(path: Path, scene: reframe.Scene, src_w: int, offset_x: float, crop_w_px: int, t_shift: float) -> None:
    lines = []
    last_x = None
    for t, x_norm in scene.path:
        x = int(max(0, min(src_w - crop_w_px, (x_norm + offset_x) * src_w)))
        if x != last_x:
            lines.append(f"{max(0.0, t - t_shift):.3f} crop@vc x {x};")
            last_x = x
    path.write_text("\n".join(lines) + "\n", "utf-8")


def overlay_events(overlays: list[dict[str, Any]], W: int, H: int) -> str:
    out = []
    for o in overlays:
        text = ass_mod.escape(str(o.get("text", ""))[:200])
        if not text.strip():
            continue
        x = int(float(o.get("x", 0.5)) * W)
        y = int(float(o.get("y", 0.18)) * H)
        size = int(float(o.get("size", 72)) * H / 1920)
        col = ass_mod.inline_color(o.get("color", "#FFFFFF") if re.fullmatch(r"#[0-9a-fA-F]{6}", str(o.get("color", ""))) else "#FFFFFF")
        fam, bold = ass_mod.font_for(text, "auto", 800)
        out.append(f"Dialogue: 1,{ass_mod.ts(float(o.get('start', 0)))},{ass_mod.ts(float(o.get('end', 3)))},Default,,0,0,0,,"
                   f"{{\\an5\\pos({x},{y})\\fn{fam}\\b{1 if bold else 0}\\fs{size}\\c{col}\\bord{max(1, size // 14)}}}{text}")
    return "\n".join(out)


def _prepare_fonts(work: Path) -> None:
    fd = work / "fonts"
    fd.mkdir(exist_ok=True)
    for f in config.FONTS_DIR.glob("*"):
        if f.suffix.lower() in (".ttf", ".otf"):
            dst = fd / f.name
            if not dst.exists():
                shutil.copyfile(f, dst)


def track(ctx: JobContext | None, project: db.Project, clip: db.Clip, src: Path, W: int, H: int,
          edit: dict[str, Any], cache_dir: Path) -> tuple[list[reframe.Scene], list[reframe.Sample], list[str]]:
    key = f"track_{clip.start:.2f}_{clip.end:.2f}.json"
    cached = reframe.load(cache_dir / key)
    if cached is not None:
        samples, cuts_t = cached[1], [s.start for s in cached[0][1:]]
        notes = cached[2]
    else:
        samples, cuts_t, notes = reframe.analyse(src, clip.start, clip.end, project.width, project.height, ctx)
        scenes0 = reframe.plan(samples, cuts_t, clip.end - clip.start, project.width, project.height, 1080, 1920)
        reframe.save(cache_dir / key, scenes0, samples, notes)
    scenes = reframe.plan(samples, cuts_t, clip.end - clip.start, project.width, project.height, W, H,
                          edit.get("crop", {}).get("overrides"))
    return scenes, samples, notes


def build_and_render(
    ctx: JobContext | None,
    project: db.Project,
    clip: db.Clip,
    edit: dict[str, Any],
    work: Path,
    out_path: Path,
    single_frame_at: float | None = None,
) -> dict[str, Any]:
    from ..analysis.pipeline import source_path

    st = settings.load()
    W, H = ASPECTS.get(edit.get("aspect", "9:16"), ASPECTS["9:16"])
    src = source_path(project)
    dur = round(clip.end - clip.start, 3)
    notes: list[str] = []
    cache_dir = config.paths().project_dir(project.id) / "tracking"
    cache_dir.mkdir(parents=True, exist_ok=True)

    if ctx:
        ctx.stage("track", "Finding faces and scene cuts")
    scenes, samples, tnotes = track(ctx, project, clip, src, W, H, edit, cache_dir)
    notes += tnotes
    if ctx:
        ctx.stage_done("track", f"Planned {len(scenes)} scene{'s' if len(scenes) != 1 else ''}: "
                       + ", ".join(sorted({s.layout for s in scenes})))
        ctx.stage("captions", "Writing captions")
    crop_w_px = min(project.width, int(round(project.height * W / H / 2)) * 2)
    crop_h_px = min(project.height, int(round(crop_w_px * H / W / 2)) * 2)
    upscale = H / max(1, crop_h_px) if any(s.layout in ("follow", "centre") for s in scenes) else W / max(1, project.width)
    if upscale > 1.5:
        notes.append(f"The source is low resolution for this crop, so it is enlarged {upscale:.1f} times and may look soft.")

    cs = ass_mod.CaptionSettings(**edit.get("captions", {}))
    words = clip_words(project, clip, edit) if clip.mode != "action" else []
    boxes = reframe.face_boxes_out(samples, scenes, project.width, project.height, W, H)
    has_caps = cs.enabled and bool(words)
    overlays = edit.get("overlays", [])
    ass_text = ass_mod.build_ass(words if has_caps else [], clip.start, clip.end, W, H, cs, boxes)
    ov = overlay_events(overlays, W, H)
    if ov:
        ass_text += ov + "\n"
    (work / "captions.ass").write_text(ass_text, "utf-8")
    _prepare_fonts(work)
    if words and any(re.search(r"[\u0980-\u09FF]", w["w"]) for w in words):
        notes.append("Bangla captions use Noto Sans Bengali.")
    if ctx:
        ctx.stage_done("captions", "Captions ready" if has_caps else "No captions for this clip")
        ctx.stage("render", "Rendering the video")

    fps = _out_fps(project, edit)
    q = QUALITY.get(edit.get("quality", st.quality), QUALITY["high"])
    music = edit.get("music") or None
    music_path: Path | None = None
    if music and music.get("file_id"):
        mp = config.paths().project_dir(project.id) / "music" / f"{music['file_id']}"
        cands = list(mp.parent.glob(f"{music['file_id']}.*")) if mp.parent.exists() else []
        music_path = cands[0] if cands else None
    voice_vol = float(edit.get("voice_volume", 1.0))
    music_vol = float((music or {}).get("volume", 0.3))
    offset_x = float(edit.get("crop", {}).get("offset_x", 0.0))
    t0 = clip.start
    if single_frame_at is not None:
        t0 = clip.start + max(0.0, min(dur - 0.05, single_frame_at))

    simple = all(s.layout in ("follow", "centre") for s in scenes)
    if single_frame_at is not None:
        rel = single_frame_at
        sc = next((s for s in scenes if s.start <= rel < s.end), scenes[-1])
        if sc.layout in ("follow", "centre") and sc.path:
            x_norm = min(sc.path, key=lambda p: abs(p[0] - rel))[1]
            sc = reframe.Scene(sc.start, sc.end, sc.layout, path=[[0.0, x_norm]])
        chain = crop_chain(sc, project.width, project.height, W, H, offset_x, None, "v0")
        # Shift caption times so the frame shows what plays at this moment.
        shifted = ass_mod.build_ass(words if has_caps else [], t0, clip.end, W, H, cs, None)
        if ov:
            shifted += overlay_events([{**o, "start": float(o.get("start", 0)) - rel, "end": float(o.get("end", 3)) - rel}
                                       for o in overlays], W, H) + "\n"
        (work / "frame.ass").write_text(shifted, "utf-8")
        fg = f"[0:v]{chain};[v0]ass=frame.ass:fontsdir=fonts[vout]"
        ffmpeg.run(["-ss", f"{t0:.3f}", "-i", str(src), "-filter_complex", fg, "-map", "[vout]", "-frames:v", "1",
                    str(out_path)], cwd=work, timeout=120, what="Frame preview")
        return {"notes": notes}

    def progress(sec: float, base: float = 0.0, span: float = 100.0) -> None:
        if ctx:
            pct = base + span * min(1.0, sec / max(0.1, dur))
            el = time.monotonic() - t_start
            speed = sec / el if el > 0.5 else 0
            eta = (dur - sec) / speed if speed > 0 and span == 100.0 else None
            ctx.progress(pct, f"Rendered {ffmpeg.mmss(sec)} of {ffmpeg.mmss(dur)}", eta=eta)

    t_start = time.monotonic()
    timeout = max(600.0, dur * 40)
    audio_inputs: list[str] = []
    afilter = ""
    if project.has_audio and music_path:
        audio_inputs = ["-stream_loop", "-1", "-i", str(music_path)]
        afilter = (f"[0:a]volume={voice_vol:.3f}[va];[1:a]volume={music_vol:.3f},atrim=0:{dur:.3f}[ma];"
                   f"[va][ma]amix=inputs=2:duration=first:normalize=0[aout]")
    elif project.has_audio:
        afilter = f"[0:a]volume={voice_vol:.3f}[aout]"
    elif music_path:
        audio_inputs = ["-stream_loop", "-1", "-i", str(music_path)]
        afilter = f"[1:a]volume={music_vol:.3f},atrim=0:{dur:.3f}[aout]"
    enc = ["-c:v", "libx264", "-preset", q["preset"], "-crf", str(q["crf"]), "-pix_fmt", "yuv420p",
           "-profile:v", "high", "-r", f"{fps}", "-fps_mode", "cfr", "-movflags", "+faststart"]
    aenc = ["-c:a", "aac", "-b:a", q["audio"], "-ar", "48000"] if afilter else ["-an"]
    tmp_out = out_path.with_name(out_path.stem + ".part.mp4")

    if simple:
        sc = scenes[0]
        merged = reframe.Scene(0.0, dur, "follow", path=[p for s in scenes for p in s.path])
        write_sendcmd(work / "crop.cmd", merged, project.width, offset_x, crop_w_px, 0.0)
        chain = crop_chain(merged if sc.path else sc, project.width, project.height, W, H, offset_x, "crop.cmd", "v0")
        fg = f"[0:v]{chain};[v0]ass=captions.ass:fontsdir=fonts[vout]"
        if afilter:
            fg += ";" + afilter
        args = ["-ss", f"{clip.start:.3f}", "-t", f"{dur:.3f}", "-i", str(src)] + audio_inputs + [
            "-filter_complex", fg, "-map", "[vout]"] + (["-map", "[aout]"] if afilter else []) + enc + aenc + [
            "-t", f"{dur:.3f}", str(tmp_out)]
        ffmpeg.run(args, ctx=ctx, timeout=timeout, on_progress=lambda s: progress(s), cwd=work, what="Render")
    else:
        # Mixed layouts: render each scene losslessly-close, then join and finish in one pass.
        parts = []
        for i, sc in enumerate(scenes):
            if ctx:
                ctx.check_cancel()
            seg_dur = sc.end - sc.start
            cmd_name = None
            if sc.layout == "follow" and sc.path:
                cmd_name = f"crop{i}.cmd"
                write_sendcmd(work / cmd_name, sc, project.width, offset_x, crop_w_px, sc.start)
            chain = crop_chain(sc, project.width, project.height, W, H, offset_x, cmd_name, "v0")
            part = work / f"part{i:03d}.mp4"
            base = 80 * sc.start / dur
            ffmpeg.run(["-ss", f"{clip.start + sc.start:.3f}", "-t", f"{seg_dur:.3f}", "-i", str(src),
                        "-filter_complex", f"[0:v]{chain}", "-map", "[v0]", "-an", "-c:v", "libx264",
                        "-preset", "veryfast", "-crf", "14", "-pix_fmt", "yuv420p", "-r", f"{fps}", "-fps_mode", "cfr",
                        "-t", f"{seg_dur:.3f}", str(part)],
                       ctx=ctx, timeout=timeout, cwd=work, what="Render",
                       on_progress=lambda s, b=base, sd=seg_dur: progress(s * dur / max(0.1, sd) * sd / dur, b,
                                                                           80 * sd / dur))
            parts.append(part.name)
        (work / "parts.txt").write_text("".join(f"file '{p}'\n" for p in parts), "utf-8")
        fg = "[0:v]ass=captions.ass:fontsdir=fonts[vout]"
        a_in = ["-ss", f"{clip.start:.3f}", "-t", f"{dur:.3f}", "-i", str(src)] if project.has_audio else []
        m_in = audio_inputs
        mi = 2 if project.has_audio else 1
        if project.has_audio and music_path:
            afilter2 = (f"[1:a]volume={voice_vol:.3f}[va];[2:a]volume={music_vol:.3f},atrim=0:{dur:.3f}[ma];"
                        f"[va][ma]amix=inputs=2:duration=first:normalize=0[aout]")
        elif project.has_audio:
            afilter2 = f"[1:a]volume={voice_vol:.3f}[aout]"
        elif music_path:
            afilter2 = f"[{mi}:a]volume={music_vol:.3f},atrim=0:{dur:.3f}[aout]"
        else:
            afilter2 = ""
        if afilter2:
            fg += ";" + afilter2
        args = ["-f", "concat", "-safe", "0", "-i", "parts.txt"] + a_in + m_in + ["-filter_complex", fg,
                                                                                   "-map", "[vout]"]
        if afilter2:
            args += ["-map", "[aout]"]
        args += enc + aenc + ["-t", f"{dur:.3f}", str(tmp_out)]
        ffmpeg.run(args, ctx=ctx, timeout=timeout, cwd=work, what="Render",
                   on_progress=lambda s: progress(s, 80, 20))
    tmp_out.replace(out_path)
    if ctx:
        ctx.stage_done("render", "Rendered the video")
    return {"notes": notes, "scenes": [{"start": s.start, "end": s.end, "layout": s.layout, "why": s.why,
                                        "confidence": round(s.confidence, 2)} for s in scenes],
            "expected": {"duration": dur, "width": W, "height": H, "audio": bool(afilter), "fps": fps}}


def verify(path: Path, expected: dict[str, Any]) -> dict[str, Any]:
    info = ffmpeg.probe(path)
    problems = []
    if abs(info.duration - expected["duration"]) > max(0.25, 2.0 / max(1.0, expected["fps"])):
        problems.append(f"duration is {info.duration:.2f} s, expected {expected['duration']:.2f} s")
    if (info.width, info.height) != (expected["width"], expected["height"]):
        problems.append(f"size is {info.width}×{info.height}, expected {expected['width']}×{expected['height']}")
    if info.video_codec != "h264":
        problems.append(f"video codec is {info.video_codec}, expected h264")
    if expected["audio"] and info.audio_codec != "aac":
        problems.append(f"audio is '{info.audio_codec or 'missing'}', expected aac")
    if problems:
        raise UserError("The exported file did not pass its check", "; ".join(problems).capitalize() + ".",
                        "Try exporting again. If it fails again, try Standard quality.", code="verify_failed")
    return {"duration": round(info.duration, 3), "width": info.width, "height": info.height,
            "video_codec": info.video_codec, "audio_codec": info.audio_codec, "fps": info.fps,
            "size_bytes": path.stat().st_size}


@register("render", RENDER_STAGES)
def render_job(ctx: JobContext) -> dict[str, Any]:
    st = settings.load()
    with db.session() as s:
        clip = s.get(db.Clip, ctx.clip_id)
        if clip is None or clip.status == "deleted":
            raise UserError("Clip not found", "It may have been deleted.", "Go back to the project.", code="not_found")
        project = s.get(db.Project, clip.project_id)
        assert project is not None
        s.expunge(clip)
        s.expunge(project)
    edit = merged_edit(clip.edit, st)
    work = config.paths().tmp / f"render_{ctx.job_id}"
    work.mkdir(parents=True, exist_ok=True)
    try:
        name = safe_filename(ctx.payload.get("filename") or clip.title or "clip", f"clip-{clip.rank + 1}")
        out_dir = export_dir(project.id, clip.id)
        out = out_dir / f"{name}.mp4"
        res = build_and_render(ctx, project, clip, edit, work, out)
        ctx.stage("check", "Checking the exported file")
        check = verify(out, res["expected"])
        files = [out.name]
        if edit.get("srt") and project.transcript:
            words = clip_words(project, clip, edit)
            (out_dir / f"{name}.srt").write_text(ass_mod.build_srt(words, clip.start, clip.end), "utf-8")
            files.append(f"{name}.srt")
        warnings = list(res["notes"])
        if (clip.end - clip.start) > 60 and edit.get("music"):
            warnings.append("This clip is over 60 seconds and has added music. YouTube blocks Shorts longer than "
                            "one minute that have an active Content ID claim.")
        ctx.stage_done("check", "Checked: " + f"{check['width']}×{check['height']}, {check['duration']:.1f} s, "
                       f"{check['video_codec']} and {check['audio_codec'] or 'no audio'}")
        export = {"files": files, "check": check, "warnings": warnings, "scenes": res["scenes"],
                  "at": db.now().isoformat(), "edit_quality": edit.get("quality")}
        with db.session() as s:
            c = s.get(db.Clip, clip.id)
            if c is not None:
                c.export = export
                c.status = "exported"
        db.bump_stat("clips_made")
        return {"message": "Exported", "export": export}
    finally:
        shutil.rmtree(work, ignore_errors=True)


@register("zip", ["render"], lane="light")
def zip_job(ctx: JobContext) -> dict[str, Any]:
    pid = ctx.project_id or ""
    ctx.stage("render", "Packing the clips into a ZIP file")
    with db.session() as s:
        clips = [c for c in s.query(db.Clip).filter(db.Clip.project_id == pid).order_by(db.Clip.rank).all()
                 if c.export and c.status != "deleted"]
        rows = [(c.id, list(c.export.get("files", []))) for c in clips]
    if not rows:
        raise UserError("No exported clips yet", "Only clips that have been exported can go in the ZIP file.",
                        "Export one or more clips first.", code="nothing_to_zip")
    out = config.paths().exports / pid / "all-clips.zip"
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(".part")
    used: set[str] = set()
    with zipfile.ZipFile(tmp, "w", compression=zipfile.ZIP_STORED) as z:
        for k, (cid, files) in enumerate(rows):
            d = export_dir(pid, cid)
            for f in files:
                p = d / f
                if not p.exists():
                    continue
                arc = f
                n = 2
                while arc in used:
                    arc = f"{Path(f).stem}-{n}{Path(f).suffix}"
                    n += 1
                used.add(arc)
                z.write(p, arc)
            ctx.check_cancel()
            ctx.progress(100 * (k + 1) / len(rows), f"Packed {k + 1} of {len(rows)} clips")
    tmp.replace(out)
    ctx.stage_done("render", "ZIP file ready")
    return {"message": "ZIP ready", "zip": out.name}
