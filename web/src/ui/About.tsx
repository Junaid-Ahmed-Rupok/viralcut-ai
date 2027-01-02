export function About({ onBack }: { onBack: () => void }) {
  return (
    <main className="wrap col" style={{ maxWidth: 760 }}>
      <h1>About ViralCut AI in your browser</h1>
      <p>Version 0.3.0. ViralCut finds strong moments in a long video and makes captioned vertical clips. This web version runs entirely inside your browser tab.</p>
      <h2>Privacy</h2>
      <ul>
        <li>Your video is read from your computer by this page and is never uploaded. There is no server behind this site, only files.</li>
        <li>The first time, your browser downloads the Whisper speech model from Hugging Face. Only the model comes down.</li>
        <li>Projects (transcripts and clip lists, not videos) are saved in this browser. Delete them from Recent projects.</li>
        <li>No account, no analytics, no tracking.</li>
      </ul>
      <h2>What's different from the Windows app</h2>
      <ul>
        <li>Moments are picked and scored by rules (Basic mode), because the local language model (Ollama) can't run in a browser tab.</li>
        <li>Exports are slower, because the browser runs FFmpeg with one processor thread. In testing, an 11-second clip took about 30 seconds to export.</li>
        <li>Videos up to about 30 minutes work best. For longer videos, use the Windows app.</li>
        <li>Music and text overlays are only in the Windows app.</li>
        <li>Bangla speech to text is weak in the browser: with a synthetic test voice it came out mostly wrong. Check and correct the transcript before exporting Bangla clips.</li>
      </ul>
      <h2>Licences</h2>
      <p className="small">FFmpeg (compiled to WebAssembly with x264 and libass, GPL), Transformers.js and ONNX Runtime (Apache 2.0 and MIT), Whisper models (MIT), MediaPipe Face Detector (Apache 2.0), React (MIT), Lucide icons (ISC), Inter and Noto Sans Bengali fonts (SIL Open Font License). H.264 and AAC may need patent licences if you sell the app: get legal advice first. Full list in LICENSES.md in the source code.</p>
      <div><button className="btn" onClick={onBack}>Back</button></div>
    </main>
  );
}
