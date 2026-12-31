"""The analysis engine as job handlers: prepare (import), analyse, more clips, regenerate."""

from __future__ import annotations

import json
import shutil
from pathlib import Path
from typing import Any, Callable

import numpy as np

from .. import config
from ..core import db, settings
from ..core.errors import UserError
from ..core.jobs import JobContext, register
from ..video import ffmpeg
from . import action, audio_features, cuts, llm, rules, titles
from .scoring import compute_score, score_items
from .transcribe import Transcriber, WhisperTranscriber, model_installed, transcribe_file
from .transcript import Sentence, build_sentences, text_between

ANALYZE_STAGES = ["import", "audio", "transcript", "find_moments", "score"]
MIN_SCORE = {"ai": 50.0, "basic": 42.0, "action": 30.0}
DEFAULT_MAX_CLIPS = 10

# Factories can be replaced by tests (a fake model) without touching the pipeline.
TranscriberFactory = Callable[[str, str], Transcriber]
LLMFactory = Callable[[str, str], llm.LLMClient | None]


def _default_transcriber(model: str, device: str) -> Transcriber:
    return WhisperTranscriber(model, device)


def _default_llm(model: str, url: str) -> llm.LLMClient | None:
    st = llm.ollama_status(url)
    if not st["running"] or not llm.model_present(st, model):
        return None
    return llm.OllamaClient(model, url)


make_transcriber: TranscriberFactory = _default_transcriber
make_llm: LLMFactory = _default_llm


def project_dir(pid: str) -> Path:
    d = config.paths().project_dir(pid)
    d.mkdir(parents=True, exist_ok=True)
    return d


def source_path(p: db.Project) -> Path:
    return project_dir(p.id) / f"source.{p.source_ext}"


def _load_project(pid: str) -> db.Project:
    with db.session() as s:
        p = s.get(db.Project, pid)
        if p is None:
            raise UserError("Project not found", "It may have been deleted.", "Open My Projects.", code="not_found")
        s.expunge(p)
        return p


def _update_project(pid: str, **fields: Any) -> None:
    with db.session() as s:
        p = s.get(db.Project, pid)
        if p is not None:
            for k, v in fields.items():
                setattr(p, k, v)


# --- prepare: probe, thumbnail, waveform, preview copy ------------------------

@register("prepare", ["import"], lane="light")
def prepare(ctx: JobContext) -> dict[str, Any]:
    p = _load_project(ctx.project_id or "")
    src = source_path(p)
    d = project_dir(p.id)
    ctx.stage("import", "Reading the video")
    info = ffmpeg.probe(src)
    try:
        ffmpeg.validate_video(info, settings.load().max_duration_hours)
    except UserError as e:
        _update_project(p.id, status="error", error=e.title)
        raise
    _update_project(p.id, duration=info.duration, width=info.width, height=info.height, fps=info.fps, vfr=info.vfr,
                    has_audio=info.has_audio, video_codec=info.video_codec, audio_codec=info.audio_codec,
                    needs_preview=not info.browser_playable())
    ctx.progress(10, f"Read the video: {ffmpeg.mmss(info.duration)}, {info.width}×{info.height}, {info.fps:g} fps")
    ffmpeg.thumbnail(src, d / "thumb.jpg", at=min(info.duration * 0.1, 30))
    ctx.progress(15, "Made a thumbnail")
    peaks: list[float] = []
    if info.has_audio:
        wctx = _SubProgress(ctx, 15, 60 if not info.browser_playable() else 99)
        peaks = ffmpeg.audio_peaks(src, info.duration, ctx=wctx)  # type: ignore[arg-type]
    (d / "waveform.json").write_text(json.dumps({"peaks": peaks, "duration": info.duration}), "utf-8")
    ctx.emit({"event": "waveform"})
    if not info.browser_playable():
        sub = _SubProgress(ctx, 60, 99)
        ffmpeg.make_preview(src, d / "preview.mp4", info.duration, ctx=sub)  # type: ignore[arg-type]
    _update_project(p.id, status="imported", preview_ready=True)
    ctx.stage_done("import", "Imported the video")
    return {"message": "Imported"}


class _SubProgress:
    """Maps a sub-step's 0-100 onto part of the parent stage's bar."""

    def __init__(self, ctx: JobContext, lo: float, hi: float) -> None:
        self.ctx, self.lo, self.hi = ctx, lo, hi

    def __getattr__(self, name: str) -> Any:
        return getattr(self.ctx, name)

    def progress(self, percent: float, message: str | None = None, eta: float | None = None) -> None:
        self.ctx.progress(self.lo + (self.hi - self.lo) * percent / 100, message, eta)


# --- analyse ------------------------------------------------------------------

def _cache_path(pid: str) -> Path:
    return project_dir(pid) / "analysis_cache.json"


def _load_cache(pid: str) -> dict[str, Any]:
    p = _cache_path(pid)
    if p.exists():
        return json.loads(p.read_text("utf-8"))
    return {}


def _save_cache(pid: str, data: dict[str, Any]) -> None:
    p = _cache_path(pid)
    tmp = p.with_suffix(".part")
    tmp.write_text(json.dumps(data), "utf-8")
    tmp.replace(p)


def _speechy(transcript: dict[str, Any], duration: float) -> bool:
    words = transcript.get("words", [])
    if len(words) < 25:
        return False
    covered = sum(w["e"] - w["s"] for w in words)
    return covered / max(1.0, duration) > 0.08


@register("analyze", ANALYZE_STAGES)
def analyze(ctx: JobContext) -> dict[str, Any]:
    p = _load_project(ctx.project_id or "")
    d = project_dir(p.id)
    opts = dict(p.options or {})
    st = settings.load()
    notes: list[str] = []
    _update_project(p.id, status="analyzing", error=None)
    if "import" not in ctx._state.get("stages_done", []):
        ctx.stage_done("import", "Video imported")

    # 1. Audio
    wav = d / "audio.wav"
    ctx.stage("audio", "Extracting the sound track")
    if not p.has_audio:
        ctx.stage_done("audio", "This video has no sound track, so ViralCut will look for action moments")
    elif wav.exists():
        ctx.stage_done("audio", "Sound track already extracted")
    else:
        ffmpeg.extract_audio(source_path(p), wav, p.duration, ctx=ctx)
        ctx.stage_done("audio", "Extracted the sound track")
    ctx.check_cancel()

    # 2. Transcript
    ctx.stage("transcript", "Turning speech into text")
    use_speech = p.has_audio and opts.get("mode", "auto") != "action"
    transcript = p.transcript
    if use_speech and not transcript:
        lang = opts.get("language") or None
        if lang == "auto":
            lang = None
        model_name = st.speech_model
        transcript = transcribe_file(wav, d, lambda: make_transcriber(model_name, st.device), lang, ctx=ctx)
        transcript["model"] = model_name
        _update_project(p.id, transcript=transcript, language=transcript.get("language", ""))
        shutil.rmtree(d / "transcript_chunks", ignore_errors=True)
    if use_speech and transcript:
        msg = f"Transcribed {ffmpeg.mmss(p.duration)}: {len(transcript.get('words', []))} words"
    else:
        msg = "Skipped speech to text"
    ctx.stage_done("transcript", msg)
    ctx.check_cancel()

    speech = bool(transcript) and _speechy(transcript or {}, p.duration)
    if use_speech and transcript and not speech:
        notes.append("Very little speech was found, so clips were picked from loudness, scene changes and motion.")

    lo, hi, target = cuts.length_bounds(opts.get("length", st.default_length))
    max_clips = int(opts.get("max_clips", DEFAULT_MAX_CLIPS))
    audience = str(opts.get("audience", ""))

    if not speech:
        clips = _action_path(ctx, p, wav, lo, hi, target, max_clips)
        mode = "action"
    else:
        clips, mode, more_notes = _speech_path(ctx, p, transcript or {}, wav, lo, hi, target, max_clips, audience,
                                               existing=[], st=st)
        notes.extend(more_notes)
    ctx.check_cancel()
    saved = _save_clips(p.id, clips, mode)
    _update_project(p.id, status="ready", analysis_mode=mode, notes=notes)
    db.bump_stat("videos_processed")
    return {"message": f"Found {len(saved)} clips", "clips": len(saved), "mode": mode}


def _action_path(ctx: JobContext, p: db.Project, wav: Path, lo: float, hi: float, target: float | None,
                 max_clips: int) -> list[dict[str, Any]]:
    ctx.stage("find_moments", "Looking for action moments")
    motion, scenes = action.visual_signals(source_path(p), p.duration, ctx=ctx)
    loud_sec = None
    if wav.exists():
        loud_sec = action.loudness_per_second(audio_features.loudness_curve(wav), p.duration)
    ctx.stage_done("find_moments", "Measured loudness, motion and scene changes")
    ctx.stage("score", "Scoring action moments")
    found = action.find_action_moments(p.duration, loud_sec, motion, scenes, lo, hi, target, max_clips)
    found = [c for c in found if c["score"] >= MIN_SCORE["action"]] or found[:1]
    for c in found:
        c["title_options"] = []
        c["title"] = f"Action moment at {ffmpeg.mmss(c['start'])}"
        c["reason"] = "Chosen from loudness peaks, scene changes and motion"
        ctx.emit({"event": "highlight", "start": c["start"], "end": c["end"], "score": c["score"]})
    ctx.stage_done("score", f"Found {len(found)} action moments")
    return found


def _speech_path(
    ctx: JobContext,
    p: db.Project,
    transcript: dict[str, Any],
    wav: Path,
    lo: float,
    hi: float,
    target: float | None,
    max_clips: int,
    audience: str,
    existing: list[dict[str, Any]],
    st: settings.Settings,
) -> tuple[list[dict[str, Any]], str, list[str]]:
    notes: list[str] = []
    words = transcript["words"]
    sents = build_sentences(words)
    curve = audio_features.loudness_curve(wav) if wav.exists() else np.zeros(0)
    sil = audio_features.silences(curve)
    loud_median = float(np.median(curve)) if len(curve) else -30.0
    cache = _load_cache(p.id)
    sig = f"{len(words)}:{words[0]['s'] if words else 0}:{words[-1]['e'] if words else 0}"
    if cache.get("sig") != sig:
        cache = {"sig": sig, "candidates": None, "scored": {}, "titles": {}}

    client: llm.LLMClient | None = None
    mode = "basic"
    if p.options.get("mode", "auto") != "basic":
        client = make_llm(st.llm_model, st.ollama_url)
        if client is not None:
            mode = "ai"
        else:
            notes.append("Basic mode: Ollama or the language model was not available, so clips were scored by "
                         "simple rules (questions, numbers, emphasis, pace, pauses, loudness).")
    try:
        # 3. Find candidates
        ctx.stage("find_moments", "Looking for moments worth clipping")
        if cache.get("candidates") is None or cache.get("mode") != mode:
            cands = _find_candidates(ctx, sents, words, client, lo, hi, target, curve, loud_median, audience,
                                     transcript.get("language", ""))
            if client is not None and not cands:
                notes.append("The language model returned no usable moments, so Basic mode rules were used.")
                cands = _rule_candidates(sents, words, lo, hi, target, curve, loud_median, audience)
            cache["candidates"], cache["mode"] = cands, mode
            _save_cache(p.id, cache)
        cands = cache["candidates"]
        ctx.stage_done("find_moments", f"Found {len(cands)} possible moments")
        ctx.check_cancel()

        # 4. Score, cut, dedupe, titles
        ctx.stage("score", "Scoring each moment")
        scored: list[dict[str, Any]] = []
        for k, c in enumerate(cands):
            ctx.check_cancel()
            cut = cuts.make_cut(sents, words, c["first"], c["last"], p.options.get("length", st.default_length),
                                sil, p.duration)
            key = f"{cut.first}-{cut.last}"
            if key in cache["scored"]:
                res = cache["scored"][key]
            else:
                text = text_between(sents, cut.first, cut.last)
                res = _score(client, sents, words, cut.first, cut.last, text, curve, loud_median, audience)
                cache["scored"][key] = res
                _save_cache(p.id, cache)
            item = {
                "start": cut.start, "end": cut.end, "first": cut.first, "last": cut.last,
                "text": text_between(sents, cut.first, cut.last), "score": res["score"], "items": res["items"],
                "category": c.get("category", ""), "reason": c.get("reason", ""), "notes": cut.notes,
            }
            scored.append(item)
            ctx.progress(100 * (k + 1) / max(1, len(cands)), f"Scored {k + 1} of {len(cands)} moments")
            if item["score"] >= MIN_SCORE[mode]:
                ctx.emit({"event": "highlight", "start": item["start"], "end": item["end"], "score": item["score"]})
        kept = cuts.dedupe(scored, existing)
        good = [c for c in kept if c["score"] >= MIN_SCORE[mode]]
        if not good and kept and not existing:
            good = kept[:1]
            notes.append("No moment scored highly, so only the best one is shown.")
        good = good[:max_clips]
        for c in good:
            ctx.check_cancel()
            key = f"{c['first']}-{c['last']}"
            if key in cache["titles"]:
                t = cache["titles"][key]
            else:
                t = _titles(client, c["text"], transcript.get("language", ""))
                cache["titles"][key] = t
                _save_cache(p.id, cache)
            c["title_options"] = t["titles"]
            c["title"] = t["titles"][0] if t["titles"] else ""
            c["hooks"], c["description"], c["hashtags"] = t["hooks"], t["description"], t["hashtags"]
        ctx.stage_done("score", f"Kept {len(good)} clips with a clip score of {MIN_SCORE[mode]:.0f} or more")
        return good, mode, notes
    finally:
        if client is not None:
            client.unload()


def _rule_candidates(sents: list[Sentence], words: list[dict[str, Any]], lo: float, hi: float,
                     target: float | None, curve: np.ndarray, loud_median: float, audience: str) -> list[dict[str, Any]]:
    wins = rules.candidate_windows(sents, lo, hi, target)
    scored = [rules.score_window(sents, words, a, b, curve, loud_median, audience) for a, b in wins]
    scored.sort(key=lambda x: -x["score"])
    out = []
    used: list[tuple[int, int]] = []
    for sc in scored:
        a, b = sc["first"], sc["last"]
        if any(not (b < u0 or a > u1) and (min(b, u1) - max(a, u0) + 1) > 0.3 * (b - a + 1) for u0, u1 in used):
            continue
        used.append((a, b))
        out.append({"first": a, "last": b, "category": "", "reason": "Picked by Basic mode rules"})
        if len(out) >= 30:
            break
    return out


def _find_candidates(ctx: JobContext, sents: list[Sentence], words: list[dict[str, Any]],
                     client: llm.LLMClient | None, lo: float, hi: float, target: float | None, curve: np.ndarray,
                     loud_median: float, audience: str, language: str) -> list[dict[str, Any]]:
    if client is None:
        return _rule_candidates(sents, words, lo, hi, target, curve, loud_median, audience)
    # Overlapping windows sized to fit the model's context (about 3.5 characters per token).
    budget_chars = 6500
    windows: list[tuple[int, int]] = []
    i = 0
    n = len(sents)
    while i < n:
        j, chars = i, 0
        while j < n and chars + len(sents[j].text) + 8 < budget_chars:
            chars += len(sents[j].text) + 8
            j += 1
        j = max(j, i + 1)
        windows.append((i, j - 1))
        if j >= n:
            break
        i = max(i + 1, j - max(3, (j - i) // 5))  # about 20 percent overlap
    out: list[dict[str, Any]] = []
    for wi, (a, b) in enumerate(windows):
        ctx.check_cancel()
        block = llm.numbered(sents, a, b)
        try:
            ans = client.chat_json(llm.MomentList, llm.SYSTEM_BASE, llm.find_prompt(block, audience, language))
            for m in ans.moments:
                f, l = sorted((m.start_sentence, m.end_sentence))
                if f < a or l > b:  # outside the window: the model made the number up
                    continue
                out.append({"first": f, "last": l, "category": m.category, "reason": m.reason})
        except llm.LLMError as e:
            ctx.log(f"Language model answer for part {wi + 1} was unusable ({e}); used Basic mode rules there.")
            sub = [s for s in sents[a: b + 1]]
            for c in _rule_candidates(sents, words, lo, hi, target, curve, loud_median, audience):
                if a <= c["first"] and c["last"] <= b:
                    out.append(c)
            del sub
        ctx.progress(100 * (wi + 1) / len(windows), f"Read part {wi + 1} of {len(windows)} of the transcript")
    return out


def _score(client: llm.LLMClient | None, sents: list[Sentence], words: list[dict[str, Any]], first: int, last: int,
           text: str, curve: np.ndarray, loud_median: float, audience: str) -> dict[str, Any]:
    if client is not None:
        try:
            ans = client.chat_json(llm.ScoreAnswer, llm.SYSTEM_BASE, llm.score_prompt(text, audience))
            ratings = ans.ratings.model_dump()
            if not audience.strip():
                ratings["audience"] = 2.5  # neutral when no audience was given
            reasons = ans.reasons.model_dump()
            if not audience.strip():
                reasons["audience"] = "No target audience given, so this is neutral"
            return {"score": compute_score(ratings), "items": score_items(ratings, reasons), "by": "ai"}
        except llm.LLMError:
            pass
    res = rules.score_window(sents, words, first, last, curve, loud_median, audience)
    return {"score": res["score"], "items": res["items"], "by": "basic"}


def _titles(client: llm.LLMClient | None, text: str, language: str) -> dict[str, Any]:
    if client is not None:
        try:
            ans = client.chat_json(llm.TitleAnswer, llm.SYSTEM_BASE, llm.titles_prompt(text, language))
            cleaned = titles.clean_answer(ans.model_dump(), text)
            if cleaned["titles"]:
                fb = titles.rule_titles(text)
                cleaned["hooks"] = cleaned["hooks"] or fb["hooks"]
                cleaned["description"] = cleaned["description"] or fb["description"]
                return cleaned
        except llm.LLMError:
            pass
    return titles.rule_titles(text)


def _save_clips(pid: str, clips: list[dict[str, Any]], mode: str, start_rank: int | None = None) -> list[str]:
    ids = []
    with db.session() as s:
        if start_rank is None:
            start_rank = s.query(db.Clip).filter(db.Clip.project_id == pid).count()
        for k, c in enumerate(clips):
            row = db.Clip(
                project_id=pid, start=c["start"], end=c["end"], orig_start=c["start"], orig_end=c["end"],
                first_sentence=c.get("first", -1), last_sentence=c.get("last", -1), text=c.get("text", ""),
                title=c.get("title", ""), title_options=c.get("title_options", []),
                description=c.get("description", ""), hashtags=c.get("hashtags", []), hooks=c.get("hooks", []),
                hook=(c.get("hooks") or [""])[0], score=c["score"], score_items=c["items"],
                reason=c.get("reason", ""), category=c.get("category", ""), mode=mode, rank=start_rank + k,
                edit={"notes": c.get("notes", [])},
            )
            s.add(row)
            s.flush()
            ids.append(row.id)
    return ids


# --- more clips and regenerate --------------------------------------------------

def _existing(pid: str) -> list[dict[str, Any]]:
    with db.session() as s:
        rows = s.query(db.Clip).filter(db.Clip.project_id == pid).all()
        return [{"start": r.start, "end": r.end, "text": r.text, "score": r.score} for r in rows]


@register("more_clips", ["find_moments", "score"])
def more_clips(ctx: JobContext) -> dict[str, Any]:
    p = _load_project(ctx.project_id or "")
    st = settings.load()
    if not p.transcript or p.analysis_mode == "action":
        wav = project_dir(p.id) / "audio.wav"
        lo, hi, target = cuts.length_bounds(p.options.get("length", st.default_length))
        found = _action_path(ctx, p, wav, lo, hi, target, 30)
        new = cuts.dedupe(found, _existing(p.id))[: int(ctx.payload.get("count", 5))]
        ids = _save_clips(p.id, new, "action")
        return {"message": f"Added {len(ids)} clips", "clips": len(ids)}
    lo, hi, target = cuts.length_bounds(p.options.get("length", st.default_length))
    # Ask for a larger pool, then drop everything already shown or deleted.
    good, mode, _ = _speech_path(ctx, p, p.transcript, project_dir(p.id) / "audio.wav", lo, hi, target, 30,
                                 str(p.options.get("audience", "")), existing=_existing(p.id), st=st)
    new = good[: int(ctx.payload.get("count", 5))]
    ids = _save_clips(p.id, new, mode)
    msg = f"Added {len(ids)} new clips" if ids else "No more clips met the score bar without repeating earlier ones"
    return {"message": msg, "clips": len(ids)}


@register("regenerate", ["score"])
def regenerate(ctx: JobContext) -> dict[str, Any]:
    """Re-cut, re-score and re-title one clip from the same part of the video.
    Never re-runs transcription or analysis of the whole video."""
    p = _load_project(ctx.project_id or "")
    st = settings.load()
    with db.session() as s:
        c = s.get(db.Clip, ctx.clip_id)
        if c is None:
            raise UserError("Clip not found", "It may have been deleted.", "Go back to the project.", code="not_found")
        first, last = c.first_sentence, c.last_sentence
        s.expunge(c)
    ctx.stage("score", "Regenerating this clip")
    if not p.transcript or first < 0:
        ctx.stage_done("score", "Action clips have nothing to regenerate from speech")
        return {"message": "Nothing to regenerate"}
    words = p.transcript["words"]
    sents = build_sentences(words)
    wav = project_dir(p.id) / "audio.wav"
    curve = audio_features.loudness_curve(wav) if wav.exists() else np.zeros(0)
    sil = audio_features.silences(curve)
    med = float(np.median(curve)) if len(curve) else -30.0
    client = make_llm(st.llm_model, st.ollama_url) if p.options.get("mode", "auto") != "basic" else None
    try:
        cut = cuts.make_cut(sents, words, first, last, p.options.get("length", st.default_length), sil, p.duration)
        text = text_between(sents, cut.first, cut.last)
        aud = str(p.options.get("audience", ""))
        res = _score(client, sents, words, cut.first, cut.last, text, curve, med, aud)
        t = _titles(client, text, p.transcript.get("language", ""))
    finally:
        if client is not None:
            client.unload()
    with db.session() as s:
        c = s.get(db.Clip, ctx.clip_id)
        assert c is not None
        c.start, c.end, c.orig_start, c.orig_end = cut.start, cut.end, cut.start, cut.end
        c.first_sentence, c.last_sentence, c.text = cut.first, cut.last, text
        c.score, c.score_items = res["score"], res["items"]
        c.title_options, c.title = t["titles"], (t["titles"][0] if t["titles"] else c.title)
        c.hooks, c.hook, c.description, c.hashtags = t["hooks"], (t["hooks"] or [""])[0], t["description"], t["hashtags"]
        c.mode = "ai" if client is not None else "basic"
    ctx.stage_done("score", "Regenerated the clip")
    return {"message": "Regenerated"}


def speech_model_ready(name: str) -> bool:
    return model_installed(name)
