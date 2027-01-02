import { Info, Pencil, Play, Plus, Trash2 } from "lucide-react";
import { Fragment, useState } from "react";
import type { Clip } from "../core/analyze.ts";
import { buildSentences, editSentence } from "../core/transcript.ts";
import { STAGES, type JobEvent } from "../engine/job.ts";
import type { Project } from "../engine/store.ts";
import { mmss, secs } from "./format.ts";
import { Timeline } from "./Timeline.tsx";

export function Working({ p, ev, onCancel }: { p: Project; ev: JobEvent | null; onCancel: () => void }) {
  const done = ev?.done || [];
  const filled = ev?.stage === "transcript" ? ev.fraction * p.duration : ev && done.includes("transcript") ? p.duration : ev?.stage === "audio" ? ev.fraction * p.duration : 0;
  return (
    <main className="wrap">
      <h1 style={{ overflowWrap: "anywhere" }}>{p.name}</h1>
      <p className="muted tabular" style={{ marginTop: 0 }}>{mmss(p.duration)} · {p.width} by {p.height} · {Math.round(p.fps)} frames a second</p>
      <div className="card col">
        <Timeline label="Sound of your video, filling as it is processed" peaks={p.peaks} duration={p.duration} filled={filled} highlights={ev?.highlight ? [ev.highlight] : []} />
        <ol className="steps" aria-label={`${done.length} of ${STAGES.length} steps finished`}>
          {STAGES.map(([id, label], i) => <li key={id} className={done.includes(id) ? "done" : ev?.stage === id ? "now" : ""}>{i + 1}. {label}{done.includes(id) ? " ✓" : ""}</li>)}
        </ol>
        <div aria-live="polite" style={{ color: "var(--live-text)" }}>{ev?.message || "Starting"}</div>
        <div className="bar" aria-hidden><div style={{ width: `${Math.round((ev?.fraction || 0) * 100)}%` }} /></div>
        <div><button className="btn" onClick={onCancel}>Cancel</button></div>
      </div>
      <p className="muted small">You can keep using your computer. If you close this tab, finished parts of the transcript are kept: pick the same video again to carry on.</p>
    </main>
  );
}

export function ClipList({ p, videoUrl, onEdit, onDelete, onMore, onWords }: {
  p: Project; videoUrl: string; onEdit: (c: Clip) => void; onDelete: (c: Clip) => void; onMore: () => void; onWords: (words: Project["words"]) => void;
}) {
  const [why, setWhy] = useState<string | null>(null);
  const [showText, setShowText] = useState(false);
  const clips = p.clips.filter((c) => !c.deleted).sort((a, b) => b.score - a.score);
  return (
    <main className="wrap">
      <h1 style={{ overflowWrap: "anywhere" }}>{clips.length} {clips.length === 1 ? "clip" : "clips"} from {p.name}</h1>
      <p className="muted" style={{ marginTop: 0 }}>{p.mode === "action" ? "Action moments" : "Basic mode"}: clip scores are an estimate of how well a clip stands on its own, not a prediction of views.</p>
      {p.notes.map((n) => <p key={n} className="note">{n}</p>)}
      <Timeline label="Where the clips are in your video" peaks={p.peaks} duration={p.duration} highlights={clips.map((c) => [c.start, c.end] as [number, number])} height={56} />
      <div className="grid" style={{ marginTop: 16 }}>
        {clips.map((c) => (
          <article key={c.id} className="card clip">
            <div className="thumb"><video src={`${videoUrl}#t=${c.start + 0.5}`} preload="metadata" muted playsInline aria-label={`Preview of ${c.title}`} /></div>
            <div className="row" style={{ justifyContent: "space-between" }}>
              <span className="score tabular" aria-label={`Clip score ${c.score} out of 100`}>{Math.round(c.score)}<span className="muted small"> / 100</span></span>
              <span className="badge tabular">{mmss(c.start)} · {secs(c.end - c.start)}</span>
            </div>
            <strong style={{ overflowWrap: "anywhere" }}>{c.title}</strong>
            {c.text && <p className="muted small" style={{ margin: 0 }}>{c.text.slice(0, 140)}{c.text.length > 140 ? "…" : ""}</p>}
            <div className="row">
              <button className="btn primary small" onClick={() => onEdit(c)}><Pencil size={14} aria-hidden /> Edit and export</button>
              <button className="btn small" aria-expanded={why === c.id} onClick={() => setWhy(why === c.id ? null : c.id)}><Info size={14} aria-hidden /> Why this clip</button>
              <button className="btn small danger" aria-label={`Delete ${c.title}`} onClick={() => onDelete(c)}><Trash2 size={14} aria-hidden /></button>
            </div>
            {why === c.id && (
              <div className="why">
                {c.items.map((it) => <Fragment key={it.key}><span>{it.label}: <span className="muted">{it.reason}</span></span><span className="tabular">{it.points}/{it.weight}</span></Fragment>)}
              </div>
            )}
          </article>
        ))}
      </div>
      <div className="row" style={{ marginTop: 16 }}>
        <button className="btn" onClick={onMore}><Plus size={16} aria-hidden /> More clips</button>
        {p.words.length > 0 && <button className="btn" aria-expanded={showText} onClick={() => setShowText(!showText)}><Play size={16} aria-hidden /> {showText ? "Hide" : "Check and correct"} the transcript</button>}
      </div>
      {showText && <TranscriptEditor p={p} onWords={onWords} />}
    </main>
  );
}

function TranscriptEditor({ p, onWords }: { p: Project; onWords: (w: Project["words"]) => void }) {
  const sents = buildSentences(p.words);
  const [editing, setEditing] = useState<number | null>(null);
  const [text, setText] = useState("");
  return (
    <section className="card col" style={{ marginTop: 16 }} aria-label="Transcript">
      <p className="muted small" style={{ margin: 0 }}>Fix any word the speech model got wrong. Captions use your fixes; the analysis is not run again.</p>
      {sents.map((s) => (
        <div key={s.i} className="row" style={{ alignItems: "flex-start" }}>
          <span className="muted small tabular" style={{ width: 44 }}>{mmss(s.start)}</span>
          {editing === s.i ? (
            <div className="col" style={{ flex: 1 }}>
              <textarea value={text} onChange={(e) => setText(e.target.value)} aria-label="Corrected sentence" />
              <div className="row"><button className="btn primary small" onClick={() => { onWords(editSentence(p.words, s, text)); setEditing(null); }}>Save</button><button className="btn small" onClick={() => setEditing(null)}>Cancel</button></div>
            </div>
          ) : (
            <button className="btn ghost small" style={{ flex: 1, justifyContent: "flex-start", textAlign: "left" }} onClick={() => { setEditing(s.i); setText(s.text); }}>{s.text}</button>
          )}
        </div>
      ))}
    </section>
  );
}
