"use client";

import { ChevronDown, Download, FileText, Pencil, Play, RefreshCw, Trash2 } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useState } from "react";
import { mediaUrl, patch, post, type Clip, type Job } from "@/lib/api";
import { cx, timecode } from "@/lib/format";
import { useJob, useLive } from "@/lib/live";
import { t } from "@/lib/strings";
import { JobProgress } from "./JobProgress";
import { Badge, Button, ErrorPanel } from "./ui";

export function ModeBadge({ mode }: { mode: Clip["mode"] }) {
  if (mode === "ai") return <Badge tone="primary">{t.project.aiMode}</Badge>;
  if (mode === "action") return <Badge tone="live">{t.project.actionMode}</Badge>;
  return <Badge>{t.project.basicMode}</Badge>;
}

export function ScoreBreakdown({ clip }: { clip: Clip }) {
  return (
    <div className="space-y-2">
      <ul className="space-y-1.5">
        {clip.score_items.map((it) => (
          <li key={it.key} className="text-sm">
            <div className="flex items-baseline justify-between gap-2">
              <span className="font-medium">{it.label}</span>
              <span className="tabular text-text-2">
                {it.points} of {it.weight}
              </span>
            </div>
            <div className="mt-1 h-1 w-full rounded-full bg-surface-2" aria-hidden>
              <div className="h-1 rounded-full bg-primary" style={{ width: `${(100 * it.rating) / 5}%` }} />
            </div>
            {it.reason && <p className="mt-0.5 text-xs text-text-2">{it.reason}</p>}
          </li>
        ))}
      </ul>
      <p className="text-xs text-text-2">{t.project.scoreNote}</p>
    </div>
  );
}

export function ExportPanel({ clip, onDone }: { clip: Clip; onDone?: () => void }) {
  const { track } = useLive();
  const [jobId, setJobId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [err, setErr] = useState<unknown>(null);
  const job = useJob(jobId);
  const running = job && (job.status === "running" || job.status === "queued");
  const exp = (job?.status === "done" ? ((job.result?.export as Clip["export"]) ?? clip.export) : clip.export) ?? null;

  const go = async () => {
    setErr(null);
    try {
      const r = await post<{ job_id: string }>(`/api/clips/${clip.id}/export`, { filename: name });
      setJobId(r.job_id);
      track({ id: r.job_id, kind: "render", project_id: clip.project_id, clip_id: clip.id, status: "queued", stage: "", stages: ["track", "captions", "render", "check"], stages_done: [], percent: 0, message: "", eta_seconds: null });
    } catch (e) {
      setErr(e);
    }
  };
  useEffect(() => {
    if (job?.status === "done") onDone?.();
  }, [job?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="space-y-3">
      {!running && (
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex min-w-48 flex-1 flex-col gap-1 text-xs text-text-2">
            File name
            <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder={clip.title || "clip"} className="min-h-10 rounded-xl border border-line bg-surface-2 px-3 text-sm text-text" />
          </label>
          <Button variant="primary" icon={<Download className="size-4" />} onClick={go}>
            {exp ? "Export again" : t.editor.export}
          </Button>
        </div>
      )}
      {job && job.status !== "done" && <JobProgress job={job as Job} stages={["track", "captions", "render", "check"]} />}
      {err ? <ErrorPanel error={err} /> : null}
      {exp && !running && (
        <div className="space-y-2 rounded-xl bg-surface-2 p-3 text-sm">
          <p className="tabular text-text-2">
            Checked: {exp.check.width}×{exp.check.height}, {exp.check.duration.toFixed(1)} s, H.264 video
            {exp.check.audio_codec ? " with AAC sound" : ", no sound"}, {(exp.check.size_bytes / 2 ** 20).toFixed(1)} MB
          </p>
          <div className="flex flex-wrap gap-2">
            {exp.files.map((f) => (
              <a key={f} href={mediaUrl(`/api/clips/${clip.id}/files/${encodeURIComponent(f)}`)} download className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2 font-semibold hover:brightness-110">
                {f.endsWith(".srt") ? <FileText className="size-4" aria-hidden /> : <Download className="size-4" aria-hidden />}
                {f}
              </a>
            ))}
          </div>
          {exp.warnings.map((w) => (
            <p key={w} className="text-xs text-text-2">
              {w}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

export function ClipCard({
  clip,
  active,
  onPreview,
  onEdit,
  onDelete,
  onChanged,
}: {
  clip: Clip;
  active: boolean;
  onPreview: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onChanged: (c: Clip) => void;
}) {
  const [why, setWhy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [regenId, setRegenId] = useState<string | null>(null);
  const regen = useJob(regenId);
  const pickTitle = async (title: string) => {
    const r = await patch<{ clip: Clip }>(`/api/clips/${clip.id}`, { title });
    onChanged(r.clip);
  };
  return (
    <motion.article layoutId={`clip-${clip.id}`} transition={{ duration: 0.3 }} className={cx("rounded-[var(--radius-card)] border bg-surface p-4", active ? "border-primary" : "border-line")} aria-label={clip.title || "Clip"}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="font-semibold leading-snug">{clip.title || `Clip ${clip.rank + 1}`}</h3>
          <p className="tabular mt-0.5 text-xs text-text-2">
            {timecode(clip.start)} to {timecode(clip.end)} · {Math.round(clip.duration)} s{clip.category ? ` · ${clip.category.replace("_", " and ")}` : ""}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <ModeBadge mode={clip.mode} />
          <span className="tabular rounded-xl bg-primary/15 px-2.5 py-1 text-sm font-bold text-primary-text" title="Clip score out of 100">
            {Math.round(clip.score)}
          </span>
        </div>
      </div>

      {clip.text && <p className="mt-3 line-clamp-3 text-sm text-text-2">{clip.text}</p>}

      {clip.title_options.length > 1 && (
        <div className="mt-3">
          <p className="mb-1.5 text-xs font-semibold text-text-2">{t.project.pickTitle}</p>
          <div className="flex flex-wrap gap-1.5">
            {clip.title_options.slice(0, 4).map((o) => (
              <button key={o} onClick={() => pickTitle(o)} aria-pressed={o === clip.title} className={cx("rounded-lg border px-2.5 py-1 text-left text-xs", o === clip.title ? "border-primary bg-primary/15 text-text" : "border-line text-text-2 hover:text-text")}>
                {o}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="secondary" icon={<Play className="size-4" />} onClick={onPreview}>
          Preview
        </Button>
        <Button variant="primary" icon={<Pencil className="size-4" />} onClick={onEdit}>
          Edit
        </Button>
        <Button variant="secondary" icon={<Download className="size-4" />} onClick={() => setExporting(!exporting)} aria-expanded={exporting}>
          Export
        </Button>
        <Button variant="ghost" icon={<ChevronDown className={cx("size-4 transition-transform", why && "rotate-180")} />} onClick={() => setWhy(!why)} aria-expanded={why}>
          {t.project.why}
        </Button>
        {clip.mode !== "action" && (
          <Button
            variant="ghost"
            icon={<RefreshCw className="size-4" />}
            busy={!!regen && (regen.status === "running" || regen.status === "queued")}
            onClick={async () => {
              const r = await post<{ job_id: string }>(`/api/clips/${clip.id}/regenerate`);
              setRegenId(r.job_id);
            }}
          >
            Regenerate
          </Button>
        )}
        <Button variant="ghost" icon={<Trash2 className="size-4" />} onClick={onDelete} aria-label={`Delete ${clip.title}`}>
          Delete
        </Button>
      </div>
      {regen?.status === "error" && regen.error && (
        <div className="mt-3">
          <ErrorPanel error={regen.error} />
        </div>
      )}
      {why && (
        <div className="mt-4 rounded-xl border border-line p-3">
          {clip.reason && <p className="mb-3 text-sm">{clip.reason}</p>}
          <ScoreBreakdown clip={clip} />
        </div>
      )}
      {exporting && (
        <div className="mt-4 rounded-xl border border-line p-3">
          <ExportPanel clip={clip} />
        </div>
      )}
    </motion.article>
  );
}
