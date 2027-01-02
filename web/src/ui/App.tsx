import { Moon, Sun } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Clip } from "../core/analyze.ts";
import { previewCopy, inputPath } from "../engine/ffmpeg.ts";
import { Cancelled, cancelJob, getAudio, importFile, moreClips, runAnalysis, type JobEvent } from "../engine/job.ts";
import { fingerprint, getProject, saveProject, type ClipEdit, type Project } from "../engine/store.ts";
import { About } from "./About.tsx";
import { defaultEdit, Editor, friendly } from "./Editor.tsx";
import { Home, LIMIT_BYTES, LIMIT_SECONDS, type StartOptions } from "./Home.tsx";
import { ClipList, Working } from "./ProjectView.tsx";

type Screen = "home" | "working" | "clips" | "editor" | "about" | "reopen";
interface Err { title: string; why: string; next: string; details?: string }

export function App() {
  const [theme, setTheme] = useState(document.documentElement.dataset.theme || "dark");
  const [screen, setScreen] = useState<Screen>("home");
  const [p, setP] = useState<Project | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState("");
  const [ev, setEv] = useState<JobEvent | null>(null);
  const [err, setErr] = useState<Err | null>(null);
  const [clipId, setClipId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; undo?: () => void } | null>(null);
  const undoStack = useRef<Record<string, { c: Clip; e: ClipEdit }[]>>({});

  useEffect(() => { document.documentElement.dataset.theme = theme; try { localStorage.setItem("vc-theme", theme); } catch { /* private mode */ } }, [theme]);
  const persist = (np: Project) => { setP({ ...np }); saveProject(np).catch(() => undefined); };

  async function playableUrl(f: File, proj: Project): Promise<string> {
    const u = URL.createObjectURL(f);
    const ok = await new Promise<boolean>((res) => {
      const v = document.createElement("video"); v.muted = true; v.src = u;
      v.onloadeddata = () => res(v.videoWidth > 0); v.onerror = () => res(false);
      setTimeout(() => res(false), 8000);
    });
    if (ok) return u;
    setEv({ stage: "import", fraction: 0, message: "This browser can't play this format, so a small preview copy is being made", done: [] });
    const blob = await previewCopy(await inputPath(f), proj.duration, (fr) => setEv({ stage: "import", fraction: fr, message: `Making a preview copy: ${Math.round(fr * 100)}%`, done: [] }));
    return URL.createObjectURL(blob);
  }

  async function start(f: File, o: StartOptions, existing?: Project) {
    setErr(null);
    if (f.size > LIMIT_BYTES) return setErr({ title: "This video is too big", why: `It is ${(f.size / 1024 ** 3).toFixed(1)} GB and the limit is 4 GB.`, next: "Trim it first, or use the Windows app for very large files." });
    setFile(f); setScreen("working"); setEv({ stage: "import", fraction: 0, message: "Checking the video", done: [] });
    try {
      let proj = existing;
      if (!proj) {
        const id = fingerprint(f);
        proj = await getProject(id);
        if (!proj) {
          proj = await importFile(f, { id, name: f.name, size: f.size, lastModified: f.lastModified, created: Date.now(), updated: Date.now(),
            rights: { owned: true, at: new Date().toISOString() }, options: o, chunks: [], chunkWords: [], language: "", words: [], stage: "new",
            mode: null, notes: [], peaks: [], clips: [], edits: {}, history: {}, exported: 0 });
          if (proj.duration > LIMIT_SECONDS) { setScreen("home"); return setErr({ title: "This video is too long", why: "It is over 2 hours.", next: "Cut it into parts under 2 hours first." }); }
          await saveProject(proj);
        }
      }
      setP(proj);
      setUrl(await playableUrl(f, proj));
      if (proj.stage !== "analysed") proj = await runAnalysis(f, proj, (e) => { setEv(e); if (e.peaks) setP((q) => (q ? { ...q, peaks: e.peaks! } : q)); });
      setP({ ...proj }); setScreen("clips");
    } catch (x) {
      if (x instanceof Cancelled) { setScreen("home"); return; }
      const m = String((x as Error)?.message || x);
      setScreen("home");
      if (m === "not-a-video") setErr({ title: "This file isn't a video ViralCut can read", why: "FFmpeg found no video picture or no length in it, whatever its name says.", next: "Choose an MP4, MOV, MKV, AVI or WEBM video." });
      else if (m.startsWith("speech:")) setErr({ title: "Speech to text didn't work", why: /fetch|network|Failed/i.test(m) ? "The speech model couldn't be downloaded. Is this computer online?" : "The speech model stopped with an error.", next: "Check your internet connection and try again, or pick the Tiny speech model under More options.", details: m });
      else setErr({ title: "Something went wrong", why: friendly(m), next: "Try again. Finished parts of the transcript are kept.", details: m });
    }
  }

  async function openProject(proj: Project) { setP(proj); setScreen("reopen"); }
  const clip = p?.clips.find((c) => c.id === clipId) || null;

  function changeClip(c: Clip, e: ClipEdit) {
    if (!p) return;
    const prev = p.clips.find((x) => x.id === c.id)!;
    (undoStack.current[c.id] ||= []).push({ c: prev, e: p.edits[c.id] || defaultEdit() });
    if (undoStack.current[c.id].length > 50) undoStack.current[c.id].shift();
    const words = p.words.filter((w) => w.e > c.start && w.s < c.end).map((w) => w.w).join(" ");
    persist({ ...p, clips: p.clips.map((x) => (x.id === c.id ? { ...c, text: p.mode === "action" ? "" : words } : x)), edits: { ...p.edits, [c.id]: e } });
  }
  function undo() {
    if (!p || !clip) return;
    const last = undoStack.current[clip.id]?.pop();
    if (last) persist({ ...p, clips: p.clips.map((x) => (x.id === clip.id ? last.c : x)), edits: { ...p.edits, [clip.id]: last.e } });
  }
  function del(c: Clip) {
    if (!p) return;
    persist({ ...p, clips: p.clips.map((x) => (x.id === c.id ? { ...x, deleted: true } : x)) });
    setToast({ text: "Clip deleted.", undo: () => { setP((q) => { if (!q) return q; const np = { ...q, clips: q.clips.map((x) => (x.id === c.id ? { ...x, deleted: false } : x)) }; saveProject(np); return np; }); setToast(null); } });
    setTimeout(() => setToast(null), 8000);
  }
  async function more() {
    if (!p || !file) return;
    const samples = await getAudio(file, p);
    const np = { ...p };
    const n = moreClips(np, samples);
    persist(np);
    setToast({ text: n ? `${n} more clips added.` : "No more clips that aren't already shown or deleted." });
    setTimeout(() => setToast(null), 5000);
  }

  return (
    <>
      <header className="wrap top">
        <button className="brand" onClick={() => { if (screen !== "working") setScreen(p && file ? "clips" : "home"); }} aria-label="ViralCut home">
          <img src={import.meta.env.BASE_URL + "favicon.svg"} width={28} height={28} alt="" /> ViralCut AI <span className="badge">in your browser</span>
        </button>
        <span className="grow" />
        {screen !== "working" && p && file && screen !== "home" && <button className="btn small" onClick={() => { setP(null); setFile(null); setScreen("home"); }}>New video</button>}
        <button className="btn small ghost" onClick={() => setScreen("about")}>About</button>
        <button className="btn small ghost" aria-label={theme === "dark" ? "Use the light theme" : "Use the dark theme"} onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>{theme === "dark" ? <Sun size={18} /> : <Moon size={18} />}</button>
      </header>
      {screen === "home" && <Home busy={false} onStart={(f, o) => start(f, o)} onOpen={openProject}
        error={err && <><strong>{err.title}.</strong> {err.why} {err.next}{err.details && <details><summary className="small">Technical details</summary><pre className="small" style={{ whiteSpace: "pre-wrap" }}>{err.details}</pre></details>}</>} />}
      {screen === "reopen" && p && (
        <main className="wrap"><div className="card col">
          <h2 style={{ overflowWrap: "anywhere" }}>Open {p.name}</h2>
          <p className="muted" style={{ margin: 0 }}>Your video stays on your computer and is not stored here, so choose the same file again to carry on.</p>
          <input type="file" accept="video/*,.mkv,.avi" aria-label="Choose the same video" onChange={(e) => {
            const f = e.target.files?.[0]; if (!f) return;
            if (fingerprint(f) !== p.id) { setErr({ title: "That's a different file", why: "Its name, size or date doesn't match this project.", next: "Choose the original video file." }); setScreen("home"); return; }
            start(f, p.options, p);
          }} />
          <div><button className="btn" onClick={() => setScreen("home")}>Back</button></div>
        </div></main>
      )}
      {screen === "working" && p && <Working p={p} ev={ev} onCancel={() => { cancelJob(); setScreen("home"); }} />}
      {screen === "clips" && p && file && <ClipList p={p} videoUrl={url} onEdit={(c) => { setClipId(c.id); setScreen("editor"); }} onDelete={del} onMore={more}
        onWords={(w) => persist({ ...p, words: w })} />}
      {screen === "editor" && p && clip && file && <Editor project={p} clip={clip} file={file} videoUrl={url} onBack={() => setScreen("clips")} onChange={changeClip}
        onUndo={undo} canUndo={!!undoStack.current[clip.id]?.length} onExported={() => persist({ ...p, exported: p.exported + 1 })} />}
      {screen === "about" && <About onBack={() => setScreen(p && file ? "clips" : "home")} />}
      {toast && <div className="toast" role="status">{toast.text}{toast.undo && <button className="btn small" onClick={toast.undo}>Undo</button>}</div>}
      <footer className="wrap">Free and open source. No account, no tracking. Everything runs in your browser. <a href="https://github.com/Junaid-Ahmed-Rupok/viralcut-ai">Source code</a></footer>
    </>
  );
}
