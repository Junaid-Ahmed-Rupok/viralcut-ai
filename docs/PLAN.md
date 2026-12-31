# ViralCut AI: plan and decisions

## Environment check (done before building)

- Python: **3.12**. Every required package has wheels for 3.12 on Windows, macOS
  and Linux (checked with `uv pip compile --python-platform windows|macos|linux`):
  faster-whisper 1.2.1, CTranslate2 4.9.5, MediaPipe 1.5.0, FastAPI 0.170.9,
  SQLAlchemy 2.1.10, Pydantic 2.14.4.
- FFmpeg 6.1 with libass, libx264 and HarfBuzz (needed for Bangla shaping).
- Node.js 22 to build the interface once. The built files are committed, so a
  user does not need Node.js.
- Build machine: Linux cloud container, 4 threads, 16 GB RAM, no graphics card.
  **Not the target Windows laptop.** Hugging Face and the Ollama registry were
  blocked there, so the real speech and language models could not be run.

## Folder structure

```
viralcut/
  backend/
    run.py                      start the server and open the browser
    viralcut/
      main.py                   FastAPI app, security checks, WebSocket, static interface
      config.py                 data folder and paths
      api/routes.py, common.py  HTTP API (IDs only, never file paths)
      core/db.py                SQLite models: projects, clips, jobs, settings, stats
      core/jobs.py              job queue saved in SQLite (heavy lane: one at a time)
      core/bus.py               progress events to WebSocket clients
      core/settings.py          settings with recommended defaults
      core/models.py            model list, sizes, licenses, downloads
      core/system.py            memory, disk, processor checks (standard library)
      core/errors.py            errors that say what, why and what next
      analysis/transcribe.py    faster-whisper in resumable chunks
      analysis/transcript.py    words, sentences, sentence numbers to times
      analysis/llm.py           Ollama client, Pydantic schemas, prompts
      analysis/rules.py         Basic mode scorer
      analysis/scoring.py       weights and score maths
      analysis/cuts.py          cut rules and duplicate removal
      analysis/titles.py        titles, checked against the transcript
      analysis/action.py        no-speech path (loudness, scenes, motion)
      analysis/pipeline.py      job handlers: prepare, analyze, more_clips, regenerate
      video/ffmpeg.py           FFmpeg and FFprobe helpers, streaming frames
      video/reframe.py          faces, scene cuts, camera path, layouts
      video/render.py           export, verification, ZIP
      captions/ass.py           ASS captions, five styles, SRT
      importers/youtube.py      link validation and oEmbed details (no download)
      assets/fonts/             Inter and Noto Sans Bengali (OFL)
    tests/                      pytest suite and test tools
  frontend/                     Next.js static export (app/, components/, lib/)
  docs/                         this plan, design research, user test
```

## Decisions made without asking (sensible defaults)

1. **Uploads are streamed as a raw request body** (`POST /api/uploads` with the
   file name in a header), not multipart. This writes straight to disk, so a
   4 GB file never sits in memory, and it removes the python-multipart dependency.
2. **Two job lanes.** Heavy jobs (analysis, export, model downloads) run one at
   a time. A light lane imports new videos (probe, thumbnail, waveform, preview
   copy) so the waveform can draw itself while another job runs. Both are saved
   in SQLite; running jobs are queued again on restart and resume from
   checkpoints (transcript chunks, scored candidates, title answers).
3. **Transcription chunks** are about 5 minutes, cut at the quietest 50 ms near
   each mark, saved as soon as each one finishes. Greedy decoding (`beam_size=1`)
   keeps the laptop fast; this costs a little accuracy.
4. **The language model gives sentence numbers only.** Numbers outside the
   window it was shown are thrown away.
5. **Score bars:** a clip is kept if its clip score is at least 50 (AI), 42
   (Basic mode) or 30 (Action moments). Fewer good moments means fewer clips.
6. **Reframing render:** if every scene uses a crop (follow or centre), one
   FFmpeg pass moves the crop with `sendcmd`. If scenes mix layouts (split screen,
   blurred full frame), each scene is rendered at high quality (CRF 14) and then
   joined and finished in one pass. This keeps memory low on 8 GB.
7. **Camera path:** dead zone 5 percent of the source width, hysteresis so a
   walking subject gets one smooth move, maximum speed 30 percent of the width
   per second, jumps only at scene cuts.
8. **Speaker detection:** with two faces, the face whose mouth moves at least
   twice as much (MediaPipe Face Landmarker) is followed; otherwise split screen.
9. **Captions** are burned with FFmpeg's `ass` filter, run in a work folder with
   relative paths so Windows drive letters never need escaping in filter strings.
   Fonts are copied into that folder.
10. **Regenerate** re-cuts, re-scores and re-titles a clip from the same part of
    the video. It never transcribes or analyses the whole video again.
11. **Quality settings** (libx264): Standard = veryfast CRF 23, AAC 128 kbps;
    High = medium CRF 20, 160 kbps (Recommended); Maximum = slow CRF 17, 192 kbps.
12. **Speaker labels (pyannote.audio) are not built.** It needs a Hugging Face
    account and token and a large PyTorch download, and could not be tested here.
    Settings explains this instead of showing a switch that does nothing.
13. **Interface language:** English only, with all text in `frontend/lib/strings.ts`.
14. **Light and dark themes:** dark by default (owner's preference and video
    work), full light theme because research favours dark text on light for
    reading. Purple is used as a button fill; purple text uses a lighter shade
    on dark so it meets 4.5 to 1 contrast.
