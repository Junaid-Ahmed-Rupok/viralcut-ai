"use client";

import { Image as ImageIcon, Music, Pause, Play, Plus, Redo2, RotateCcw, Trash2, Undo2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { get, mediaUrl, patch, post, put, uploadFile, type Clip, type ClipEdit, type Overlay, type Project, type Sentence, type Word } from "@/lib/api";
import { cx, timecode } from "@/lib/format";
import { t } from "@/lib/strings";
import { ExportPanel, ModeBadge, ScoreBreakdown } from "./ClipParts";
import { LivingTimeline } from "./LivingTimeline";
import { Button, Card, Choices, ErrorPanel, Field, Modal, Skeleton, Toggle, inputCls } from "./ui";

interface Loaded {
  clip: Clip;
  project: Project;
  edit: ClipEdit;
  words: Word[];
  words_around: Word[];
}

const STYLE_CSS: Record<string, { size: number; weight: number; color: string; hl: string; words: number; bg: number }> = {
  viral: { size: 104, weight: 900, color: "#FFFFFF", hl: "#FFE03A", words: 3, bg: 0 },
  karaoke: { size: 84, weight: 800, color: "#FFFFFF", hl: "#38A3FF", words: 4, bg: 0 },
  podcast: { size: 76, weight: 700, color: "#FFFFFF", hl: "#FFE03A", words: 5, bg: 0 },
  minimal: { size: 60, weight: 400, color: "#FFFFFF", hl: "#FFFFFF", words: 6, bg: 0 },
  professional: { size: 62, weight: 600, color: "#FFFFFF", hl: "#E8EAF0", words: 7, bg: 0.45 },
};

const ASPECT_RATIO: Record<string, number> = { "9:16": 9 / 16, "1:1": 1, "16:9": 16 / 9 };

function Slider({ label, value, min, max, step, onChange, format }: { label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void; format?: (v: number) => string }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="flex justify-between">
        <span className="font-semibold">{label}</span>
        <span className="tabular text-text-2">{format ? format(value) : value}</span>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="accent-[var(--primary)]" />
    </label>
  );
}

export function Editor({ clipId, onClose }: { clipId: string; onClose?: () => void }) {
  const [data, setData] = useState<Loaded | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [peaks, setPeaks] = useState<number[]>([]);
  const [edit, setEdit] = useState<ClipEdit | null>(null);
  const [sel, setSel] = useState<{ start: number; end: number } | null>(null);
  const [title, setTitle] = useState("");
  const [hook, setHook] = useState("");
  const [saveState, setSaveState] = useState<"saved" | "saving" | "idle">("idle");
  const [saveErr, setSaveErr] = useState<unknown>(null);
  const [tab, setTab] = useState<"captions" | "crop" | "text" | "audio">("captions");
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [frame, setFrame] = useState<{ url: string | null; busy: boolean; err: unknown }>({ url: null, busy: false, err: null });
  const [sentences, setSentences] = useState<Sentence[]>([]);
  const [customize, setCustomize] = useState(false);
  const [musicBusy, setMusicBusy] = useState(false);
  const [musicErr, setMusicErr] = useState<unknown>(null);
  const video = useRef<HTMLVideoElement>(null);
  const frameBox = useRef<HTMLDivElement>(null);
  const [frameH, setFrameH] = useState(640);
  const pending = useRef<Record<string, unknown>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const applyClip = useCallback((c: Clip, e?: ClipEdit) => {
    setData((d) => (d ? { ...d, clip: c, edit: e ?? d.edit } : d));
    setSel({ start: c.start, end: c.end });
    setTitle(c.title);
    setHook(c.hook);
  }, []);

  const load = useCallback(async () => {
    try {
      const d = await get<Loaded>(`/api/clips/${clipId}`);
      setData(d);
      setEdit(d.edit);
      setSel({ start: d.clip.start, end: d.clip.end });
      setTitle(d.clip.title);
      setHook(d.clip.hook);
      setTime(d.clip.start);
      get<{ peaks: number[] }>(`/api/projects/${d.project.id}/waveform`).then((w) => setPeaks(w.peaks), () => undefined);
      if (d.project.has_transcript)
        get<{ sentences: Sentence[] }>(`/api/projects/${d.project.id}/transcript`).then((tr) => setSentences(tr.sentences), () => undefined);
    } catch (e) {
      setErr(e);
    }
  }, [clipId]);
  useEffect(() => {
    load();
  }, [load]);

  // Autosave: every change is saved shortly after you stop changing things.
  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    const body = pending.current;
    pending.current = {};
    if (!Object.keys(body).length) return;
    setSaveState("saving");
    try {
      const r = await patch<{ clip: Clip }>(`/api/clips/${clipId}`, body);
      setData((d) => (d ? { ...d, clip: r.clip } : d));
      setSaveState("saved");
      setSaveErr(null);
    } catch (e) {
      setSaveErr(e);
      setSaveState("idle");
    }
  }, [clipId]);
  const queue = useCallback(
    (body: Record<string, unknown>) => {
      pending.current = { ...pending.current, ...body, ...(body.edit && pending.current.edit ? { edit: { ...(pending.current.edit as object), ...(body.edit as object) } } : {}) };
      setSaveState("saving");
      clearTimeout(timer.current);
      timer.current = setTimeout(flush, 600);
    },
    [flush],
  );
  useEffect(() => () => void flush(), [flush]);

  const setE = (patchE: Partial<ClipEdit>) => {
    setEdit((e) => (e ? { ...e, ...patchE } : e));
    queue({ edit: patchE });
  };
  const setCap = (c: Partial<ClipEdit["captions"]>) => {
    if (!edit) return;
    const captions = { ...edit.captions, ...c };
    setE({ captions });
  };

  const undoRedo = async (which: "undo" | "redo") => {
    await flush();
    const r = await post<{ clip: Clip }>(`/api/clips/${clipId}/${which}`);
    const d = await get<Loaded>(`/api/clips/${clipId}`);
    setData(d);
    setEdit(d.edit);
    applyClip(r.clip, d.edit);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        undoRedo(e.shiftKey ? "redo" : "undo");
      } else if (e.key === " " && video.current) {
        e.preventDefault();
        toggle();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Playback stays inside the clip.
  useEffect(() => {
    const v = video.current;
    if (!v || !sel) return;
    const onTime = () => {
      setTime(v.currentTime);
      if (v.currentTime >= sel.end) {
        v.pause();
        v.currentTime = sel.start;
      }
    };
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    v.addEventListener("timeupdate", onTime);
    v.addEventListener("play", onPlay);
    v.addEventListener("pause", onPause);
    return () => {
      v.removeEventListener("timeupdate", onTime);
      v.removeEventListener("play", onPlay);
      v.removeEventListener("pause", onPause);
    };
  }, [sel]);

  const toggle = () => {
    const v = video.current;
    if (!v || !sel) return;
    if (v.paused) {
      if (v.currentTime < sel.start || v.currentTime >= sel.end) v.currentTime = sel.start;
      void v.play();
    } else v.pause();
  };
  const seek = (s: number) => {
    if (video.current) video.current.currentTime = s;
    setTime(s);
  };

  const setCut = (s: { start: number; end: number }, done: boolean) => {
    setSel(s);
    if (done) queue({ start: Math.round(s.start * 100) / 100, end: Math.round(s.end * 100) / 100 });
  };
  const nudge = (which: "start" | "end", by: number) => {
    if (!sel || !data) return;
    const s = { ...sel, [which]: Math.max(0, Math.min(data.project.duration, sel[which] + by)) };
    if (s.end - s.start < 1) return;
    setCut(s, true);
    seek(which === "start" ? s.start : Math.max(s.start, s.end - 2));
  };

  const checkFrame = async () => {
    if (!sel || !edit) return;
    await flush();
    setFrame({ url: null, busy: true, err: null });
    try {
      // Paused before the first word: show the first caption instead of an empty frame.
      const first = capWords[0];
      const at = first && time < first.s ? first.s + 0.05 : time;
      const blob = await post<Blob>(`/api/clips/${clipId}/frame`, { t: Math.max(0, at - sel.start), edit });
      setFrame({ url: URL.createObjectURL(blob), busy: false, err: null });
    } catch (e) {
      setFrame({ url: null, busy: false, err: e });
    }
  };

  const words = data?.words_around ?? [];
  const capWords = useMemo(() => (sel ? words.filter((w) => w.e > sel.start && w.s < sel.end) : []), [words, sel]);
  const style = STYLE_CSS[edit?.captions.style ?? "viral"]!;
  const perLine = edit?.captions.words_per_line || style.words;
  // Browser caption preview: the export is exact; "Check exact frame" shows a real FFmpeg frame.
  const page = useMemo(() => {
    let idx = capWords.findIndex((w) => w.s <= time && time < w.e + 0.5);
    if (idx < 0 && capWords.length && time < (capWords[0]?.s ?? 0)) idx = 0; // paused before the first word
    if (idx < 0) return null;
    const start = Math.floor(idx / perLine) * perLine;
    return { words: capWords.slice(start, start + perLine), current: idx - start };
  }, [capWords, time, perLine]);

  useEffect(() => {
    const el = frameBox.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setFrameH(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  });

  if (err) return <ErrorPanel error={err} onRetry={load} />;
  if (!data || !edit || !sel) return <Skeleton className="h-[70vh]" />;

  const { clip, project } = data;
  const ratio = ASPECT_RATIO[edit.aspect] ?? 9 / 16;
  const srcRatio = project.width / Math.max(1, project.height);
  const layout = edit.crop.overrides.all ?? "auto";
  const contain = layout === "blur" || ratio >= srcRatio;
  const videoWidthPct = contain ? 100 : (srcRatio / ratio) * 100;
  const shift = contain ? 0 : -((videoWidthPct - 100) / 2) - edit.crop.offset_x * videoWidthPct;
  const view: [number, number] = [Math.max(0, sel.start - 20), Math.min(project.duration, sel.end + 20)];
  const capColor = edit.captions.color || style.color;
  const capHl = edit.captions.highlight || style.hl;
  const capSize = (edit.captions.size || style.size) / 1920;
  const pos = edit.captions.position === "auto" ? (edit.captions.style === "viral" || edit.captions.style === "karaoke" ? "middle" : "low") : edit.captions.position;
  const sentencesIn = sentences.filter((s) => s.e > sel.start && s.s < sel.end);
  const musicLong = sel.end - sel.start > 60 && !!edit.music;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="min-w-0 basis-full truncate text-xl font-bold sm:basis-0 sm:flex-1">{title || `Clip ${clip.rank + 1}`}</h2>
        <ModeBadge mode={clip.mode} />
        <span className="text-xs text-text-2" aria-live="polite">
          {saveState === "saving" ? t.saving : saveState === "saved" ? t.saved : ""}
        </span>
        <Button variant="ghost" icon={<Undo2 className="size-4" />} disabled={!clip.can_undo} onClick={() => undoRedo("undo")} aria-label={t.undo}>
          <span className="hidden sm:inline">{t.undo}</span>
        </Button>
        <Button variant="ghost" icon={<Redo2 className="size-4" />} disabled={!clip.can_redo} onClick={() => undoRedo("redo")} aria-label={t.redo}>
          <span className="hidden sm:inline">{t.redo}</span>
        </Button>
        {onClose && (
          <Button variant="secondary" icon={<X className="size-4" />} onClick={async () => { await flush(); onClose(); }}>
            {t.close}
          </Button>
        )}
      </div>
      {saveErr ? <ErrorPanel error={saveErr} /> : null}

      <div className="grid gap-4 lg:grid-cols-[minmax(260px,380px)_1fr]">
        <div className="space-y-3">
          <div ref={frameBox} className="relative mx-auto w-full max-w-[380px] overflow-hidden rounded-2xl bg-black" style={{ aspectRatio: String(ratio) }}>
            <video
              ref={video}
              src={mediaUrl(`/api/projects/${project.id}/video`)}
              preload="metadata"
              playsInline
              className={cx("absolute top-0 h-full max-w-none", contain && "object-contain")}
              style={{ width: `${videoWidthPct}%`, left: `${shift}%` }}
              onLoadedMetadata={() => seek(sel.start)}
            />
            {edit.captions.enabled && page && clip.mode !== "action" && (
              <div
                aria-hidden
                className="absolute inset-x-[5%] right-[12%] text-center leading-tight"
                style={{
                  top: pos === "high" ? "11%" : undefined,
                  bottom: pos === "low" ? "21%" : pos === "middle" ? "36%" : undefined,
                  fontWeight: edit.captions.weight || style.weight,
                  fontSize: `${Math.max(10, capSize * frameH)}px`,
                  color: capColor,
                  textShadow: "0 0 4px #000, 0 0 4px #000, 2px 2px 0 #000",
                  whiteSpace: "nowrap", // the export never wraps a caption line either
                }}
              >
                <span style={{ background: (edit.captions.bg_opacity >= 0 ? edit.captions.bg_opacity : style.bg) > 0 ? `rgba(0,0,0,${edit.captions.bg_opacity >= 0 ? edit.captions.bg_opacity : style.bg})` : undefined }}>
                  {page.words.map((w, i) => (
                    <span key={i} style={{ color: edit.captions.style === "karaoke" ? (i === page.current ? capHl : capColor) : edit.captions.style === "viral" && /\d|[০-৯]/.test(w.w) ? capHl : capColor }}>
                      {w.w}{" "}
                    </span>
                  ))}
                </span>
              </div>
            )}
            {(edit.overlays ?? []).filter((o) => time - sel.start >= o.start && time - sel.start <= o.end).map((o) => (
              <div key={o.id} aria-hidden className="absolute -translate-x-1/2 -translate-y-1/2 text-center font-extrabold" style={{ left: `${o.x * 100}%`, top: `${o.y * 100}%`, color: o.color, fontSize: `${Math.max(9, (o.size / 1920) * frameH)}px`, textShadow: "0 0 4px #000" }}>
                {o.text}
              </div>
            ))}
          </div>
          <div className="flex items-center justify-center gap-2">
            <Button variant="secondary" onClick={toggle} icon={playing ? <Pause className="size-4" /> : <Play className="size-4" />} aria-label={playing ? "Pause" : "Play"}>
              {playing ? "Pause" : "Play"}
            </Button>
            <span className="tabular text-sm text-text-2">
              {timecode(Math.max(0, time - sel.start), true)} / {timecode(sel.end - sel.start, true)}
            </span>
            <Button variant="ghost" className="whitespace-nowrap" icon={<ImageIcon className="size-4" />} busy={frame.busy} onClick={checkFrame}>
              {t.editor.exactFrame}
            </Button>
          </div>
          <p className="text-center text-xs text-text-2">The preview is approximate. The export, and Check exact frame, use FFmpeg and are exact.</p>
        </div>

        <div className="min-w-0 space-y-4">
          <Card className="space-y-3 p-4">
            <LivingTimeline
              peaks={peaks}
              duration={project.duration}
              view={view}
              playhead={time}
              selection={sel}
              onSelectionChange={setCut}
              onSeek={seek}
              label="Clip timeline. Drag the purple edges to trim."
              height={88}
            />
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-semibold">Start {timecode(sel.start, true)}</span>
              <Button variant="ghost" onClick={() => nudge("start", -1)} aria-label="Start 1 second earlier">−1s</Button>
              <Button variant="ghost" onClick={() => nudge("start", -0.1)} aria-label="Start 0.1 seconds earlier">−0.1</Button>
              <Button variant="ghost" onClick={() => nudge("start", 0.1)} aria-label="Start 0.1 seconds later">+0.1</Button>
              <span className="mx-2 h-4 w-px bg-line" aria-hidden />
              <span className="font-semibold">End {timecode(sel.end, true)}</span>
              <Button variant="ghost" onClick={() => nudge("end", -0.1)} aria-label="End 0.1 seconds earlier">−0.1</Button>
              <Button variant="ghost" onClick={() => nudge("end", 0.1)} aria-label="End 0.1 seconds later">+0.1</Button>
              <Button variant="ghost" onClick={() => nudge("end", 1)} aria-label="End 1 second later">+1s</Button>
              <Button
                variant="ghost"
                icon={<RotateCcw className="size-4" />}
                onClick={async () => {
                  await flush();
                  const r = await post<{ clip: Clip }>(`/api/clips/${clipId}/reset-cut`);
                  applyClip(r.clip);
                }}
              >
                {t.editor.resetCut}
              </Button>
            </div>
          </Card>

          <div role="tablist" aria-label="Editing tools" className="flex flex-wrap gap-1">
            {(["captions", "crop", "text", "audio"] as const).map((k) => (
              <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={cx("min-h-10 rounded-xl px-4 text-sm font-semibold", tab === k ? "bg-surface-2 text-text" : "text-text-2 hover:text-text")}>
                {{ captions: "Captions", crop: "Crop and size", text: "Title and text", audio: "Sound" }[k]}
              </button>
            ))}
          </div>

          <Card className="space-y-5 p-4" role="tabpanel">
            {tab === "captions" && (
              <>
                {clip.mode === "action" ? (
                  <p className="text-sm text-text-2">Action moments have no speech, so they have no captions.</p>
                ) : (
                  <>
                    <Toggle checked={edit.captions.enabled} onChange={(v) => setCap({ enabled: v })} label="Show captions" />
                    <Choices
                      label="Caption style"
                      value={edit.captions.style}
                      onChange={(v) => setCap({ style: v })}
                      options={[
                        { value: "viral", label: "Viral Highlight", recommended: true },
                        { value: "karaoke", label: "Karaoke" },
                        { value: "podcast", label: "Podcast" },
                        { value: "minimal", label: "Minimal" },
                        { value: "professional", label: "Professional" },
                      ]}
                    />
                    <button className="text-sm text-text-2 hover:text-text" onClick={() => setCustomize(!customize)} aria-expanded={customize}>
                      {customize ? "Hide caption settings" : "Customise font, size, colours and position"}
                    </button>
                    {customize && (
                      <div className="grid gap-4 sm:grid-cols-2">
                        <Field label="Font" htmlFor="font">
                          <select id="font" className={inputCls} value={edit.captions.font} onChange={(e) => setCap({ font: e.target.value as ClipEdit["captions"]["font"] })}>
                            <option value="auto">Automatic (Recommended)</option>
                            <option value="inter">Inter</option>
                            <option value="bengali">Noto Sans Bengali</option>
                          </select>
                        </Field>
                        <Field label="Weight" htmlFor="weight">
                          <select id="weight" className={inputCls} value={edit.captions.weight} onChange={(e) => setCap({ weight: Number(e.target.value) })}>
                            <option value={0}>Style default (Recommended)</option>
                            <option value={400}>Regular</option>
                            <option value={600}>Semi bold</option>
                            <option value={800}>Extra bold</option>
                            <option value={900}>Black</option>
                          </select>
                        </Field>
                        <Slider label="Size" value={edit.captions.size || style.size} min={36} max={160} step={2} onChange={(v) => setCap({ size: v })} format={(v) => `${v} px`} />
                        <Slider label="Words per line" value={edit.captions.words_per_line || style.words} min={1} max={10} step={1} onChange={(v) => setCap({ words_per_line: v })} />
                        <Slider label="Background" value={edit.captions.bg_opacity >= 0 ? edit.captions.bg_opacity : style.bg} min={0} max={1} step={0.05} onChange={(v) => setCap({ bg_opacity: v })} format={(v) => `${Math.round(v * 100)}%`} />
                        <Slider label="Animation speed" value={edit.captions.anim_speed} min={0.25} max={3} step={0.25} onChange={(v) => setCap({ anim_speed: v })} format={(v) => `${v}×`} />
                        <label className="flex items-center justify-between gap-2 text-sm font-semibold">
                          Text colour
                          <input type="color" value={capColor} onChange={(e) => setCap({ color: e.target.value.toUpperCase() })} className="h-9 w-14 rounded-lg border border-line bg-surface-2" />
                        </label>
                        <label className="flex items-center justify-between gap-2 text-sm font-semibold">
                          Highlight colour
                          <input type="color" value={capHl} onChange={(e) => setCap({ highlight: e.target.value.toUpperCase() })} className="h-9 w-14 rounded-lg border border-line bg-surface-2" />
                        </label>
                        <div className="sm:col-span-2">
                          <Choices
                            label="Position"
                            value={edit.captions.position}
                            onChange={(v) => setCap({ position: v })}
                            options={[
                              { value: "auto", label: "Automatic", hint: "Moves away from faces", recommended: true },
                              { value: "low", label: "Low" },
                              { value: "middle", label: "Middle" },
                              { value: "high", label: "High" },
                            ]}
                          />
                        </div>
                      </div>
                    )}
                    {sentencesIn.length > 0 && (
                      <div className="space-y-2">
                        <p className="text-sm font-semibold">Caption text</p>
                        <p className="text-xs text-text-2">Fix any word the speech model got wrong. Lines it was unsure about are marked.</p>
                        {sentencesIn.map((s) => (
                          <SentenceEditor
                            key={`${s.i}-${s.text}`}
                            sentence={s}
                            onSave={async (text) => {
                              const r = await put<{ sentences: Sentence[] }>(`/api/projects/${project.id}/transcript/sentences/${s.i}`, { text });
                              setSentences(r.sentences);
                              const d = await get<Loaded>(`/api/clips/${clipId}`);
                              setData(d);
                            }}
                          />
                        ))}
                      </div>
                    )}
                  </>
                )}
              </>
            )}

            {tab === "crop" && (
              <>
                <Choices
                  label="Aspect ratio"
                  value={edit.aspect}
                  onChange={(v) => setE({ aspect: v })}
                  options={[
                    { value: "9:16", label: "9:16 vertical", hint: "Shorts, Reels, TikTok", recommended: true },
                    { value: "1:1", label: "1:1 square" },
                    { value: "16:9", label: "16:9 wide" },
                  ]}
                />
                <Choices
                  label="Layout"
                  value={layout}
                  onChange={(v) => setE({ crop: { ...edit.crop, overrides: v === "auto" ? {} : { all: v } } })}
                  options={[
                    { value: "auto", label: "Automatic", hint: "Picked per scene", recommended: true },
                    { value: "follow", label: "Follow face" },
                    { value: "split", label: "Split screen", hint: "Two people" },
                    { value: "blur", label: "Full frame", hint: "Blurred background" },
                    { value: "centre", label: "Centre crop" },
                  ]}
                />
                <Slider label="Nudge the crop left or right" value={edit.crop.offset_x} min={-0.3} max={0.3} step={0.01} onChange={(v) => setE({ crop: { ...edit.crop, offset_x: v } })} format={(v) => (v === 0 ? "centred" : `${v > 0 ? "right" : "left"} ${Math.round(Math.abs(v) * 100)}%`)} />
                {clip.export?.scenes && clip.export.scenes.length > 0 && (
                  <div className="space-y-1 text-sm">
                    <p className="font-semibold">Layouts in the last export</p>
                    {clip.export.scenes.map((s) => (
                      <p key={s.start} className="tabular text-text-2">
                        {timecode(s.start)} to {timecode(s.end)}: {s.why}
                      </p>
                    ))}
                  </div>
                )}
              </>
            )}

            {tab === "text" && (
              <>
                <Field label="Title" htmlFor="title" hint="Pick one of the suggestions or write your own.">
                  <input
                    id="title"
                    className={inputCls}
                    value={title}
                    maxLength={300}
                    onChange={(e) => {
                      setTitle(e.target.value);
                      queue({ title: e.target.value });
                    }}
                  />
                </Field>
                {clip.title_options.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {clip.title_options.map((o) => (
                      <button key={o} onClick={() => { setTitle(o); queue({ title: o }); }} aria-pressed={o === title} className={cx("rounded-lg border px-2.5 py-1 text-left text-xs", o === title ? "border-primary bg-primary/15" : "border-line text-text-2 hover:text-text")}>
                        {o}
                      </button>
                    ))}
                  </div>
                )}
                {clip.hooks.length > 0 && (
                  <Choices label="Hook line" value={hook} onChange={(v) => { setHook(v); queue({ hook: v }); }} options={clip.hooks.map((h) => ({ value: h, label: h }))} />
                )}
                {(clip.description || clip.hashtags.length > 0) && (
                  <div className="rounded-xl bg-surface-2 p-3 text-sm">
                    {clip.description && <p>{clip.description}</p>}
                    {clip.hashtags.length > 0 && <p className="mt-1 text-primary-text">{clip.hashtags.join(" ")}</p>}
                    <p className="mt-2 text-xs text-text-2">Written only from words said in the clip. Names, numbers and quotes not in the clip were removed.</p>
                  </div>
                )}
                <div className="space-y-3">
                  <p className="text-sm font-semibold">Text on the video</p>
                  {(edit.overlays ?? []).map((o, i) => (
                    <OverlayRow
                      key={o.id}
                      o={o}
                      max={sel.end - sel.start}
                      onChange={(n) => setE({ overlays: edit.overlays.map((x, k) => (k === i ? n : x)) })}
                      onRemove={() => setE({ overlays: edit.overlays.filter((_, k) => k !== i) })}
                    />
                  ))}
                  {(edit.overlays ?? []).length < 10 && (
                    <Button
                      variant="secondary"
                      icon={<Plus className="size-4" />}
                      onClick={() => setE({ overlays: [...(edit.overlays ?? []), { id: Math.random().toString(36).slice(2), text: hook || title || "Your text", start: 0, end: Math.min(3, sel.end - sel.start), x: 0.5, y: 0.14, size: 72, color: "#FFFFFF" }] })}
                    >
                      Add text
                    </Button>
                  )}
                </div>
                <div className="rounded-xl border border-line p-3">
                  <p className="mb-2 text-sm font-semibold">{t.project.why}</p>
                  <ScoreBreakdown clip={clip} />
                </div>
              </>
            )}

            {tab === "audio" && (
              <>
                <Slider label="Voice volume" value={edit.voice_volume} min={0} max={2} step={0.05} onChange={(v) => setE({ voice_volume: v })} format={(v) => `${Math.round(v * 100)}%`} />
                {edit.music ? (
                  <div className="space-y-3 rounded-xl bg-surface-2 p-3">
                    <p className="flex items-center gap-2 text-sm font-semibold">
                      <Music className="size-4" aria-hidden /> {edit.music.name ?? "Music"}
                    </p>
                    <Slider label="Music volume" value={edit.music.volume} min={0} max={2} step={0.05} onChange={(v) => setE({ music: { ...edit.music!, volume: v } })} format={(v) => `${Math.round(v * 100)}%`} />
                    <Button variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => setE({ music: null })}>
                      Remove music
                    </Button>
                  </div>
                ) : (
                  <label className="flex cursor-pointer flex-col gap-2 rounded-xl border border-dashed border-line p-4 text-sm">
                    <span className="font-semibold">Add music</span>
                    <span className="text-text-2">MP3, WAV, M4A, AAC, OGG, FLAC or OPUS. Use music you have the rights to.</span>
                    <input
                      type="file"
                      accept=".mp3,.wav,.m4a,.aac,.ogg,.flac,.opus,audio/*"
                      disabled={musicBusy}
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        if (!f) return;
                        setMusicBusy(true);
                        setMusicErr(null);
                        try {
                          const r = (await uploadFile(`/api/projects/${project.id}/music`, f, () => undefined).promise) as { file_id: string; name: string };
                          setE({ music: { file_id: r.file_id, volume: 0.3, name: r.name } });
                        } catch (er) {
                          setMusicErr(er);
                        } finally {
                          setMusicBusy(false);
                        }
                      }}
                    />
                  </label>
                )}
                {musicErr ? <ErrorPanel error={musicErr} /> : null}
              </>
            )}
          </Card>

          <Card className="space-y-4 p-4">
            <Choices
              label="Quality"
              value={edit.quality}
              onChange={(v) => setE({ quality: v })}
              options={[
                { value: "high", label: "High", hint: "Good size and speed", recommended: true },
                { value: "standard", label: "Standard", hint: "Fastest, smaller file" },
                { value: "maximum", label: "Maximum", hint: "Slowest, biggest file" },
              ]}
            />
            <Choices
              label="Frame rate"
              value={String(edit.fps)}
              onChange={(v) => setE({ fps: v === "source" ? "source" : (Number(v) as 24 | 30 | 60) })}
              options={[
                { value: "source", label: "Same as the video", recommended: true },
                { value: "30", label: "30 fps" },
                { value: "24", label: "24 fps" },
                { value: "60", label: "60 fps" },
              ]}
            />
            <Toggle checked={edit.srt} onChange={(v) => setE({ srt: v })} label="Also save an SRT subtitle file" hint="Some platforms let you upload captions separately." />
            {musicLong && <p className="rounded-xl bg-live/10 p-3 text-sm">This clip is over 60 seconds and has added music. YouTube blocks Shorts longer than one minute that have an active Content ID claim.</p>}
            <ExportPanel clip={clip} onDone={() => load()} />
          </Card>
        </div>
      </div>

      <Modal open={!!frame.url || !!frame.err} onClose={() => setFrame({ url: null, busy: false, err: null })} title="Exact frame from FFmpeg">
        {frame.err ? (
          <ErrorPanel error={frame.err} />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          frame.url && <img src={frame.url} alt="The frame exactly as it will be exported" className="max-h-[70vh] w-full rounded-xl object-contain" />
        )}
      </Modal>
    </div>
  );
}

function SentenceEditor({ sentence, onSave }: { sentence: Sentence; onSave: (text: string) => Promise<void> }) {
  const [text, setText] = useState(sentence.text);
  const [busy, setBusy] = useState(false);
  const changed = text.trim() !== sentence.text;
  return (
    <div className={cx("flex gap-2 rounded-xl border p-2", sentence.low_confidence ? "border-live/50" : "border-line")}>
      <span className="tabular mt-2 w-12 shrink-0 text-xs text-text-2">{timecode(sentence.s)}</span>
      <textarea aria-label={`Sentence at ${timecode(sentence.s)}`} value={text} onChange={(e) => setText(e.target.value)} rows={Math.max(1, Math.ceil(text.length / 60))} className="min-h-9 flex-1 resize-y rounded-lg bg-transparent p-1 text-sm" />
      {sentence.low_confidence && !changed && <span className="mt-2 shrink-0 text-xs text-live-text">unsure</span>}
      {changed && (
        <Button busy={busy} onClick={async () => { setBusy(true); try { await onSave(text.trim()); } finally { setBusy(false); } }}>
          {t.save}
        </Button>
      )}
    </div>
  );
}

function OverlayRow({ o, max, onChange, onRemove }: { o: Overlay; max: number; onChange: (o: Overlay) => void; onRemove: () => void }) {
  return (
    <div className="grid gap-2 rounded-xl bg-surface-2 p-3 sm:grid-cols-[1fr_auto]">
      <input aria-label="Overlay text" className={inputCls} value={o.text} maxLength={200} onChange={(e) => onChange({ ...o, text: e.target.value })} />
      <Button variant="ghost" icon={<Trash2 className="size-4" />} onClick={onRemove} aria-label="Remove this text">
        Remove
      </Button>
      <div className="flex flex-wrap items-center gap-3 text-xs text-text-2 sm:col-span-2">
        <label className="flex items-center gap-1">
          From
          <input type="number" min={0} max={max} step={0.5} value={o.start} onChange={(e) => onChange({ ...o, start: Math.max(0, Number(e.target.value)) })} className="w-16 rounded-lg border border-line bg-surface px-2 py-1 text-text" />s
        </label>
        <label className="flex items-center gap-1">
          to
          <input type="number" min={0} max={max} step={0.5} value={o.end} onChange={(e) => onChange({ ...o, end: Math.min(max, Number(e.target.value)) })} className="w-16 rounded-lg border border-line bg-surface px-2 py-1 text-text" />s
        </label>
        <label className="flex items-center gap-1">
          Place
          <select value={o.y < 0.3 ? "top" : o.y > 0.6 ? "bottom" : "middle"} onChange={(e) => onChange({ ...o, y: { top: 0.14, middle: 0.45, bottom: 0.72 }[e.target.value as "top"] ?? 0.14 })} className="rounded-lg border border-line bg-surface px-2 py-1 text-text">
            <option value="top">Top</option>
            <option value="middle">Middle</option>
            <option value="bottom">Bottom</option>
          </select>
        </label>
        <label className="flex items-center gap-1">
          Size
          <input type="number" min={24} max={200} step={4} value={o.size} onChange={(e) => onChange({ ...o, size: Number(e.target.value) })} className="w-16 rounded-lg border border-line bg-surface px-2 py-1 text-text" />
        </label>
        <input type="color" aria-label="Overlay colour" value={o.color} onChange={(e) => onChange({ ...o, color: e.target.value.toUpperCase() })} className="h-8 w-10 rounded" />
      </div>
    </div>
  );
}
