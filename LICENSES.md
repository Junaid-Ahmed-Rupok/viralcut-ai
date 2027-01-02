# Licenses

Every library, model and font ViralCut AI uses, and whether its license allows
commercial use. Versions are pinned in `backend/requirements.txt` and
`frontend/package.json`.

## Python backend

| Part | Version | License | Commercial use |
|---|---|---|---|
| FastAPI | 0.170.9 | MIT | Yes |
| Starlette | 1.11.2 | BSD 3-Clause | Yes |
| Pydantic | 2.14.4 | MIT | Yes |
| Uvicorn | 0.58.0 | BSD 3-Clause | Yes |
| websockets | 17.4 | BSD 3-Clause | Yes |
| SQLAlchemy | 2.1.10 | MIT | Yes |
| faster-whisper | 1.2.1 | MIT | Yes |
| CTranslate2 | 4.9.5 | MIT | Yes |
| huggingface-hub (model downloads) | 2.9.0 | Apache 2.0 | Yes |
| tokenizers | 0.23.3 | Apache 2.0 | Yes |
| PyAV (used by faster-whisper) | 19.1.0 | BSD 3-Clause (bundles FFmpeg libraries under LGPL) | Yes, keep the LGPL notices |
| onnxruntime (voice activity detection) | 1.32.0 | MIT | Yes |
| MediaPipe | 1.5.0 | Apache 2.0 | Yes |
| OpenCV (opencv-contrib-python, pulled in by MediaPipe) | 5.1.0.95 | Apache 2.0 | Yes |
| NumPy | 2.6.0 | BSD 3-Clause | Yes |
| Matplotlib (pulled in by MediaPipe) | 3.11.2 | PSF-based Matplotlib license | Yes |
| Pillow (pulled in by MediaPipe) | 13.0.0 | MIT-CMU (HPND) | Yes |
| protobuf, absl-py, flatbuffers | see lock file | BSD 3-Clause, Apache 2.0, Apache 2.0 | Yes |
| sounddevice (pulled in by MediaPipe, unused) | 0.5.6 | MIT | Yes |
| pytest (tests only) | see dev requirements | MIT | Yes |

The full resolved list with every sub-dependency is `backend/requirements.lock.txt`.

## AI models (downloaded only after you agree)

| Model | License | Commercial use |
|---|---|---|
| Whisper base, small and medium (CTranslate2 conversions by Systran) | MIT | Yes |
| Silero VAD (inside faster-whisper) | MIT | Yes |
| Qwen3 1.7B and Qwen3 4B (through Ollama) | Apache 2.0 | Yes |
| MediaPipe BlazeFace short range (Face Detector) | Apache 2.0 | Yes |
| MediaPipe Face Landmarker | Apache 2.0 | Yes |

## Separately installed programs

| Program | License | Commercial use |
|---|---|---|
| Ollama | MIT | Yes |
| FFmpeg | LGPL 2.1 or later; GPL 2 or later for builds with GPL parts | See below |

**FFmpeg and the GPL.** Builds that include the x264 H.264 encoder (which
ViralCut uses for MP4 export) are licensed under the GPL (GNU General Public
License). ViralCut does **not** bundle FFmpeg: you install it yourself, and
ViralCut calls it as a separate program. The ready-to-use Windows zip doesn't
contain FFmpeg either: on first start, and only after you answer Y, it downloads
the "release essentials" build from gyan.dev (the Windows build linked from
ffmpeg.org) into its own `ffmpeg` folder. If you ever ship FFmpeg with ViralCut,
the GPL's terms apply to that distribution.

**Ready-to-use Windows zip.** It contains the embeddable Python from python.org
(PSF License, commercial use allowed), the Python packages listed above, the
faster-whisper Small speech model (MIT) and the MediaPipe face models
(Apache 2.0). Ollama is not inside: the start file offers to download Ollama's own
installer from ollama.com (MIT), and you install it yourself.

**H.264 and AAC patents.** H.264 video and AAC (Advanced Audio Coding) audio
may involve patent licensing if you sell the app or sell video made with it.
Get legal advice before selling.

## Interface (Node.js, built into static files)

| Part | Version | License | Commercial use |
|---|---|---|---|
| Next.js | 16.5.3 | MIT | Yes |
| React, React DOM | 19.3.1 | MIT | Yes |
| Motion | 15.1.0 | MIT | Yes |
| Lucide icons (lucide-react) | 1.98.0 | ISC | Yes |
| Tailwind CSS | 4.3.5 | MIT | Yes |
| TypeScript (build only) | 5.9.3 | Apache 2.0 | Yes |

## Fonts (bundled)

| Font | License | Commercial use |
|---|---|---|
| Inter (Regular, Medium, SemiBold, Bold, ExtraBold, Black) | SIL Open Font License 1.1 (`backend/viralcut/assets/fonts/OFL-Inter.txt`) | Yes, may be bundled |
| Noto Sans Bengali (Regular, Bold) | SIL Open Font License 1.1 (`backend/viralcut/assets/fonts/OFL-NotoSansBengali.txt`) | Yes, may be bundled |

## Test media

See `backend/tests/MEDIA_SOURCES.md`. The only non-generated image is a public
domain United States Navy photograph that ships with Matplotlib.

## Web version (web/)

| Part | Version | Licence | Commercial use |
|---|---|---|---|
| @ffmpeg/ffmpeg, @ffmpeg/util | 0.13.0 | MIT | Yes |
| @ffmpeg/core (FFmpeg in WebAssembly with x264 and libass) | 0.13.0 | GPL 2 or later (because of x264) | Yes, but the GPL's terms apply to sharing it |
| @huggingface/transformers | 4.4.0 | Apache 2.0 | Yes |
| onnxruntime-web | 1.31.1 | MIT | Yes |
| Whisper models (onnx-community conversions, downloaded by the visitor's browser) | | MIT | Yes |
| @mediapipe/tasks-vision and the BlazeFace short-range model | 1.5.0 | Apache 2.0 | Yes |
| React, React DOM | 19.3.1 | MIT | Yes |
| lucide-react | 1.98.0 | ISC | Yes |
| Vite, @vitejs/plugin-react, TypeScript (build tools only) | | MIT, Apache 2.0 | Yes |

The web version serves the FFmpeg WebAssembly build (GPL) from the same site, so anyone who
shares or sells the site must follow the GPL for that file, including offering its source.
