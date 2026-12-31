# Progress

Last updated: 2027-01-01. Version 0.1.0.

## Where things stand

All eight phases are built. 57 automated tests pass (1 is skipped because it
needs the real AI models). A browser test drove the real interface from upload
to a downloaded MP4 with no page errors.

**Not done on the target computer.** Everything was built and tested on a Linux
cloud machine (4 threads, 16 GB, no graphics card). It has **not** been run on
Windows 11 or on the 8 GB Ryzen 3 laptop yet. The Windows scripts (`setup.bat`,
`start.bat`) are written but not run.

**Real AI models were not run.** Hugging Face (speech models) and the Ollama
model registry were blocked in the build environment, so the speech model and
the language model could not be downloaded. Tests used a stand-in speech model
(a fixed English script laid out on the real audio's timeline) and a stand-in
language model. `backend/tests/test_real_models.py` runs the real models
end to end once they are installed.

## Feature status

Legend: **tested** = ran and checked; **built, not tested** = written but not run; **not built**.

| Area | Feature | Status |
|---|---|---|
| Import | Local file upload, streamed to disk, size and disk checks | tested |
| Import | Real content check with FFprobe (not the extension), bad and corrupt files | tested |
| Import | Title, thumbnail, duration, resolution, frame rate, waveform | tested |
| Import | Playable preview copy for formats the browser cannot play (MKV with MPEG-4) | tested |
| Import | "I own this video" box, unticked, stored with time | tested |
| Import | YouTube link validation (standard, youtu.be, Shorts, live) | tested |
| Import | YouTube oEmbed details | tested with a mocked YouTube response; a live call to YouTube was not made |
| Import | YouTube Studio and Takeout instructions, linking the file to the details | tested (interface and API) |
| Analysis | 16 kHz mono audio, no-audio path | tested |
| Analysis | Chunked transcription with saved chunks and resume | tested with the stand-in model; **real faster-whisper not tested** |
| Analysis | English and Bangla transcription accuracy | **not tested** (needs the real model) |
| Analysis | Transcript correction (keeps word timing when the word count matches) | tested |
| Analysis | Language model candidates by sentence number, JSON schema, one retry, fallback | tested with a stand-in model; **real Ollama not tested** |
| Analysis | Clip score maths (app computes it from 0 to 5 ratings) | tested |
| Analysis | Cut rules: whole sentences, 0.2 s padding, silence snapping, length targets within 20 percent, question gets its answer | tested |
| Analysis | Duplicate removal (20 percent overlap, near-same text), More clips never repeats | tested |
| Analysis | Titles, description, hashtags, hooks, with invented names, numbers and quotes removed | tested |
| Analysis | Basic mode (rules) when no language model | tested |
| Analysis | Action moments (loudness, scene changes, motion) | tested |
| Reframing | Face Detector and Face Landmarker (MediaPipe Tasks API) | tested on a public domain portrait clip |
| Reframing | Camera path: dead zone, speed limit, jumps only at scene cuts | tested |
| Reframing | Layouts: follow, split screen, full frame with blur, centre; user override | tested (follow and split rendered; blur and centre in unit tests and renders) |
| Reframing | Follow the speaker from mouth movement | built, not tested on a real two-person conversation |
| Captions | Five styles, adjustable settings, ASS file burned with libass | tested |
| Captions | Safe area and moving captions off faces | tested |
| Captions | Bangla shaping in the exported video | tested (rendered and checked by eye) |
| Captions | Phrase highlight when word timing is missing | tested |
| Editor | Preview, play inside the clip, trim with handles and nudge buttons, reset cut | tested in the browser |
| Editor | Caption style and text, crop layout and nudge, text overlays, title and hook | tested in the browser and API |
| Editor | Music import, separate voice and music volume | tested (render) |
| Editor | Aspect ratio 9:16, 1:1, 16:9; quality; frame rate; SRT | tested |
| Editor | Undo and redo, autosave | tested (API); keyboard shortcuts built, not tested |
| Editor | Check exact frame (real FFmpeg frame) | tested in the browser |
| Export | MP4 H.264 and AAC, no watermark, FFprobe check before "ready" | tested |
| Export | ZIP of all clips, safe file names | tested |
| Export | Warning for clips over 60 s with music (YouTube Content ID) | tested |
| Jobs | Live progress over WebSocket, real percentages, time left from measured speed | tested |
| Jobs | Cancel stops FFmpeg within 5 s and removes temporary files | tested |
| Jobs | Restart resumes a job that was running | tested |
| Settings | Theme, export folder, models, device, defaults, limits, storage, clear temporary files | tested |
| Settings | Speaker labels with pyannote.audio | **not built** (explained in Settings) |
| Settings | Bangla interface language | **not built** (text is in one file, ready for it) |
| Setup | Checks for FFmpeg, libass, Ollama, memory, disk; model sizes, memory and licenses | tested |
| Setup | Downloads: face models | tested (real download) |
| Setup | Downloads: speech model and language model | built, not tested (hosts blocked here) |
| Security | 127.0.0.1 only, origin and host checks, IDs instead of paths, no shell | tested |
| Design | Dark and light themes, 360/768/1440 screenshots, contrast | tested (screenshots reviewed; contrast at least 5:1 for all text pairs) |
| Design | Five-person user test | **not done** (script in docs/USER_TEST.md) |
| Delivery | setup.bat, start.bat | built, not tested (no Windows machine) |
| Delivery | setup.sh, start.sh | start tested on Linux; setup.sh not run end to end |

## Timed run on a 10.5-minute video

Run with `backend/tests/tools/bench_server.sh` against the real server process
(streamed upload, memory of the server plus its FFmpeg processes sampled every
0.5 s). Video: 1920×1080, 30 fps, H.264, 1.2 GB. Machine: Linux cloud machine,
4 threads, 16 GB, no graphics card. **Speech used the stand-in model**, so the
transcript time is not real.

| Step | Time |
|---|---|
| Upload (copy into ViralCut) | 4.3 s |
| Import (probe, thumbnail, waveform) | 2.8 s |
| Sound track extraction | 2.2 s |
| Transcript, find moments, score (stand-in speech, Basic mode) | under 1 s |
| Export one 37.6 s clip (face tracking, captions, High quality) | 21.2 s |
| **Peak memory** (server and FFmpeg together) | **823 MB** |

Not measured: faster-whisper speed and memory, and language model time, on
the Ryzen 3 laptop. From the model sizes, expect the small speech model to
need about 1.5 GB and Qwen3 1.7B about 2.5 GB while loaded (one at a time).

## Known problems and limits

- The browser preview of captions and crop is approximate; the export and
  "Check exact frame" are exact.
- Deleting a project while its video is playing in the browser may leave a
  file behind on Windows (Windows does not delete open files).
- The professional caption style's background box can show a small notch
  under some Bangla letters (libass draws one box per line part).
- Basic mode cannot judge humour or stories well; the AI mode is meant for that.
- Bangla accuracy is unknown until the real model is run.

## Next steps

1. Run `setup.bat` and `start.bat` on the Windows laptop, then run the setup page downloads.
2. Run `backend/tests/test_real_models.py` with a real video, and time a 10-minute video on the laptop.
3. Run the five-person test in `docs/USER_TEST.md` and record the results here.
4. Add speaker labels (optional) and a Bangla interface translation.
