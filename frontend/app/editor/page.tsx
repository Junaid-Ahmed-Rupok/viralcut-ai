"use client";

import { Scissors } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { ModeBadge } from "@/components/ClipParts";
import { Editor } from "@/components/Editor";
import { Thumb } from "@/components/ProjectRow";
import { Page } from "@/components/Shell";
import { EmptyState, ErrorPanel, Skeleton } from "@/components/ui";
import { get, type Clip } from "@/lib/api";
import { ago, timecode } from "@/lib/format";
import { t } from "@/lib/strings";

function EditorInner() {
  const params = useSearchParams();
  const router = useRouter();
  const clipId = params.get("clip");
  const [recent, setRecent] = useState<Clip[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => {
    if (!clipId) get<{ clips: Clip[] }>("/api/clips?limit=12").then((r) => setRecent(r.clips), setErr);
  }, [clipId]);

  if (clipId)
    return (
      <div className="mx-auto max-w-[1400px] px-4 py-6 md:px-8">
        <Editor clipId={clipId} onClose={() => router.push("/editor/")} />
      </div>
    );

  return (
    <Page title={t.editor.pick}>
      {err ? <ErrorPanel error={err} /> : null}
      {!recent ? (
        <Skeleton className="h-40" />
      ) : recent.length === 0 ? (
        <EmptyState icon={<Scissors className="size-6" />} title={t.editor.none}>
          <Link className="font-semibold text-primary-text underline" href="/create/">
            {t.nav.create}
          </Link>
        </EmptyState>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {recent.map((c) => (
            <li key={c.id}>
              <Link href={`/editor/?clip=${c.id}`} className="flex gap-3 rounded-2xl border border-line bg-surface p-3 hover:border-text-2/40">
                <Thumb id={c.project_id} />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold">{c.title || "Clip"}</p>
                  <p className="truncate text-xs text-text-2">
                    {c.project_name} · {timecode(c.start)} · {Math.round(c.duration)} s · {ago(c.updated_at)}
                  </p>
                  <div className="mt-1 flex items-center gap-2">
                    <ModeBadge mode={c.mode} />
                    <span className="tabular text-xs font-bold text-primary-text">{Math.round(c.score)}</span>
                  </div>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}

export default function EditorPage() {
  return (
    <Suspense>
      <EditorInner />
    </Suspense>
  );
}
