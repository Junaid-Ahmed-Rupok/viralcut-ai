import { FileVideo, FolderOpen, ShieldCheck, Trash2, UploadCloud } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { deleteProject, listProjects, type Project } from "../engine/store.ts";
import { mmss } from "./format.ts";

export interface StartOptions { length: "auto" | number; model: string; language: string; audience: string }
const ACCEPT = ".mp4,.mov,.mkv,.avi,.webm,video/*";
export const LIMIT_BYTES = 4 * 1024 ** 3, LIMIT_SECONDS = 2 * 3600;

export function Home({ onStart, onOpen, busy, error }: {
  onStart: (f: File, o: StartOptions) => void; onOpen: (p: Project) => void; busy: boolean; error: React.ReactNode;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [over, setOver] = useState(false);
  const [rights, setRights] = useState(false);
  const [more, setMore] = useState(false);
  const [opts, setOpts] = useState<StartOptions>({ length: "auto", model: "base", language: "english", audience: "" });
  const [recent, setRecent] = useState<Project[]>([]);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { listProjects().then(setRecent).catch(() => setRecent([])); }, []);
  const pick = (f: File | undefined) => { if (f) setFile(f); };

  return (
    <main className="wrap">
      <h1>Long video in, short clips out</h1>
      <p className="muted" style={{ marginTop: 0 }}>Everything runs inside this browser tab. Your video never leaves your computer.</p>
      <div className={"drop" + (over ? " over" : "")}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); pick(e.dataTransfer.files[0]); }}>
        {file ? (
          <div className="col" style={{ alignItems: "center" }}>
            <FileVideo size={36} aria-hidden />
            <strong>{file.name}</strong>
            <span className="muted small">{(file.size / 1048576).toFixed(0)} MB</span>
            <button className="btn small" onClick={() => input.current?.click()}>Choose another video</button>
          </div>
        ) : (
          <div className="col" style={{ alignItems: "center" }}>
            <UploadCloud size={40} aria-hidden />
            <strong style={{ fontSize: 18 }}>Drop a video here</strong>
            <span className="muted small">MP4, MOV, MKV, AVI or WEBM</span>
            <button className="btn primary" onClick={() => input.current?.click()}>Choose a video</button>
          </div>
        )}
        <input ref={input} type="file" accept={ACCEPT} className="sr" aria-label="Choose a video" onChange={(e) => pick(e.target.files?.[0])} />
      </div>

      {file && (
        <section className="card col" style={{ marginTop: 16 }} aria-label="Options">
          <div className="row">
            <label className="field">Clip length
              <select value={String(opts.length)} onChange={(e) => setOpts({ ...opts, length: e.target.value === "auto" ? "auto" : Number(e.target.value) })}>
                <option value="auto">Auto, 15 to 90 seconds (Recommended)</option>
                {[15, 30, 45, 60, 90].map((n) => <option key={n} value={n}>About {n} seconds</option>)}
              </select>
            </label>
            <label className="field">Language
              <select value={opts.language} onChange={(e) => setOpts({ ...opts, language: e.target.value, model: e.target.value === "bengali" ? "small" : "base" })}>
                <option value="english">English</option><option value="bengali">Bangla (uses the Small speech model)</option>
              </select>
            </label>
          </div>
          <button className="btn ghost small" style={{ alignSelf: "flex-start" }} aria-expanded={more} onClick={() => setMore(!more)}>{more ? "Fewer options" : "More options"}</button>
          {more && (
            <div className="row">
              <label className="field">Speech model
                <select value={opts.model} onChange={(e) => setOpts({ ...opts, model: e.target.value })}>
                  <option value="tiny">Tiny: fastest, rough (about 40 MB download)</option>
                  <option value="base">Base: good balance (Recommended for English, about 80 MB)</option>
                  <option value="small">Small: most accurate, slower (Recommended for Bangla, about 250 MB)</option>
                </select>
              </label>
              <label className="field" style={{ flex: 1, minWidth: 220 }}>Target audience (optional)
                <input type="text" value={opts.audience} placeholder="For example: students learning English" onChange={(e) => setOpts({ ...opts, audience: e.target.value })} />
              </label>
            </div>
          )}
          <label className="check">
            <input type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} />
            <span>I own this video or have permission to edit it.</span>
          </label>
          <div className="row">
            <button className="btn primary" disabled={!rights || busy} onClick={() => onStart(file, opts)}>Find clips</button>
            {!rights && <span className="muted small">Tick the box above to continue.</span>}
          </div>
          <p className="muted small" style={{ margin: 0 }}><ShieldCheck size={14} aria-hidden /> The first time, your browser downloads the speech model from Hugging Face. Only the model comes down; nothing of yours goes up.</p>
        </section>
      )}
      {error && <div className="error" style={{ marginTop: 16 }} role="alert">{error}</div>}

      <section style={{ marginTop: 28 }} aria-label="Recent projects">
        <h2>Recent projects</h2>
        {!recent.length ? <p className="muted">Nothing yet. Your projects are kept in this browser only.</p> : (
          <div className="col">
            {recent.slice(0, 8).map((p) => (
              <div key={p.id} className="card row" style={{ padding: 12 }}>
                <FolderOpen size={18} aria-hidden />
                <div style={{ flex: 1, minWidth: 160 }}>
                  <div style={{ fontWeight: 600, overflowWrap: "anywhere" }}>{p.name}</div>
                  <div className="muted small tabular">{mmss(p.duration)} · {p.clips.filter((c) => !c.deleted).length} clips · {p.stage === "analysed" ? "ready" : "not finished"}</div>
                </div>
                <button className="btn small" onClick={() => onOpen(p)}>Open</button>
                <button className="btn small danger" aria-label={`Delete ${p.name}`} onClick={async () => {
                  if (!confirm(`Delete the project "${p.name}"? Its clips and transcript are removed from this browser. Your video file is not touched.`)) return;
                  await deleteProject(p.id); setRecent(await listProjects());
                }}><Trash2 size={16} aria-hidden /></button>
              </div>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}
