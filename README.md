# ViralCut AI

Turn a long video into short, captioned vertical clips, on your own computer.

## Download

### [⬇ Download ViralCut AI for Windows](https://github.com/Junaid-Ahmed-Rupok/viralcut-ai/releases/latest/download/ViralCut-AI-Windows.zip)

Free, about 650 MB. For 64-bit Windows with 8 GB of RAM (Random Access Memory) or more. No graphics card needed.

1. Unzip the file.
2. Open the **ViralCut-AI** folder and double-click **ViralCut.bat**.
3. Press **Y** when it asks to download FFmpeg. Your browser opens ViralCut.

That's it: drop a video in and get clips.

### [▶ Or use it in your browser](https://junaid-ahmed-rupok.github.io/viralcut-ai/)

Nothing to install. Works best in Chrome or Edge on a computer, for videos up to about 30 minutes.
Your video stays on your computer: the page does all the work inside the browser tab.
The web version picks moments with rules (Basic mode), because the local AI model can't run in a browser.

---

ViralCut finds the best moments, explains why it chose each one, frames the
speaker for 9:16, burns in captions (English and Bangla), and exports MP4 files.

- **Free:** no paid APIs (Application Programming Interfaces), subscriptions or credits.
- **Private:** your videos never leave your computer. It listens only on 127.0.0.1 and sends no tracking.
- **Light:** made for an 8 GB laptop with no graphics card. One AI model is loaded at a time.

## Easiest: the ready-to-use Windows version

No Python, no setup scripts, no commands.

1. [Download **ViralCut-AI-Windows.zip**](https://github.com/Junaid-Ahmed-Rupok/viralcut-ai/releases/latest/download/ViralCut-AI-Windows.zip)
   (it includes Python, the app and the Small speech model).
2. Unzip it, for example into `Documents`, and open the **ViralCut-AI** folder.
3. Double-click **ViralCut.bat**. The first time it asks to:
   - download **FFmpeg** (free, about 100 MB, into that folder only). Say **Y**.
   - download and open the **Ollama** installer (optional, free). With it, ViralCut
     picks moments and writes titles with a local AI model; without it, Basic mode.
   - add a desktop shortcut.
4. Your browser opens ViralCut. If you installed Ollama, open **Setup** and press
   **Download** next to **Qwen3 1.7B** once.

If Windows says "Windows protected your PC", click **More info**, then **Run anyway**
(the file isn't signed with a paid certificate).

## Set up on Windows from the source code (about 15 minutes)

You install three free programs once, then ViralCut itself.

1. **Python 3.12.** Download it from <https://www.python.org/downloads/> (choose 3.12.x).
   In the installer, tick **Add python.exe to PATH**, then click Install.
2. **FFmpeg** (reads and writes video). Open the Start menu, type `cmd`, open
   Command Prompt and run:
   ```
   winget install Gyan.FFmpeg
   ```
   Close the window afterwards so Windows picks it up.
3. **Ollama** (optional, for the best clip choices). Download it from <https://ollama.com>
   and install it. Without it, ViralCut still works in Basic mode.
4. **ViralCut.** Unzip this folder somewhere, for example `Documents\viralcut`,
   and double-click **`setup.bat`**. It creates a private Python environment and
   installs the packages (about 400 MB the first time).
5. Double-click **`start.bat`**. Your browser opens ViralCut at <http://127.0.0.1:8765>.
   Keep the black window open while you use it; close it to stop the app.
6. The first time, open **Setup** (the blue bar on the Dashboard). It checks
   FFmpeg, Ollama, memory and disk, and shows each AI model's download size,
   memory need and license. Press **Download** for:
   - the **Small** speech model (484 MB, recommended),
   - **Qwen3 1.7B** (1.4 GB, needs Ollama running),
   - the two **face** models (4 MB in total).

   Nothing is downloaded until you press Download.

After setup, everything works offline, except YouTube link previews.

## Set up on Linux or macOS

```
./setup.sh     # needs Python 3.12, FFmpeg (and libegl1 on Linux for face tracking)
./start.sh
```

## Making clips

1. Drop a video on the Dashboard (MP4, MOV, MKV, AVI or WEBM; up to 4 GB and 2 hours by default).
2. Tick **I own this video or have permission to edit it**, then **Import video**.
3. Choose a clip length (Auto is recommended), the spoken language, and optionally your target audience. Press **Find clips**.
4. Watch the Living Timeline fill as each part is processed. Clips appear with a **clip score** and the reasons behind it.
5. Pick a title, open **Edit** to trim, change captions, crop, add text or music, then **Export MP4**.
6. **Download all as ZIP** packs every exported clip (and SRT files if you turned them on).

### YouTube links

ViralCut does not download from YouTube (YouTube's terms do not allow it, and
no app can check automatically that you own a video). Paste your link to show
its title, channel and thumbnail, then drop in the original file of your own
video from **YouTube Studio** (Content, the three dots next to the video,
Download) or **Google Takeout**. The file is linked to the YouTube details.

## Modes and honest limits

- **AI mode** uses the local language model through Ollama to find and score moments.
- **Basic mode** (no Ollama) scores moments by rules: questions, numbers, emphasis words, pace, pauses and loudness. Results are labelled Basic mode.
- **Action moments** (gameplay, music, little speech) are picked from loudness peaks, scene changes and motion, and have no captions.
- The clip score is an estimate of how well a clip stands on its own. It does not predict views.
- Bangla transcription with the small speech model is less accurate than English. Check names and numbers, and fix words in the editor's Captions tab.
- Guessing who is speaking from mouth movement is an estimate; when unsure, ViralCut uses a split screen.
- Speaker labels (pyannote.audio) are not included in this version.
- See `PROGRESS.md` for exactly what was tested and what was not.

## For developers

```
# backend tests (Linux/macOS paths shown)
.venv/bin/python -m pip install -r backend/requirements-dev.txt
cd backend && ../.venv/bin/python -m pytest

# interface (only needed if you change it; the built files are in frontend/out)
cd frontend && npm ci && npm run build
# live development: run the backend with VIRALCUT_DEV_ORIGINS=http://localhost:3000,
# then NEXT_PUBLIC_API=http://127.0.0.1:8765 npm run dev
```

Settings that can be changed with environment variables are in `.env.example`.
Design research behind the interface is in `docs/DESIGN_RESEARCH.md`, the build
plan in `docs/PLAN.md`, and a 10-minute test to run with five people in
`docs/USER_TEST.md`. Licenses are in `LICENSES.md`.
