"""HTTP API. The browser only ever sends IDs, never file paths."""

from __future__ import annotations

import asyncio
import shutil
import urllib.parse
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from pydantic import BaseModel, Field

from .. import __version__, config
from ..analysis import llm, pipeline
from ..analysis.transcript import build_sentences, edit_sentence, text_between
from ..captions.ass import STYLE_LABELS, CaptionSettings
from ..core import db, models, settings, system
from ..core.errors import UserError
from ..core.jobs import job_to_dict, manager
from ..importers.youtube import YouTubeDetails, video_id
from ..video import ffmpeg, render
from .common import check_id, clip_out, get_clip, get_project, project_out, transcript_out

router = APIRouter(prefix="/api")

MUSIC_EXTS = {"mp3", "wav", "m4a", "aac", "ogg", "flac", "opus"}


# --- system -------------------------------------------------------------------

@router.get("/health")
def health() -> dict[str, Any]:
    return {"ok": True, "version": __version__}


@router.get("/system/check")
def system_check() -> dict[str, Any]:
    st = settings.load()
    mem = system.memory()
    dsk = system.disk(config.paths().root)
    ffv = ffmpeg.version()
    ost = llm.ollama_status(st.ollama_url)
    ms = models.status(st.ollama_url)
    checks = [
        {"id": "ffmpeg", "label": "FFmpeg", "ok": bool(ffv and ffmpeg.find_binary("ffprobe")),
         "detail": ffv or "Not found. Install FFmpeg and restart ViralCut.", "required": True},
        {"id": "libass", "label": "Caption support in FFmpeg (libass)", "ok": ffmpeg.has_libass(),
         "detail": "Needed to burn captions into the video.", "required": True},
        {"id": "ollama", "label": "Ollama (local language model)", "ok": ost["running"],
         "detail": "Running" if ost["running"] else "Not running. ViralCut still works in Basic mode.",
         "required": False},
        {"id": "memory", "label": "Memory", "ok": mem["total_gb"] >= 7.5 or mem["total_gb"] == 0,
         "detail": f"{mem['total_gb']} GB total, {mem['available_gb']} GB free", "required": False},
        {"id": "disk", "label": "Free disk space", "ok": dsk["free_gb"] >= 5,
         "detail": f"{dsk['free_gb']} GB free where ViralCut keeps its files", "required": False},
    ]
    return {"checks": checks, "models": ms, "memory": mem, "disk": dsk, "cpu": system.cpu(), "gpu": system.gpu(),
            "version": __version__, "data_folder_name": config.paths().root.name}


@router.get("/dashboard")
def dashboard() -> dict[str, Any]:
    with db.session() as s:
        projects = s.query(db.Project).order_by(db.Project.updated_at.desc()).limit(6).all()
        counts = {p.id: s.query(db.Clip).filter(db.Clip.project_id == p.id, db.Clip.status != "deleted").count()
                  for p in projects}
        recent = [project_out(p, counts[p.id]) for p in projects]
        jobs = s.query(db.Job).filter(db.Job.status.in_(["queued", "running"])).order_by(db.Job.created_at).all()
        active = [job_to_dict(j) for j in jobs]
        total_projects = s.query(db.Project).count()
    return {
        "recent": recent,
        "jobs": active,
        "stats": {"videos_processed": db.get_stat("videos_processed"), "clips_made": db.get_stat("clips_made"),
                  "projects": total_projects},
        "disk": system.disk(config.paths().root),
    }


# --- settings -------------------------------------------------------------------

class SettingsIn(BaseModel):
    changes: dict[str, Any]


@router.get("/settings")
def get_settings() -> dict[str, Any]:
    return {"settings": settings.load().model_dump(), "recommended": settings.RECOMMENDED,
            "hf_token_set": bool(settings.get_secret("hf_token")),
            "speech_models": models.SPEECH_MODELS, "llm_models": llm.MODELS, "caption_styles": STYLE_LABELS}


@router.put("/settings")
def put_settings(body: SettingsIn) -> dict[str, Any]:
    try:
        st = settings.save(body.changes)
    except Exception as e:  # noqa: BLE001
        raise UserError("That setting is not valid", "One of the values is outside what ViralCut accepts.",
                        "Pick a value from the list.", details=str(e)) from e
    if st.export_folder:
        p = Path(st.export_folder)
        if not p.is_absolute():
            settings.save({"export_folder": ""})
            raise UserError("Export folder must be a full path", "For example C:\\Users\\you\\Videos\\Clips.",
                            "Type the full folder path, or leave it empty for the default.")
    return get_settings()


class TokenIn(BaseModel):
    token: str = Field(min_length=8, max_length=200)


@router.put("/settings/hf-token")
def put_token(body: TokenIn) -> dict[str, Any]:
    settings.set_secret("hf_token", body.token.strip())
    return {"hf_token_set": True}


@router.delete("/settings/hf-token")
def delete_token() -> dict[str, Any]:
    settings.set_secret("hf_token", None)
    return {"hf_token_set": False}


@router.get("/models")
def get_models() -> dict[str, Any]:
    return models.status(settings.load().ollama_url)


class DownloadIn(BaseModel):
    kind: str = Field(pattern="^(speech|llm|faces)$")
    id: str = Field(max_length=40)


@router.post("/models/download")
def download_model(body: DownloadIn) -> dict[str, Any]:
    jid = manager.submit("download", {"kind": body.kind, "id": body.id})
    return {"job_id": jid}


@router.delete("/models/{kind}/{mid}")
def delete_model(kind: str, mid: str) -> dict[str, Any]:
    models.delete_model(kind, mid, settings.load().ollama_url)
    return models.status(settings.load().ollama_url)


@router.get("/storage")
def storage() -> dict[str, Any]:
    p = config.paths()
    return {"media_bytes": system.folder_size(p.media), "exports_bytes": system.folder_size(p.exports),
            "models_bytes": system.folder_size(p.models), "temp_bytes": system.folder_size(p.tmp) +
            system.folder_size(p.uploads), "disk": system.disk(p.root)}


@router.post("/storage/clear-temp")
def clear_temp() -> dict[str, Any]:
    p = config.paths()
    with db.session() as s:
        running = s.query(db.Job).filter(db.Job.status == "running").count()
    if running:
        raise UserError("A job is running", "Temporary files may be in use right now.",
                        "Wait for the job to finish, then clear temporary files.", code="busy")
    for d in (p.tmp, p.uploads):
        shutil.rmtree(d, ignore_errors=True)
        d.mkdir(parents=True, exist_ok=True)
    return storage()


# --- jobs -------------------------------------------------------------------------

@router.get("/jobs")
def list_jobs(active: bool = False, project_id: str | None = None, limit: int = 30) -> dict[str, Any]:
    with db.session() as s:
        q = s.query(db.Job)
        if active:
            q = q.filter(db.Job.status.in_(["queued", "running"]))
        if project_id:
            q = q.filter(db.Job.project_id == check_id(project_id))
        rows = q.order_by(db.Job.created_at.desc()).limit(min(200, limit)).all()
        return {"jobs": [job_to_dict(j) for j in rows]}


@router.get("/jobs/{jid}")
def get_job(jid: str) -> dict[str, Any]:
    with db.session() as s:
        j = s.get(db.Job, check_id(jid))
        if j is None:
            raise UserError("Job not found", "It may have been cleared.", "Go back to the dashboard.", status=404)
        return job_to_dict(j)


@router.post("/jobs/{jid}/cancel")
def cancel_job(jid: str) -> dict[str, Any]:
    ok = manager.cancel(check_id(jid))
    return {"cancelled": ok}


# --- import -------------------------------------------------------------------------

@router.post("/uploads")
async def upload(request: Request) -> dict[str, Any]:
    st = settings.load()
    raw_name = urllib.parse.unquote(request.headers.get("x-filename", "video.mp4"))[:300]
    name = Path(raw_name).name
    ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
    if ext not in ffmpeg.VIDEO_EXTS:
        raise UserError("Unsupported file type", "ViralCut accepts MP4, MOV, MKV, AVI and WEBM videos.",
                        "Convert the file to MP4 and drop it in again.", code="unsupported_file")
    if request.query_params.get("rights") != "1":
        raise UserError("Please confirm you can edit this video",
                        "ViralCut asks you to confirm that you own the video or have permission to edit it.",
                        "Tick the box, then try again.", code="rights_required")
    length = int(request.headers.get("content-length") or 0)
    limit = int(st.max_upload_gb * 2**30)
    if length > limit:
        raise UserError("This file is larger than your limit",
                        f"It is {length / 2**30:.1f} GB and the limit is {st.max_upload_gb:g} GB.",
                        "Raise the limit in Settings, or trim the video first.", code="too_large", status=413)
    need = int(length * 1.3) + 2**30
    free = system.disk(config.paths().root)["free_bytes"]
    if free < need:
        raise UserError("Not enough free disk space",
                        f"This video needs about {need / 2**30:.1f} GB for the copy, its sound track and exports, "
                        f"and {free / 2**30:.1f} GB is free.",
                        "Free some space (for example, Settings, Storage, Clear temporary files), then try again.",
                        code="low_disk", status=507)
    yt = None
    yt_raw = request.query_params.get("youtube")
    if yt_raw:
        try:
            import json

            yt = json.loads(yt_raw)
            if not isinstance(yt, dict) or not video_id(str(yt.get("url", ""))):
                yt = None
        except ValueError:
            yt = None
    with db.session() as s:
        p = db.Project(name=Path(name).stem[:200] or "Untitled video", source_name=name, source_ext=ext,
                       rights_confirmed=True, rights_confirmed_at=db.now(), status="importing",
                       youtube=yt, options={})
        s.add(p)
        s.flush()
        pid = p.id
    dst = pipeline.project_dir(pid) / f"source.{ext}"
    tmp = dst.with_suffix(".part")
    written = 0
    try:
        with open(tmp, "wb") as f:
            async for chunk in request.stream():
                written += len(chunk)
                if written > limit:
                    raise UserError("This file is larger than your limit", f"The limit is {st.max_upload_gb:g} GB.",
                                    "Raise the limit in Settings, or trim the video first.", code="too_large",
                                    status=413)
                await asyncio.to_thread(f.write, chunk)
        tmp.replace(dst)
        info = await asyncio.to_thread(ffmpeg.probe, dst)
        ffmpeg.validate_video(info, st.max_duration_hours)
    except BaseException:
        tmp.unlink(missing_ok=True)
        shutil.rmtree(pipeline.project_dir(pid), ignore_errors=True)
        with db.session() as s:
            row = s.get(db.Project, pid)
            if row is not None:
                s.delete(row)
        raise
    with db.session() as s:
        p = s.get(db.Project, pid)
        assert p is not None
        p.size_bytes = written
        p.duration, p.width, p.height, p.fps = info.duration, info.width, info.height, info.fps
        p.has_audio, p.video_codec, p.audio_codec = info.has_audio, info.video_codec, info.audio_codec
        p.needs_preview = not info.browser_playable()
        if yt and yt.get("title"):
            p.name = str(yt["title"])[:200]
        out = project_out(p, 0)
    jid = manager.submit("prepare", project_id=pid)
    return {"project": out, "job_id": jid}


class LinkIn(BaseModel):
    url: str = Field(max_length=500)


@router.post("/youtube/preview")
def youtube_preview(body: LinkIn) -> dict[str, Any]:
    return YouTubeDetails().describe(body.url)


@router.post("/youtube/validate")
def youtube_validate(body: LinkIn) -> dict[str, Any]:
    vid = video_id(body.url)
    return {"valid": bool(vid), "id": vid}


# --- projects ---------------------------------------------------------------------

@router.get("/projects")
def list_projects(q: str = "") -> dict[str, Any]:
    with db.session() as s:
        query = s.query(db.Project)
        if q.strip():
            like = f"%{q.strip()[:100]}%"
            query = query.filter(db.Project.name.ilike(like) | db.Project.source_name.ilike(like))
        rows = query.order_by(db.Project.updated_at.desc()).all()
        return {"projects": [project_out(p, s.query(db.Clip).filter(db.Clip.project_id == p.id,
                                                                    db.Clip.status != "deleted").count())
                             for p in rows]}


@router.get("/projects/{pid}")
def get_project_route(pid: str) -> dict[str, Any]:
    with db.session() as s:
        p = get_project(s, pid)
        n = s.query(db.Clip).filter(db.Clip.project_id == p.id, db.Clip.status != "deleted").count()
        jobs = s.query(db.Job).filter(db.Job.project_id == p.id).order_by(db.Job.created_at.desc()).limit(5).all()
        return {"project": project_out(p, n), "jobs": [job_to_dict(j) for j in jobs]}


class ProjectPatch(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=200)
    youtube: dict[str, Any] | None = None


@router.patch("/projects/{pid}")
def patch_project(pid: str, body: ProjectPatch) -> dict[str, Any]:
    with db.session() as s:
        p = get_project(s, pid)
        if body.name is not None:
            p.name = body.name.strip()
        if body.youtube is not None:
            if not video_id(str(body.youtube.get("url", ""))):
                raise UserError("That is not a YouTube video link", "The link could not be recognised.",
                                "Paste the link again.", code="invalid_link")
            p.youtube = {k: str(v)[:500] for k, v in body.youtube.items()
                         if k in ("id", "url", "kind", "title", "channel", "channel_url", "thumbnail")}
        return {"project": project_out(p)}


@router.delete("/projects/{pid}")
def delete_project(pid: str) -> dict[str, Any]:
    with db.session() as s:
        p = get_project(s, pid)
        for j in s.query(db.Job).filter(db.Job.project_id == p.id, db.Job.status.in_(["queued", "running"])):
            manager.cancel(j.id)
    # Give a running job a moment to stop before its files go.
    import time

    for _ in range(50):
        with db.session() as s:
            if not s.query(db.Job).filter(db.Job.project_id == pid, db.Job.status == "running").count():
                break
        time.sleep(0.1)
    with db.session() as s:
        p = get_project(s, pid)
        s.query(db.Clip).filter(db.Clip.project_id == p.id).delete()
        s.delete(p)
    shutil.rmtree(config.paths().project_dir(pid), ignore_errors=True)
    shutil.rmtree(config.paths().exports / pid, ignore_errors=True)
    st = settings.load()
    if st.export_folder:
        shutil.rmtree(Path(st.export_folder) / pid, ignore_errors=True)
    return {"deleted": True}


class AnalyzeIn(BaseModel):
    length: str = Field("auto", pattern="^(auto|15|30|45|60|90)$")
    audience: str = Field("", max_length=300)
    language: str = Field("auto", pattern="^(auto|en|bn)$")
    mode: str = Field("auto", pattern="^(auto|basic|action)$")
    max_clips: int = Field(10, ge=1, le=30)


@router.post("/projects/{pid}/analyze")
def analyze(pid: str, body: AnalyzeIn) -> dict[str, Any]:
    with db.session() as s:
        p = get_project(s, pid)
        if p.status == "importing":
            raise UserError("Still importing", "The video is still being read.", "Wait a moment, then start again.",
                            code="busy")
        busy = s.query(db.Job).filter(db.Job.project_id == p.id, db.Job.kind == "analyze",
                                      db.Job.status.in_(["queued", "running"])).first()
        if busy:
            return {"job_id": busy.id}
        language_changed = (p.options or {}).get("language", "auto") != body.language
        p.options = body.model_dump()
        if language_changed and not p.transcript_edited:
            p.transcript = None
        # A fresh analysis replaces earlier suggestions that were never edited or exported.
        s.query(db.Clip).filter(db.Clip.project_id == p.id, db.Clip.status == "suggested").delete()
        cache = pipeline.project_dir(p.id) / "analysis_cache.json"
        cache.unlink(missing_ok=True)
    jid = manager.submit("analyze", project_id=pid)
    return {"job_id": jid}


@router.post("/projects/{pid}/more-clips")
def more_clips(pid: str, count: int = 5) -> dict[str, Any]:
    with db.session() as s:
        p = get_project(s, pid)
        if p.status != "ready":
            raise UserError("Analysis is not finished", "More clips come from a finished analysis.",
                            "Wait for the analysis to finish.", code="busy")
    return {"job_id": manager.submit("more_clips", {"count": max(1, min(20, count))}, project_id=pid)}


@router.get("/projects/{pid}/waveform")
def waveform(pid: str) -> Response:
    d = config.paths().project_dir(check_id(pid))
    f = d / "waveform.json"
    if not f.exists():
        return JSONResponse({"peaks": [], "duration": 0, "ready": False})
    return FileResponse(f, media_type="application/json")


@router.get("/projects/{pid}/thumb")
def thumb(pid: str) -> Response:
    f = config.paths().project_dir(check_id(pid)) / "thumb.jpg"
    if not f.exists():
        return Response(status_code=404)
    return FileResponse(f, media_type="image/jpeg", headers={"Cache-Control": "max-age=60"})


@router.get("/projects/{pid}/video")
def video(pid: str) -> Response:
    with db.session() as s:
        p = get_project(s, pid)
        d = config.paths().project_dir(p.id)
        f = d / "preview.mp4" if p.needs_preview else d / f"source.{p.source_ext}"
        ext = "mp4" if p.needs_preview else p.source_ext
    if not f.exists():
        return Response(status_code=404)
    media = {"mp4": "video/mp4", "mov": "video/mp4", "webm": "video/webm", "mkv": "video/x-matroska",
             "avi": "video/x-msvideo"}.get(ext, "video/mp4")
    return FileResponse(f, media_type=media)


@router.get("/projects/{pid}/transcript")
def get_transcript(pid: str) -> dict[str, Any]:
    with db.session() as s:
        return transcript_out(get_project(s, pid))


class SentenceEdit(BaseModel):
    text: str = Field(max_length=2000)


@router.put("/projects/{pid}/transcript/sentences/{idx}")
def edit_transcript(pid: str, idx: int, body: SentenceEdit) -> dict[str, Any]:
    with db.session() as s:
        p = get_project(s, pid)
        if not p.transcript:
            raise UserError("No transcript yet", "This project has not been transcribed.", "Analyse it first.")
        words = p.transcript["words"]
        sents = build_sentences(words)
        if not 0 <= idx < len(sents):
            raise UserError("Sentence not found", "The transcript changed.", "Reload the page.", status=404)
        new_words = edit_sentence(words, sents[idx], body.text.strip())
        p.transcript = {**p.transcript, "words": new_words}
        p.transcript_edited = True
        new_sents = build_sentences(new_words)
        # Keep each clip's text in step with the corrected transcript.
        for c in s.query(db.Clip).filter(db.Clip.project_id == p.id):
            if c.first_sentence >= 0:
                inside = [x.i for x in new_sents if x.end > c.start + 0.01 and x.start < c.end - 0.01]
                if inside:
                    c.first_sentence, c.last_sentence = inside[0], inside[-1]
                    c.text = text_between(new_sents, inside[0], inside[-1])
        return transcript_out(p)


@router.post("/projects/{pid}/zip")
def make_zip(pid: str) -> dict[str, Any]:
    with db.session() as s:
        get_project(s, pid)
    return {"job_id": manager.submit("zip", project_id=pid)}


@router.get("/projects/{pid}/zip")
def get_zip(pid: str) -> Response:
    with db.session() as s:
        p = get_project(s, pid)
        name = render.safe_filename(p.name, "clips")
    f = config.paths().exports / check_id(pid) / "all-clips.zip"
    if not f.exists():
        return Response(status_code=404)
    return FileResponse(f, media_type="application/zip", filename=f"{name}-clips.zip")


@router.post("/projects/{pid}/music")
async def upload_music(pid: str, request: Request) -> dict[str, Any]:
    with db.session() as s:
        get_project(s, pid)
    raw = urllib.parse.unquote(request.headers.get("x-filename", "music.mp3"))
    ext = raw.rsplit(".", 1)[-1].lower() if "." in raw else ""
    if ext not in MUSIC_EXTS:
        raise UserError("Unsupported music file", "ViralCut accepts MP3, WAV, M4A, AAC, OGG, FLAC and OPUS.",
                        "Convert the file and try again.", code="unsupported_file")
    fid = db.new_id()
    d = config.paths().project_dir(pid) / "music"
    d.mkdir(parents=True, exist_ok=True)
    dst = d / f"{fid}.{ext}"
    size = 0
    with open(dst, "wb") as f:
        async for chunk in request.stream():
            size += len(chunk)
            if size > 300 * 2**20:
                f.close()
                dst.unlink(missing_ok=True)
                raise UserError("Music file too large", "The limit for music is 300 MB.", "Use a shorter file.",
                                status=413)
            await asyncio.to_thread(f.write, chunk)
    try:
        info = await asyncio.to_thread(ffmpeg.probe, dst)
        if not info.has_audio:
            raise UserError("No sound in that file", "The file has no audio track.", "Pick another music file.")
    except UserError:
        dst.unlink(missing_ok=True)
        raise
    return {"file_id": fid, "name": Path(raw).name[:200], "duration": info.duration}


# --- clips --------------------------------------------------------------------------

@router.get("/projects/{pid}/clips")
def list_clips(pid: str, include_deleted: bool = False) -> dict[str, Any]:
    with db.session() as s:
        p = get_project(s, pid)
        q = s.query(db.Clip).filter(db.Clip.project_id == p.id)
        if not include_deleted:
            q = q.filter(db.Clip.status != "deleted")
        rows = q.order_by(db.Clip.score.desc()).all()
        return {"clips": [clip_out(c) for c in rows]}


@router.get("/clips")
def recent_clips(limit: int = 12) -> dict[str, Any]:
    with db.session() as s:
        rows = (s.query(db.Clip).filter(db.Clip.status != "deleted").order_by(db.Clip.updated_at.desc())
                .limit(min(50, limit)).all())
        names = {p.id: p.name for p in s.query(db.Project).filter(db.Project.id.in_({c.project_id for c in rows}))}
        return {"clips": [clip_out(c) | {"project_name": names.get(c.project_id, "")} for c in rows]}


@router.get("/clips/{cid}")
def get_clip_route(cid: str) -> dict[str, Any]:
    with db.session() as s:
        c = get_clip(s, cid)
        p = get_project(s, c.project_id)
        edit = render.merged_edit(c.edit, settings.load())
        words = render.clip_words(p, c, edit) if c.mode != "action" else []
        # Words around the clip, so the trim handles can grow it with captions intact.
        around = []
        if p.transcript:
            around = [w for w in p.transcript.get("words", []) if w["e"] > c.start - 30 and w["s"] < c.end + 30]
        return {"clip": clip_out(c), "project": project_out(p), "edit": edit, "words": words, "words_around": around}


class ClipPatch(BaseModel):
    title: str | None = Field(None, max_length=300)
    hook: str | None = Field(None, max_length=300)
    description: str | None = Field(None, max_length=1000)
    hashtags: list[str] | None = None
    start: float | None = Field(None, ge=0)
    end: float | None = Field(None, ge=0)
    edit: dict[str, Any] | None = None


SNAPSHOT_KEYS = ("title", "hook", "description", "hashtags", "start", "end", "edit")


def _snapshot(c: db.Clip) -> dict[str, Any]:
    return {k: getattr(c, k) for k in SNAPSHOT_KEYS}


def _validate_edit(edit: dict[str, Any], st: settings.Settings) -> dict[str, Any]:
    merged = render.merged_edit(edit, st)
    try:
        CaptionSettings(**merged["captions"])
    except Exception as e:  # noqa: BLE001
        raise UserError("Caption setting not valid", "One caption value is out of range.", "Pick another value.",
                        details=str(e)) from e
    if merged["aspect"] not in render.ASPECTS:
        raise UserError("Aspect ratio not valid", "Choose 9:16, 1:1 or 16:9.", "Pick one of the options.")
    if merged["quality"] not in render.QUALITY:
        raise UserError("Quality not valid", "Choose Standard, High or Maximum.", "Pick one of the options.")
    for k in ("voice_volume",):
        merged[k] = max(0.0, min(2.0, float(merged[k])))
    if merged.get("music"):
        m = merged["music"]
        check_id(str(m.get("file_id", "")))
        m["volume"] = max(0.0, min(2.0, float(m.get("volume", 0.3))))
    merged["crop"]["offset_x"] = max(-0.5, min(0.5, float(merged["crop"].get("offset_x", 0.0))))
    merged["overlays"] = list(merged.get("overlays") or [])[:10]
    if "caption_words" in edit:
        merged["caption_words"] = edit["caption_words"]
    return {**edit, **merged}


@router.patch("/clips/{cid}")
def patch_clip(cid: str, body: ClipPatch) -> dict[str, Any]:
    st = settings.load()
    with db.session() as s:
        c = get_clip(s, cid)
        p = get_project(s, c.project_id)
        before = _snapshot(c)
        data = body.model_dump(exclude_none=True)
        if "start" in data or "end" in data:
            start = data.get("start", c.start)
            end = data.get("end", c.end)
            end = min(end, p.duration)
            if end - start < 1.0:
                raise UserError("Clip too short", "A clip must be at least 1 second long.", "Drag the handles apart.")
            if end - start > 180:
                raise UserError("Clip too long", "A clip can be at most 3 minutes long.", "Trim it shorter.")
            c.start, c.end = round(start, 3), round(end, 3)
            if p.transcript and c.mode != "action":
                sents = build_sentences(p.transcript["words"])
                inside = [x.i for x in sents if x.end > c.start + 0.05 and x.start < c.end - 0.05]
                if inside:
                    c.first_sentence, c.last_sentence = inside[0], inside[-1]
                    c.text = text_between(sents, inside[0], inside[-1])
        for k in ("title", "hook", "description"):
            if k in data:
                setattr(c, k, data[k].strip())
        if "hashtags" in data:
            c.hashtags = [("#" + h.lstrip("#").strip())[:40] for h in data["hashtags"][:8] if h.strip("# ")]
        if "edit" in data:
            c.edit = _validate_edit({**(c.edit or {}), **data["edit"]}, st)
        after = _snapshot(c)
        if after != before:
            c.edit_history = (list(c.edit_history or []) + [before])[-100:]
            c.edit_future = []
            if c.status == "suggested":
                c.status = "edited"
        return {"clip": clip_out(c)}


@router.post("/clips/{cid}/undo")
def undo(cid: str) -> dict[str, Any]:
    with db.session() as s:
        c = get_clip(s, cid)
        hist = list(c.edit_history or [])
        if hist:
            prev = hist.pop()
            c.edit_future = (list(c.edit_future or []) + [_snapshot(c)])[-100:]
            for k, v in prev.items():
                setattr(c, k, v)
            c.edit_history = hist
        return {"clip": clip_out(c)}


@router.post("/clips/{cid}/redo")
def redo(cid: str) -> dict[str, Any]:
    with db.session() as s:
        c = get_clip(s, cid)
        fut = list(c.edit_future or [])
        if fut:
            nxt = fut.pop()
            c.edit_history = (list(c.edit_history or []) + [_snapshot(c)])[-100:]
            for k, v in nxt.items():
                setattr(c, k, v)
            c.edit_future = fut
        return {"clip": clip_out(c)}


@router.delete("/clips/{cid}")
def delete_clip(cid: str) -> dict[str, Any]:
    with db.session() as s:
        c = get_clip(s, cid)
        if c.status != "deleted":
            c.edit = {**(c.edit or {}), "status_before_delete": c.status}
            c.status = "deleted"
            c.deleted_at = db.now()
        return {"clip": clip_out(c)}


@router.post("/clips/{cid}/restore")
def restore_clip(cid: str) -> dict[str, Any]:
    with db.session() as s:
        c = get_clip(s, cid)
        if c.status == "deleted":
            c.status = (c.edit or {}).get("status_before_delete", "suggested")
            c.deleted_at = None
        return {"clip": clip_out(c)}


@router.post("/clips/{cid}/reset-cut")
def reset_cut(cid: str) -> dict[str, Any]:
    with db.session() as s:
        c = get_clip(s, cid)
        start, end = c.orig_start, c.orig_end
    return patch_clip(cid, ClipPatch(start=start, end=end))


@router.post("/clips/{cid}/regenerate")
def regenerate(cid: str) -> dict[str, Any]:
    with db.session() as s:
        c = get_clip(s, cid)
        pid = c.project_id
    return {"job_id": manager.submit("regenerate", project_id=pid, clip_id=cid)}


class ExportIn(BaseModel):
    filename: str = Field("", max_length=120)


@router.post("/clips/{cid}/export")
def export_clip(cid: str, body: ExportIn) -> dict[str, Any]:
    with db.session() as s:
        c = get_clip(s, cid)
        if c.status == "deleted":
            raise UserError("This clip was deleted", "Deleted clips cannot be exported.", "Restore it first.")
        pid = c.project_id
    return {"job_id": manager.submit("render", {"filename": body.filename}, project_id=pid, clip_id=cid)}


@router.get("/clips/{cid}/files/{name}")
def clip_file(cid: str, name: str) -> Response:
    with db.session() as s:
        c = get_clip(s, cid)
        files = (c.export or {}).get("files", [])
        pid = c.project_id
    if name not in files:  # only files this clip exported, so no path tricks
        return Response(status_code=404)
    f = render.export_dir(pid, cid) / name
    if not f.exists():
        return Response(status_code=404)
    media = "video/mp4" if name.endswith(".mp4") else "application/x-subrip"
    return FileResponse(f, media_type=media, filename=name)


class FrameIn(BaseModel):
    t: float = Field(ge=0)
    edit: dict[str, Any] | None = None


@router.post("/clips/{cid}/frame")
async def exact_frame(cid: str, body: FrameIn) -> Response:
    """A real FFmpeg frame with the same reframing and captions as the export."""
    st = settings.load()
    with db.session() as s:
        c = get_clip(s, cid)
        p = get_project(s, c.project_id)
        s.expunge(c)
        s.expunge(p)
    edit = render.merged_edit(_validate_edit({**(c.edit or {}), **(body.edit or {})}, st), st)
    work = config.paths().tmp / f"frame_{db.new_id()}"
    work.mkdir(parents=True, exist_ok=True)
    try:
        out = work / "frame.png"
        await asyncio.to_thread(render.build_and_render, None, p, c, edit, work, out, body.t)
        data = out.read_bytes()
    finally:
        shutil.rmtree(work, ignore_errors=True)
    return Response(content=data, media_type="image/png", headers={"Cache-Control": "no-store"})
