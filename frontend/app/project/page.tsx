"use client";

import { Clapperboard, Download, FileText, Plus, Sparkles } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { ClipCard } from "@/components/ClipParts";
import { Editor } from "@/components/Editor";
import { JobProgress } from "@/components/JobProgress";
import { LivingTimeline, type Highlight } from "@/components/LivingTimeline";
import { Page } from "@/components/Shell";
import { Button, Card, EmptyState, ErrorPanel, Skeleton, Toast } from "@/components/ui";
import { del, get, mediaUrl, post, type Clip, type Job, type Project, type Sentence } from "@/lib/api";
import { cx, timecode } from "@/lib/format";
import { useJob, useLiveEvents } from "@/lib/live";
import { t } from "@/lib/strings";

const ANALYZE = ["import", "audio", "transcript", "find_moments", "score"];

function ProjectInner() {
  const params = useSearchParams();
  const id = params.get("id") ?? "";
  const [project, setProject] = useState<Project | null>(null);
  const [clips, setClips] = useState<Clip[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [peaks, setPeaks] = useState<number[]>([]);
  const [jobId, setJobId] = useState<string | null>(params.get("job"));
  const job = useJob(jobId);
  const [filled, setFilled] = useState<number | undefined>(undefined);
  const [liveHl, setLiveHl] = useState<Highlight[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [toast, setToast] = useState<{ msg: string; undo?: string } | null>(null);
  const [tab, setTab] = useState<"clips" | "transcript">("clips");
  const [extraJob, setExtraJob] = useState<string | null>(null);
  const extra = useJob(extraJob);
  const [sentences, setSentences] = useState<Sentence[] | null>(null);
  const [exportingAll, setExportingAll] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const stopAt = useRef<number | null>(null);
  const [time, setTime] = useState(0);

  const load = useCallback(async () => {
    try {
      const [p, c] = await Promise.all([get<{ project: Project; jobs: Job[] }>(`/api/projects/${id}`), get<{ clips: Clip[] }>(`/api/projects/${id}/clips`)]);
      setProject(p.project);
      setClips(c.clips);
      const running = p.jobs.find((j) => j.kind === "analyze" && (j.status === "running" || j.status === "queued"));
      if (running) setJobId(running.id);
      else if (!jobId) {
        const last = p.jobs.find((j) => j.kind === "analyze");
        if (last && last.status === "error") setJobId(last.id);
      }
    } catch (e) {
      setErr(e);
    }
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!id) return;
    load();
    get<{ peaks: number[] }>(`/api/projects/${id}/waveform`).then((w) => setPeaks(w.peaks), () => undefined);
  }, [id, load]);

  useLiveEvents((e) => {
    const pid = e.project_id ?? (e.job as Job | undefined)?.project_id;
    if (pid !== id) return;
    if (e.type === "job_event" && e.event === "transcribed") setFilled(Number(e.until));
    if (e.type === "job_event" && e.event === "highlight") setLiveHl((h) => [...h, { start: Number(e.start), end: Number(e.end), score: Number(e.score) }]);
    if (e.type === "job_event" && e.event === "waveform") get<{ peaks: number[] }>(`/api/projects/${id}/waveform`).then((w) => setPeaks(w.peaks));
    const j = e.job as Job | undefined;
    if (e.type === "job" && j && j.status !== "running" && j.status !== "queued") {
      load();
      if (j.kind === "analyze") setLiveHl([]);
    }
  });

  useEffect(() => {
    if (tab === "transcript" && project?.has_transcript && !sentences)
      get<{ sentences: Sentence[] }>(`/api/projects/${id}/transcript`).then((r) => setSentences(r.sentences), setErr);
  }, [tab, project?.has_transcript, sentences, id]);

  const analysing = job && (job.status === "running" || job.status === "queued");
  const stageDone = job?.stages_done ?? [];
  const fillT = analysing ? (stageDone.includes("transcript") ? undefined : (filled ?? 0)) : undefined;
  const highlights: Highlight[] = analysing ? liveHl : (clips ?? []).map((c) => ({ start: c.start, end: c.end, score: c.score, id: c.id, active: c.id === active }));

  const preview = (c: Clip) => {
    setActive(c.id);
    const v = video.current;
    if (!v) return;
    v.currentTime = c.start;
    stopAt.current = c.end;
    void v.play();
    v.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };

  const remove = async (c: Clip) => {
    await del(`/api/clips/${c.id}`);
    setClips((cs) => (cs ?? []).filter((x) => x.id !== c.id));
    setToast({ msg: t.project.deleted, undo: c.id });
  };
  const restore = async (cid: string) => {
    await post(`/api/clips/${cid}/restore`);
    setToast(null);
    load();
  };

  const exportAll = async () => {
    setExportingAll(true);
    for (const c of clips ?? []) await post(`/api/clips/${c.id}/export`, {}).catch(() => undefined);
    setExportingAll(false);
    setToast({ msg: `Queued ${clips?.length ?? 0} exports. They run one at a time.` });
  };
  const zip = async () => {
    const r = await post<{ job_id: string }>(`/api/projects/${id}/zip`);
    setExtraJob(r.job_id);
  };
  useEffect(() => {
    if (extra?.kind === "zip" && extra.status === "done") window.location.href = mediaUrl(`/api/projects/${id}/zip`);
  }, [extra?.status, extra?.kind, id]);

  if (!id) return <Page title="Project"><EmptyState icon={<Clapperboard className="size-6" />} title="No project chosen"><Link href="/projects/" className="text-primary-text underline">Open My projects</Link></EmptyState></Page>;
  if (err) return <Page title="Project"><ErrorPanel error={err} onRetry={() => { setErr(null); load(); }} /></Page>;
  if (!project || !clips) return <Page title="Project"><Skeleton className="h-64" /></Page>;

  const exported = clips.filter((c) => c.export).length;
  const notStarted = project.status === "imported" && !analysing;

  return (
    <Page
      title={project.name}
      wide
      actions={
        clips.length > 0 && !analysing ? (
          <>
            <Button variant="secondary" icon={<Download className="size-4" />} busy={exportingAll} onClick={exportAll}>
              {t.project.exportAll}
            </Button>
            <Button variant="secondary" icon={<Download className="size-4" />} disabled={!exported} onClick={zip} title={exported ? undefined : "Export a clip first"}>
              {t.project.zip}
            </Button>
          </>
        ) : undefined
      }
    >
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <div className="space-y-4 lg:sticky lg:top-6 lg:self-start">
          <Card className="overflow-hidden">
            <video
              ref={video}
              src={mediaUrl(`/api/projects/${id}/video`)}
              controls
              preload="metadata"
              className="aspect-video w-full bg-black"
              onTimeUpdate={(e) => {
                const v = e.currentTarget;
                setTime(v.currentTime);
                if (stopAt.current !== null && v.currentTime >= stopAt.current) {
                  v.pause();
                  stopAt.current = null;
                }
              }}
            />
            <div className="p-3">
              <LivingTimeline
                peaks={peaks}
                duration={project.duration}
                filled={fillT}
                live={!!analysing}
                highlights={highlights}
                playhead={time}
                onSeek={(s) => {
                  stopAt.current = null;
                  if (video.current) video.current.currentTime = s;
                  setTime(s);
                }}
                onHighlightClick={(h) => {
                  const c = clips.find((x) => x.id === h.id);
                  if (c) preview(c);
                }}
                label="Video timeline with highlights"
              />
            </div>
          </Card>
          {project.notes.length > 0 && (
            <div className="space-y-1 rounded-2xl border border-line bg-surface p-4 text-sm text-text-2">
              {project.notes.map((n) => (
                <p key={n}>{n}</p>
              ))}
            </div>
          )}
          {project.youtube?.title && (
            <p className="text-xs text-text-2">
              Linked to YouTube video “{project.youtube.title}” by {project.youtube.channel}.
            </p>
          )}
        </div>

        <div className="min-w-0 space-y-4">
          {(analysing || job?.status === "error") && job && (
            <Card className="space-y-3 p-4">
              <p className="font-semibold">{analysing ? t.project.analysing : "Analysis stopped"}</p>
              <JobProgress job={job} stages={ANALYZE} />
              {job.status === "error" && job.error?.actions?.some((a) => a.id === "analyze_action") && (
                <Button
                  variant="secondary"
                  onClick={async () => {
                    const r = await post<{ job_id: string }>(`/api/projects/${id}/analyze`, { ...project.options, mode: "action" });
                    setJobId(r.job_id);
                  }}
                >
                  Analyse without speech
                </Button>
              )}
              {job.status === "error" && job.error?.actions?.some((a) => a.id === "open_settings") && (
                <Link href="/settings/" className="ml-2 text-sm font-semibold text-primary-text underline">
                  Open Settings
                </Link>
              )}
            </Card>
          )}

          {notStarted && (
            <Card className="p-4">
              <p className="mb-3 text-sm">This video is imported but not analysed yet.</p>
              <Button
                variant="primary"
                icon={<Sparkles className="size-4" />}
                onClick={async () => {
                  const r = await post<{ job_id: string }>(`/api/projects/${id}/analyze`, { length: "auto" });
                  setJobId(r.job_id);
                }}
              >
                {t.create.start}
              </Button>
            </Card>
          )}

          {!analysing && (
            <>
              <div role="tablist" aria-label="Project views" className="flex gap-1">
                {(["clips", "transcript"] as const).map((k) => (
                  <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={cx("min-h-10 rounded-xl px-4 text-sm font-semibold", tab === k ? "bg-surface-2" : "text-text-2 hover:text-text")}>
                    {k === "clips" ? `${t.project.clips} (${clips.length})` : t.project.transcript}
                  </button>
                ))}
              </div>
              {tab === "clips" && (
                <div className="space-y-3">
                  {clips.length === 0 && !notStarted && <EmptyState icon={<Clapperboard className="size-6" />} title={t.project.noClips} />}
                  {clips.map((c) => (
                    <ClipCard
                      key={c.id}
                      clip={c}
                      active={c.id === active}
                      onPreview={() => preview(c)}
                      onEdit={() => setEditing(c.id)}
                      onDelete={() => remove(c)}
                      onChanged={(n) => setClips((cs) => (cs ?? []).map((x) => (x.id === n.id ? n : x)))}
                    />
                  ))}
                  {project.status === "ready" && (
                    <div className="space-y-2">
                      <Button
                        variant="secondary"
                        icon={<Plus className="size-4" />}
                        busy={!!extra && extra.kind === "more_clips" && (extra.status === "running" || extra.status === "queued")}
                        onClick={async () => {
                          const r = await post<{ job_id: string }>(`/api/projects/${id}/more-clips?count=5`);
                          setExtraJob(r.job_id);
                        }}
                      >
                        {t.project.moreClips}
                      </Button>
                      {extra?.kind === "more_clips" && extra.status === "done" && <p className="text-sm text-text-2">{String(extra.result?.message ?? "")}</p>}
                      {extra?.status === "error" && extra.error && <ErrorPanel error={extra.error} />}
                    </div>
                  )}
                </div>
              )}
              {tab === "transcript" && (
                <Card className="p-4">
                  {!project.has_transcript ? (
                    <p className="text-sm text-text-2">There is no transcript for this video.</p>
                  ) : !sentences ? (
                    <Skeleton className="h-40" />
                  ) : (
                    <div className="space-y-1">
                      <p className="mb-3 flex items-center gap-2 text-xs text-text-2">
                        <FileText className="size-4" aria-hidden />
                        Language: {project.language || "unknown"}. Lines the speech model was unsure about are marked in blue. Fix words in the editor's Captions tab.
                        {project.language === "bn" && " Bangla accuracy is lower than English with the small model, so check names and numbers."}
                      </p>
                      {sentences.map((s) => (
                        <button
                          key={s.i}
                          onClick={() => {
                            if (video.current) video.current.currentTime = s.s;
                          }}
                          className={cx("block w-full rounded-lg px-2 py-1 text-left text-sm hover:bg-surface-2", s.low_confidence && "border-l-2 border-live")}
                        >
                          <span className="tabular mr-2 text-xs text-text-2">{timecode(s.s)}</span>
                          {s.text}
                        </button>
                      ))}
                    </div>
                  )}
                </Card>
              )}
            </>
          )}
        </div>
      </div>

      <AnimatePresence>
        {editing && (
          <motion.div className="fixed inset-0 z-40 overflow-y-auto bg-bg/95 p-3 md:p-6" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }}>
            <motion.div layoutId={`clip-${editing}`} transition={{ duration: 0.35 }} className="mx-auto max-w-[1400px] rounded-[var(--radius-card)] border border-line bg-surface p-4">
              <Editor
                clipId={editing}
                onClose={() => {
                  setEditing(null);
                  load();
                }}
              />
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
      <Toast message={toast?.msg ?? null} action={toast?.undo ? t.project.restore : undefined} onAction={() => toast?.undo && restore(toast.undo)} onClose={() => setToast(null)} />
    </Page>
  );
}

export default function ProjectPage() {
  return (
    <Suspense>
      <ProjectInner />
    </Suspense>
  );
}
