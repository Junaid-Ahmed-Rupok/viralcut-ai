"use client";

import { Check, Download, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { del, post, type Job } from "@/lib/api";
import { useJob } from "@/lib/live";
import { JobProgress } from "./JobProgress";
import { Badge, Button, ErrorPanel } from "./ui";

export interface ModelInfo {
  id: string;
  label: string;
  installed: boolean;
  license: string;
  download_mb?: number;
  download_gb?: number;
  ram_gb?: number;
  note?: string;
  recommended?: boolean;
}

export interface ModelStatus {
  speech: ModelInfo[];
  llm: ModelInfo[];
  faces: ModelInfo[];
  ollama: { running: boolean };
}

function size(m: ModelInfo): string {
  if (m.download_gb) return `${m.download_gb} GB download`;
  if (m.download_mb) return m.download_mb < 1 ? "under 1 MB download" : `${m.download_mb} MB download`;
  return "";
}

function Row({ kind, m, onChange, disabledReason }: { kind: "speech" | "llm" | "faces"; m: ModelInfo; onChange: () => void; disabledReason?: string }) {
  const [jobId, setJobId] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const job = useJob(jobId);
  const running = job && (job.status === "running" || job.status === "queued");
  useEffect(() => {
    if (job?.status === "done") {
      setJobId(null);
      onChange();
    }
  }, [job?.status]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <li className="space-y-2 rounded-xl border border-line p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">{m.label}</span>
        {m.recommended && <Badge tone="primary">Recommended</Badge>}
        {m.installed && (
          <Badge tone="success">
            <Check className="size-3" aria-hidden /> Installed
          </Badge>
        )}
        <span className="ml-auto flex gap-2">
          {!m.installed && !running && (
            <Button
              variant="secondary"
              icon={<Download className="size-4" />}
              disabled={!!disabledReason}
              title={disabledReason}
              onClick={async () => {
                setErr(null);
                try {
                  const r = await post<{ job_id: string }>("/api/models/download", { kind, id: m.id });
                  setJobId(r.job_id);
                } catch (e) {
                  setErr(e);
                }
              }}
            >
              Download
            </Button>
          )}
          {m.installed && (
            <Button
              variant="ghost"
              icon={<Trash2 className="size-4" />}
              onClick={async () => {
                try {
                  await del(`/api/models/${kind}/${encodeURIComponent(m.id)}`);
                  onChange();
                } catch (e) {
                  setErr(e);
                }
              }}
            >
              Delete
            </Button>
          )}
        </span>
      </div>
      <p className="text-xs text-text-2">
        {[size(m), m.ram_gb ? `needs about ${m.ram_gb} GB of free memory` : "", m.license].filter(Boolean).join(" · ")}
      </p>
      {m.note && <p className="text-xs text-text-2">{m.note}</p>}
      {disabledReason && !m.installed && <p className="text-xs text-text-2">{disabledReason}</p>}
      {job && job.status !== "done" && <JobProgress job={job as Job} />}
      {err ? <ErrorPanel error={err} /> : null}
    </li>
  );
}

export function ModelList({ status, onChange }: { status: ModelStatus; onChange: () => void }) {
  return (
    <div className="space-y-4">
      <section>
        <h3 className="mb-2 text-sm font-semibold">Speech to text (faster-whisper)</h3>
        <ul className="space-y-2">
          {status.speech.map((m) => (
            <Row key={m.id} kind="speech" m={m} onChange={onChange} />
          ))}
        </ul>
      </section>
      <section>
        <h3 className="mb-2 text-sm font-semibold">Language model (through Ollama)</h3>
        <ul className="space-y-2">
          {status.llm.map((m) => (
            <Row key={m.id} kind="llm" m={m} onChange={onChange} disabledReason={status.ollama.running ? undefined : "Start Ollama first. Without it, ViralCut uses Basic mode."} />
          ))}
        </ul>
      </section>
      <section>
        <h3 className="mb-2 text-sm font-semibold">Face tracking (MediaPipe)</h3>
        <ul className="space-y-2">
          {status.faces.map((m) => (
            <Row key={m.id} kind="faces" m={m} onChange={onChange} />
          ))}
        </ul>
      </section>
    </div>
  );
}
