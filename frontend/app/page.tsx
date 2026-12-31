"use client";

import { Film, HardDrive, Scissors, Wrench } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Dropzone, setPendingFile } from "@/components/Dropzone";
import { JobProgress } from "@/components/JobProgress";
import { ProjectRow } from "@/components/ProjectRow";
import { Page } from "@/components/Shell";
import { Card, EmptyState, ErrorPanel, Skeleton } from "@/components/ui";
import { get, type Job, type Project } from "@/lib/api";
import { useLive, useLiveEvents } from "@/lib/live";
import { kindLabel, t } from "@/lib/strings";

interface Dash {
  recent: Project[];
  jobs: Job[];
  stats: { videos_processed: number; clips_made: number; projects: number };
  disk: { free_gb: number; total_gb: number };
}

interface Check {
  checks: { id: string; ok: boolean; required: boolean }[];
  models: { speech: { id: string; installed: boolean }[] };
}

export default function Dashboard() {
  const router = useRouter();
  const [data, setData] = useState<Dash | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [setupNeeded, setSetupNeeded] = useState(false);
  const { jobs } = useLive();

  const load = useCallback(() => {
    get<Dash>("/api/dashboard").then(setData, setErr);
  }, []);
  useEffect(() => {
    load();
    get<Check>("/api/system/check")
      .then((c) => setSetupNeeded(c.checks.some((x) => x.required && !x.ok) || !c.models.speech.some((m) => m.installed)))
      .catch(() => undefined);
  }, [load]);
  useLiveEvents((e) => {
    if (e.type === "job" && (e.job as Job | undefined)?.status !== "running") load();
  });

  const active = Object.values(jobs).filter((j) => j.status === "running" || j.status === "queued");
  const shownJobs = active.length ? active : (data?.jobs ?? []);

  return (
    <Page title={t.nav.dashboard}>
      {setupNeeded && (
        <Link href="/setup/" className="mb-4 flex items-center gap-3 rounded-2xl border border-live/40 bg-live/10 px-4 py-3 text-sm">
          <Wrench className="size-4 text-live-text" aria-hidden />
          <span className="flex-1">{t.dashboard.setup}</span>
          <span className="font-semibold text-live-text">{t.dashboard.setupLink}</span>
        </Link>
      )}
      <Dropzone
        big
        onFile={(f) => {
          setPendingFile(f);
          router.push("/create/");
        }}
      />

      {err ? (
        <div className="mt-6">
          <ErrorPanel error={err} onRetry={load} />
        </div>
      ) : (
        <>
          <section aria-label="Totals" className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
            {[
              { icon: Film, label: t.dashboard.stats.videos, value: data?.stats.videos_processed },
              { icon: Scissors, label: t.dashboard.stats.clips, value: data?.stats.clips_made },
              { icon: HardDrive, label: t.dashboard.stats.disk, value: data ? `${data.disk.free_gb} GB` : undefined },
            ].map(({ icon: Icon, label, value }) => (
              <Card key={label} className="flex items-center gap-3 p-4">
                <Icon className="size-5 text-text-2" aria-hidden />
                <div>
                  <p className="text-xs text-text-2">{label}</p>
                  {value === undefined ? <Skeleton className="mt-1 h-6 w-12" /> : <p className="tabular text-xl font-bold">{value}</p>}
                </div>
              </Card>
            ))}
          </section>

          <section className="mt-6" aria-labelledby="queue-h">
            <h2 id="queue-h" className="mb-2 text-sm font-semibold text-text-2">
              {t.dashboard.queue}
            </h2>
            {shownJobs.length === 0 ? (
              <p className="text-sm text-text-2">{t.dashboard.idle}</p>
            ) : (
              <div className="space-y-3">
                {shownJobs.map((j) => (
                  <Card key={j.id} className="p-4">
                    <p className="mb-2 text-sm font-semibold">
                      {j.project_id ? (
                        <Link className="hover:underline" href={`/project/?id=${j.project_id}`}>
                          {kindLabel(j.kind)}
                        </Link>
                      ) : (
                        kindLabel(j.kind)
                      )}
                    </p>
                    <JobProgress job={j} compact />
                  </Card>
                ))}
              </div>
            )}
          </section>

          <section className="mt-6" aria-labelledby="recent-h">
            <h2 id="recent-h" className="mb-2 text-sm font-semibold text-text-2">
              {t.dashboard.recent}
            </h2>
            {!data ? (
              <div className="space-y-2">
                <Skeleton className="h-16" />
                <Skeleton className="h-16" />
              </div>
            ) : data.recent.length === 0 ? (
              <EmptyState icon={<Film className="size-6" />} title={t.dashboard.noProjects} />
            ) : (
              <div className="space-y-2">
                {data.recent.map((p) => (
                  <ProjectRow key={p.id} project={p} />
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </Page>
  );
}
