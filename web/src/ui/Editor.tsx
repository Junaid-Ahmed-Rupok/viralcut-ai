import { ArrowLeft, Check, Download, Eye, Film, RotateCcw, Undo2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Clip } from "../core/analyze.ts";
import { DEFAULTS, keyWords, pageAt, resolve, STYLE_LABELS, STYLES, type Style } from "../core/ass.ts";
import { LAYOUT_LABELS, LAYOUTS, type Layout, type Plan } from "../core/reframe.ts";
import { checkFrame, clipWords, exportClip, getPlan, safeName, type ExportResult } from "../engine/export.ts";
import { QUALITY } from "../engine/ffmpeg.ts";
import type { ClipEdit, Project } from "../engine/store.ts";
import { download, mb, mmss, secs } from "./format.ts";
import { Timeline } from "./Timeline.tsx";

export const defaultEdit = (): ClipEdit => ({
  captions: { style: "viral", font: "auto", size: 0, weight: 0, color: "", highlight: "", bgOpacity: -1, position: "auto", animSpeed: 1, wordsPerLine: 0, enabled: true },
  layout: null, nudge: 0, aspect: "9:16", quality: "high",
});

interface Props {
  project: Project; clip: Clip; file: File; videoUrl: string;
  onBack: () => void; onChange: (c: Clip, e: ClipEdit) => void; onUndo: () => void; canUndo: boolean; onExported: () => void;
}

export function Editor({ project: p, clip: c, file, videoUrl, onBack, onChange, onUndo, canUndo, onExported }: Props) {
  const e = p.edits[c.id] || defaultEdit();
  const vid = useRef<HTMLVideoElement>(null);
  const vid2 = useRef<HTMLVideoElement>(null);
  const [t, setT] = useState(0); // clip-relative time
  const [plan, setPlan] = useState<Plan | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [frac, setFrac] = useState(0);
  const [result, setResult] = useState<ExportResult | null>(null);
  const [frame, setFrame] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [safe, setSafe] = useState(false);
  const [vw, setVw] = useState(0);
  const phone = useRef<HTMLDivElement>(null);
  const dur = c.end - c.start;
  const words = useMemo(() => clipWords(p, c), [p, c]);
  const set = (patch: Partial<ClipEdit>) => { setResult(null); setFrame(null); onChange(c, { ...e, ...patch }); };
  const setCap = (patch: Partial<ClipEdit["captions"]>) => set({ captions: { ...e.captions, ...patch } });
  const trim = (ds: number, de: number) => {
    const start = Math.max(0, Math.min(c.end - 3, c.start + ds));
    const end = Math.min(p.duration, Math.max(start + 3, c.end + de));
    setResult(null); setFrame(null);
    onChange({ ...c, start: Math.round(start * 100) / 100, end: Math.round(end * 100) / 100 }, e);
  };

  useEffect(() => {
    let live = true;
    setPlan(null);
    getPlan(p, c, e, videoUrl, (_s, f, m) => { if (live) { setBusy(m); setFrac(f); } })
      .then((r) => { if (live) { setPlan(r.plan); setBusy(null); } })
      .catch((x) => { if (live) { setErr(String(x?.message || x)); setBusy(null); } });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c.id, c.start, c.end, e.layout, e.aspect]);

  useEffect(() => {
    const v = vid.current; if (!v) return;
    const onTime = () => {
      const rel = v.currentTime - c.start;
      if (rel >= dur) { v.pause(); v.currentTime = c.start; }
      setT(Math.max(0, Math.min(dur, rel)));
      if (vid2.current && Math.abs(vid2.current.currentTime - v.currentTime) > 0.2) vid2.current.currentTime = v.currentTime;
    };
    v.addEventListener("timeupdate", onTime);
    v.currentTime = c.start;
    return () => v.removeEventListener("timeupdate", onTime);
  }, [c.start, dur]);
  useEffect(() => {
    if (!phone.current) return;
    const ro = new ResizeObserver(([x]) => setVw(x.contentRect.height * (p.width / Math.max(1, p.height))));
    ro.observe(phone.current);
    return () => ro.disconnect();
  }, [p.width, p.height]);

  const cropLeft = plan?.path.length ? plan.path.reduce((b, q) => (Math.abs(q[0] - t) < Math.abs(b[0] - t) ? q : b), plan.path[0])[1] + e.nudge : 0;
  const sd = resolve(e.captions);
  const pg = pageAt(words, c.start, c.end, e.captions, t);
  const H = phone.current?.clientHeight || 640;
  const capSize = (sd.size / 1920) * H;
  const capTop = sd.position === "high" ? "12%" : sd.position === "middle" ? undefined : undefined;
  const capBottom = sd.position === "low" ? "21%" : sd.position === "middle" ? "36%" : undefined;
  const keys = pg ? keyWords(pg.text) : new Set<number>();
  const aspectClass = e.aspect === "1:1" ? " sq" : e.aspect === "16:9" ? " wide" : "";

  async function runExport() {
    setErr(null); setResult(null);
    try {
      const r = await exportClip(file, videoUrl, p, c, e, (_s, f, m) => { setBusy(m); setFrac(f); });
      setResult(r); onExported();
    } catch (x) { setErr(String((x as Error)?.message || x)); }
    setBusy(null);
  }
  async function exact() {
    setErr(null);
    try {
      // At the very start no caption shows yet, so check the moment the first word is spoken.
      const at = t < 0.05 && words.length ? Math.max(0, Math.min(dur - 0.1, words[0].s - c.start + 0.3)) : t;
      const b = await checkFrame(file, videoUrl, p, c, e, at, (_s, f, m) => { setBusy(m); setFrac(f); });
      setFrame(URL.createObjectURL(b));
    } catch (x) { setErr(String((x as Error)?.message || x)); }
    setBusy(null);
  }
  const name = safeName(c.title, "clip");

  return (
    <main className="wrap">
      <div className="row" style={{ margin: "6px 0 14px" }}>
        <button className="btn small" onClick={onBack}><ArrowLeft size={16} aria-hidden /> All clips</button>
        <button className="btn small" disabled={!canUndo} onClick={onUndo}><Undo2 size={16} aria-hidden /> Undo</button>
        <span className="muted small tabular">{mmss(c.start)} to {mmss(c.end)} · {secs(dur)}</span>
      </div>
      <div className="editor">
        <div className="col">
          <div ref={phone} className={"phone" + aspectClass} aria-label="Preview">
            {(!plan || plan.layout === "follow" || plan.layout === "centre") && (
              <video ref={vid} src={videoUrl} playsInline style={{ left: -cropLeft * vw, width: vw }} />
            )}
            {plan?.layout === "blur" && <video ref={vid} src={videoUrl} playsInline style={{ left: 0, width: "100%", objectFit: "contain" }} />}
            {plan?.layout === "split" && (<>
              <video ref={vid} src={videoUrl} playsInline style={{ left: 0, width: "100%", height: "50%", objectFit: "cover", objectPosition: `${plan.split[0][0] * 100}% ${plan.split[0][1] * 100}%` }} />
              <video ref={vid2} src={videoUrl} muted playsInline style={{ left: 0, top: "50%", width: "100%", height: "50%", objectFit: "cover", objectPosition: `${plan.split[1][0] * 100}% ${plan.split[1][1] * 100}%` }} />
            </>)}
            {e.captions.enabled && pg && (
              <div className="cap" style={{ fontSize: capSize, top: capTop, bottom: capBottom, fontWeight: sd.weight >= 800 ? 800 : 600, color: sd.color, background: sd.bg > 0 ? `rgba(0,0,0,${sd.bg})` : undefined }}>
                {pg.text.map((w, i) => {
                  const hl = e.captions.style === "karaoke" ? i === pg.active || !pg.text.every((x) => !x.approx) : e.captions.style === "viral" && keys.has(i);
                  return <span key={i} style={{ color: hl ? sd.highlight : undefined }}>{(i ? " " : "") + w.w}</span>;
                })}
              </div>
            )}
            {safe && <div className="safe" aria-hidden />}
          </div>
          <div className="row" style={{ justifyContent: "center" }}>
            <button className="btn small" onClick={() => { const v = vid.current; if (!v) return; if (v.paused) { if (v.currentTime < c.start || v.currentTime >= c.end) v.currentTime = c.start; v.play(); vid2.current?.play(); } else { v.pause(); vid2.current?.pause(); } }}>Play or pause</button>
            <label className="check small"><input type="checkbox" checked={safe} onChange={(x) => setSafe(x.target.checked)} /> Show safe area</label>
          </div>
          <p className="muted small" style={{ margin: 0 }}>This preview is quick and close. For the exact look, use Check exact frame.</p>
        </div>

        <div className="col">
          <Timeline label="Clip timeline" peaks={p.peaks} duration={p.duration} view={[Math.max(0, c.start - 5), Math.min(p.duration, c.end + 5)]}
            highlights={[[c.start, c.end]]} playhead={c.start + t} onSeek={(x) => { if (vid.current) vid.current.currentTime = x; }} height={64} />
          <div className="card col">
            <h2>Title</h2>
            <select aria-label="Title" value={c.titleOptions.includes(c.title) ? c.title : "__own"} onChange={(x) => x.target.value !== "__own" && onChange({ ...c, title: x.target.value }, e)}>
              {c.titleOptions.map((o) => <option key={o} value={o}>{o}</option>)}
              <option value="__own">My own title</option>
            </select>
            <input type="text" aria-label="Edit the title" value={c.title} onChange={(x) => onChange({ ...c, title: x.target.value }, e)} />
          </div>
          <div className="card col">
            <h2>Cut</h2>
            <div className="row">
              <span className="small muted">Start</span>
              <button className="btn small" onClick={() => trim(-0.5, 0)}>0.5 s earlier</button>
              <button className="btn small" onClick={() => trim(0.5, 0)}>0.5 s later</button>
              <span className="small muted">End</span>
              <button className="btn small" onClick={() => trim(0, -0.5)}>0.5 s earlier</button>
              <button className="btn small" onClick={() => trim(0, 0.5)}>0.5 s later</button>
              <button className="btn small" onClick={() => onChange({ ...c, start: c.origStart, end: c.origEnd }, e)}><RotateCcw size={14} aria-hidden /> Reset cut</button>
            </div>
          </div>
          {p.mode !== "action" && (
            <div className="card col">
              <h2>Captions</h2>
              <div className="tabs" role="group" aria-label="Caption style">
                {STYLES.map((s) => <button key={s} className="btn small" aria-pressed={e.captions.style === s} onClick={() => setCap({ style: s as Style })}>{STYLE_LABELS[s as Style]}{s === "viral" ? " (Recommended)" : ""}</button>)}
              </div>
              <div className="row">
                <label className="field">Position
                  <select value={e.captions.position} onChange={(x) => setCap({ position: x.target.value as ClipEdit["captions"]["position"] })}>
                    <option value="auto">Style default</option><option value="high">High</option><option value="middle">Middle</option><option value="low">Low</option>
                  </select></label>
                <label className="field">Size
                  <input type="number" min={40} max={180} value={e.captions.size || DEFAULTS[e.captions.style].size} onChange={(x) => setCap({ size: Number(x.target.value) })} /></label>
                <label className="field">Words per line
                  <input type="number" min={1} max={12} value={e.captions.wordsPerLine || DEFAULTS[e.captions.style].words} onChange={(x) => setCap({ wordsPerLine: Number(x.target.value) })} /></label>
                <label className="field">Highlight colour
                  <input type="color" value={e.captions.highlight || DEFAULTS[e.captions.style].highlight} onChange={(x) => setCap({ highlight: x.target.value.toUpperCase() })} /></label>
              </div>
              <label className="check small"><input type="checkbox" checked={e.captions.enabled} onChange={(x) => setCap({ enabled: x.target.checked })} /> Burn captions into the video</label>
            </div>
          )}
          <div className="card col">
            <h2>Framing</h2>
            {plan && <p className="small muted" style={{ margin: 0 }}>{LAYOUT_LABELS[plan.layout]}: {plan.why}.</p>}
            <div className="tabs" role="group" aria-label="Layout">
              <button className="btn small" aria-pressed={e.layout === null} onClick={() => set({ layout: null })}>Automatic (Recommended)</button>
              {LAYOUTS.map((l) => <button key={l} className="btn small" aria-pressed={e.layout === l} onClick={() => set({ layout: l as Layout })}>{LAYOUT_LABELS[l as Layout]}</button>)}
            </div>
            <div className="row">
              <span className="small muted">Nudge the crop</span>
              <button className="btn small" onClick={() => set({ nudge: Math.round((e.nudge - 0.02) * 100) / 100 })}>Left</button>
              <button className="btn small" onClick={() => set({ nudge: Math.round((e.nudge + 0.02) * 100) / 100 })}>Right</button>
              <label className="field">Shape
                <select value={e.aspect} onChange={(x) => set({ aspect: x.target.value as ClipEdit["aspect"] })}>
                  <option value="9:16">9:16 vertical (Recommended)</option><option value="1:1">1:1 square</option><option value="16:9">16:9 wide</option>
                </select></label>
            </div>
          </div>
          <div className="card col">
            <h2>Export</h2>
            <div className="row">
              <label className="field">Quality
                <select value={e.quality} onChange={(x) => set({ quality: x.target.value as ClipEdit["quality"] })}>
                  {Object.entries(QUALITY).map(([k, q]) => <option key={k} value={k}>{q.label}{k === "high" ? " (Recommended)" : ""}</option>)}
                </select></label>
            </div>
            <div className="row">
              <button className="btn primary" disabled={!!busy} onClick={runExport}><Film size={16} aria-hidden /> Export MP4</button>
              <button className="btn" disabled={!!busy} onClick={exact}><Eye size={16} aria-hidden /> Check exact frame</button>
            </div>
            {busy && (<div className="col" aria-live="polite"><span className="small" style={{ color: "var(--live-text)" }}>{busy}</span><div className="bar"><div style={{ width: `${Math.round(frac * 100)}%` }} /></div></div>)}
            {err && <div className="error" role="alert"><strong>That didn't work.</strong> <span className="small">{friendly(err)}</span><details><summary className="small">Technical details</summary><pre className="small" style={{ whiteSpace: "pre-wrap" }}>{err}</pre></details></div>}
            {frame && <img src={frame} alt="Exact frame rendered by FFmpeg" style={{ maxWidth: 240, borderRadius: 12 }} />}
            {result && (
              <div className="col" aria-live="polite">
                <span style={{ color: "var(--success)" }}><Check size={16} aria-hidden /> Ready and checked: {result.check.width} by {result.check.height}, {secs(result.check.duration)}, H.264 and AAC, {mb(result.check.size)}. Took {Math.round(result.seconds)} s.</span>
                {result.warnings.map((w) => <span key={w} className="note">{w}</span>)}
                <div className="row">
                  <button className="btn primary" onClick={() => download(result.blob, name + ".mp4")}><Download size={16} aria-hidden /> Download MP4</button>
                  {result.srt && <button className="btn" onClick={() => download(new Blob([result.srt!], { type: "text/plain" }), name + ".srt")}>Download captions (SRT)</button>}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}

export function friendly(msg: string): string {
  if (/memory|OOM|Aborted|out of bounds/i.test(msg)) return "The browser ran out of memory. Close other tabs, choose a shorter clip or the Standard quality, and try again.";
  if (/can't read frames|decode|Invalid data/i.test(msg)) return "This browser can't read this video's frames. Converting it to MP4 (H.264) first usually fixes this.";
  return "Try again. If it keeps happening, reload the page: your project is saved in this browser.";
}
