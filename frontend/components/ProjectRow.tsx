"use client";

import { Film } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { mediaUrl, type Project } from "@/lib/api";
import { ago, duration } from "@/lib/format";
import { Badge } from "./ui";

const STATUS: Record<string, { label: string; tone: "neutral" | "live" | "success" | "danger" }> = {
  importing: { label: "Importing", tone: "live" },
  imported: { label: "Ready to analyse", tone: "neutral" },
  analyzing: { label: "Finding clips", tone: "live" },
  ready: { label: "Clips ready", tone: "success" },
  error: { label: "Needs attention", tone: "danger" },
};

export function Thumb({ id, className }: { id: string; className?: string }) {
  const [ok, setOk] = useState(true);
  return ok ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={mediaUrl(`/api/projects/${id}/thumb`)} alt="" onError={() => setOk(false)} className={className ?? "h-14 w-24 rounded-lg object-cover"} />
  ) : (
    <div className={(className ?? "h-14 w-24 rounded-lg") + " flex items-center justify-center bg-surface-2"}>
      <Film className="size-5 text-text-2" aria-hidden />
    </div>
  );
}

export function ProjectRow({ project: p, actions }: { project: Project; actions?: React.ReactNode }) {
  const st = STATUS[p.status] ?? { label: p.status, tone: "neutral" as const };
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl border border-line bg-surface p-3 transition-colors hover:border-text-2/40">
      <Thumb id={p.id} />
      <div className="min-w-[10rem] flex-1">
        <Link href={`/project/?id=${p.id}`} className="block truncate font-semibold hover:underline">
          {p.name}
        </Link>
        <p className="tabular text-xs text-text-2">
          {duration(p.duration)} · {p.width}×{p.height}
          {p.clip_count ? ` · ${p.clip_count} clip${p.clip_count === 1 ? "" : "s"}` : ""} · {ago(p.updated_at)}
        </p>
      </div>
      <Badge tone={st.tone}>{st.label}</Badge>
      {actions}
    </div>
  );
}
