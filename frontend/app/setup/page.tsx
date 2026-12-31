"use client";

import { Check, CircleAlert, CircleDashed } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ModelList, type ModelStatus } from "@/components/ModelList";
import { Page } from "@/components/Shell";
import { Card, ErrorPanel, Skeleton } from "@/components/ui";
import { get } from "@/lib/api";

interface CheckResp {
  checks: { id: string; label: string; ok: boolean; detail: string; required: boolean }[];
  models: ModelStatus;
  cpu: { name: string; threads: number; os: string; python: string };
  gpu: { usable: boolean };
}

export default function SetupPage() {
  const [c, setC] = useState<CheckResp | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const load = useCallback(() => get<CheckResp>("/api/system/check").then(setC, setErr), []);
  useEffect(() => {
    load();
  }, [load]);
  return (
    <Page title="Set up ViralCut">
      <p className="mb-5 max-w-2xl text-sm text-text-2">
        ViralCut runs on this computer. It checks the tools it needs, then lets you download the AI models it uses. Nothing is downloaded until you press Download, and you can see each model's size, memory need and license first.
      </p>
      {err ? <ErrorPanel error={err} onRetry={load} /> : null}
      {!c ? (
        <Skeleton className="h-64" />
      ) : (
        <div className="space-y-5">
          <Card className="p-5">
            <h2 className="mb-3 text-lg font-semibold">1. This computer</h2>
            <ul className="space-y-3">
              {c.checks.map((x) => (
                <li key={x.id} className="flex items-start gap-3 text-sm">
                  {x.ok ? <Check className="mt-0.5 size-5 text-success" aria-label="OK" /> : x.required ? <CircleAlert className="mt-0.5 size-5 text-danger" aria-label="Needed" /> : <CircleDashed className="mt-0.5 size-5 text-text-2" aria-label="Optional" />}
                  <div>
                    <p className="font-semibold">
                      {x.label}
                      {!x.required && <span className="ml-2 text-xs font-normal text-text-2">optional</span>}
                    </p>
                    <p className="text-text-2">{x.detail}</p>
                    {x.id === "ffmpeg" && !x.ok && (
                      <p className="mt-1 text-text-2">On Windows: install it with winget install Gyan.FFmpeg, or download a build and add its bin folder to PATH, or set the folder in Settings. Then restart ViralCut.</p>
                    )}
                    {x.id === "ollama" && !x.ok && <p className="mt-1 text-text-2">Install Ollama from ollama.com and start it. Then the language model can be downloaded below.</p>}
                  </div>
                </li>
              ))}
            </ul>
            <p className="mt-4 text-xs text-text-2">
              {c.cpu.os} · {c.cpu.threads} processor threads · Python {c.cpu.python} · {c.gpu.usable ? "NVIDIA graphics card found" : "no supported graphics card, so the processor is used (this is fine)"}
            </p>
          </Card>
          <Card className="p-5">
            <h2 className="mb-1 text-lg font-semibold">2. AI models</h2>
            <p className="mb-4 text-sm text-text-2">Start with the recommended ones. Only one model is loaded at a time, so an 8 GB computer is enough.</p>
            <ModelList status={c.models} onChange={load} />
          </Card>
          <Link href="/create/" className="inline-flex min-h-11 items-center rounded-xl bg-primary px-5 font-semibold text-on-primary hover:bg-primary-hover">
            Make my first clips
          </Link>
        </div>
      )}
    </Page>
  );
}
