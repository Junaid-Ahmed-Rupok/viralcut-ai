"use client";

import { Check, Loader2, ScrollText, X } from "lucide-react";
import { useState } from "react";
import { post, type Job } from "@/lib/api";
import { cx, duration } from "@/lib/format";
import { t } from "@/lib/strings";
import { Button, ErrorPanel, Meter } from "./ui";

/** A real step tracker: it counts only finished steps, including the import. */
export function StepTracker({ stages, done, current, failed }: { stages: string[]; done: string[]; current?: string; failed?: boolean }) {
  return (
    <ol className="flex flex-wrap items-center gap-x-1 gap-y-2" aria-label={`${done.length} of ${stages.length} steps done`}>
      {stages.map((s, i) => {
        const isDone = done.includes(s);
        const isNow = !isDone && s === current;
        return (
          <li key={s} className="flex items-center gap-1">
            <span
              className={cx(
                "flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold",
                isDone && "bg-success/15 text-success",
                isNow && !failed && "bg-live/15 text-live-text",
                isNow && failed && "bg-danger-bg text-danger",
                !isDone && !isNow && "bg-surface-2 text-text-2",
              )}
            >
              {isDone ? <Check className="size-3.5" aria-hidden /> : isNow && !failed ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : isNow ? <X className="size-3.5" aria-hidden /> : null}
              {t.stages[s] ?? s}
              <span className="sr-only">{isDone ? " (done)" : isNow ? " (in progress)" : " (not started)"}</span>
            </span>
            {i < stages.length - 1 && <span className="h-px w-3 bg-line" aria-hidden />}
          </li>
        );
      })}
    </ol>
  );
}

export function JobProgress({ job, stages, compact }: { job: Job; stages?: string[]; compact?: boolean }) {
  const [showLog, setShowLog] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const all = stages ?? job.stages ?? [];
  const active = job.status === "running" || job.status === "queued";
  return (
    <div className="space-y-3">
      {all.length > 1 && <StepTracker stages={all} done={job.stages_done ?? []} current={job.stage} failed={job.status === "error"} />}
      {active && (
        <>
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <p className="text-text" aria-live="polite">
              {job.status === "queued" ? "Waiting for the job before it to finish" : job.message || "Working"}
            </p>
            <p className="tabular shrink-0 text-text-2">
              {job.percent > 0 && `${Math.round(job.percent)}%`}
              {job.eta_seconds ? ` · about ${duration(job.eta_seconds)} left` : ""}
            </p>
          </div>
          <Meter value={job.percent} label={`${t.stages[job.stage] ?? job.stage} progress`} />
        </>
      )}
      {job.status === "error" && job.error && <ErrorPanel error={job.error} />}
      {job.status === "cancelled" && <p className="text-sm text-text-2">Cancelled. Finished work was kept.</p>}
      {!compact && (
        <div className="flex flex-wrap gap-2">
          {active && (
            <Button
              variant="ghost"
              busy={cancelling}
              onClick={async () => {
                setCancelling(true);
                await post(`/api/jobs/${job.id}/cancel`).catch(() => undefined);
                setCancelling(false);
              }}
            >
              {t.cancel}
            </Button>
          )}
          {job.log && job.log.length > 0 && (
            <Button variant="ghost" icon={<ScrollText className="size-4" />} onClick={() => setShowLog(!showLog)} aria-expanded={showLog}>
              {showLog ? "Hide log" : "Show log"}
            </Button>
          )}
        </div>
      )}
      {showLog && job.log && (
        <ol className="max-h-56 overflow-auto rounded-xl bg-bg p-3 text-xs text-text-2">
          {job.log.map((l, i) => (
            <li key={i} className="tabular">
              <span className="text-text-2/70">{new Date(l.t * 1000).toLocaleTimeString()}</span> {l.m}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
