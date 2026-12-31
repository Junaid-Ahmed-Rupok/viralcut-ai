"use client";

import { useCallback, useEffect, useState } from "react";
import { ModelList, type ModelStatus } from "@/components/ModelList";
import { Page, useTheme } from "@/components/Shell";
import { Button, Card, Choices, ErrorPanel, Field, Skeleton, inputCls } from "@/components/ui";
import { get, post, put } from "@/lib/api";
import { bytes } from "@/lib/format";
import { t } from "@/lib/strings";

interface S {
  theme: "dark" | "light" | "system";
  ui_language: string;
  export_folder: string;
  speech_model: string;
  llm_model: string;
  device: string;
  speaker_labels: boolean;
  default_length: string;
  aspect: string;
  quality: string;
  max_upload_gb: number;
  max_duration_hours: number;
  ffmpeg_path: string;
}

interface Storage {
  media_bytes: number;
  exports_bytes: number;
  models_bytes: number;
  temp_bytes: number;
  disk: { free_gb: number };
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card className="space-y-5 p-5">
      <h2 className="text-lg font-semibold">{title}</h2>
      {children}
    </Card>
  );
}

export default function SettingsPage() {
  const [s, setS] = useState<S | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);
  const [models, setModels] = useState<ModelStatus | null>(null);
  const [storage, setStorage] = useState<Storage | null>(null);
  const [gpu, setGpu] = useState<{ usable: boolean } | null>(null);
  const { setTheme } = useTheme();

  const loadModels = useCallback(() => get<ModelStatus>("/api/models").then(setModels, setErr), []);
  useEffect(() => {
    get<{ settings: S }>("/api/settings").then((r) => setS(r.settings), setErr);
    loadModels();
    get<Storage>("/api/storage").then(setStorage, () => undefined);
    get<{ gpu: { usable: boolean } }>("/api/system/check").then((c) => setGpu(c.gpu), () => undefined);
  }, [loadModels]);

  const change = async (c: Partial<S>) => {
    setErr(null);
    try {
      const r = await put<{ settings: S }>("/api/settings", { changes: c });
      setS(r.settings);
      if (c.theme) setTheme(c.theme);
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    } catch (e) {
      setErr(e);
    }
  };

  if (!s) return <Page title={t.nav.settings}>{err ? <ErrorPanel error={err} /> : <Skeleton className="h-96" />}</Page>;

  return (
    <Page title={t.nav.settings} actions={<span className="text-sm text-text-2" aria-live="polite">{saved ? t.saved : ""}</span>}>
      {err ? <div className="mb-4"><ErrorPanel error={err} /></div> : null}
      <div className="space-y-5">
        <Section title="General">
          <Choices label="Theme" value={s.theme} onChange={(v) => change({ theme: v })} options={[{ value: "dark", label: "Dark", recommended: true, hint: "Suits video work" }, { value: "light", label: "Light", hint: "Easier for long reading" }, { value: "system", label: "Match system" }]} />
          <Field label="Interface language" hint="English for now. All interface text is kept in one file so Bangla can be added.">
            <select className={inputCls} value={s.ui_language} disabled>
              <option value="en">English</option>
            </select>
          </Field>
          <Field label="Export folder" htmlFor="ef" hint="Leave empty to keep exports inside ViralCut's data folder. Use a full path.">
            <input id="ef" className={inputCls} defaultValue={s.export_folder} onBlur={(e) => e.target.value !== s.export_folder && change({ export_folder: e.target.value.trim() })} placeholder="C:\Users\you\Videos\ViralCut" />
          </Field>
        </Section>

        <Section title="AI">
          <Choices
            label="Speech model"
            value={s.speech_model}
            onChange={(v) => change({ speech_model: v })}
            options={[
              { value: "small", label: "Small", recommended: true, hint: "Good balance on 8 GB" },
              { value: "base", label: "Base", hint: "Faster, less accurate" },
              { value: "medium", label: "Medium", hint: "Better, needs about 3.5 GB free memory" },
            ]}
          />
          <Choices
            label="Language model"
            value={s.llm_model}
            onChange={(v) => change({ llm_model: v })}
            options={[
              { value: "qwen3:1.7b", label: "Qwen3 1.7B", recommended: true, hint: "About 1.4 GB" },
              { value: "qwen3:4b", label: "Qwen3 4B", hint: "Better, about 2.5 GB" },
            ]}
          />
          <Choices
            label="Run the speech model on"
            value={s.device}
            onChange={(v) => change({ device: v })}
            options={[
              { value: "auto", label: "Automatic", recommended: true, hint: gpu?.usable ? "Graphics card found" : "No supported graphics card found, so the processor is used" },
              { value: "cpu", label: "Processor" },
              { value: "gpu", label: "Graphics card", hint: "NVIDIA with CUDA only" },
            ]}
          />
          <div className="rounded-xl bg-surface-2 p-3 text-sm">
            <p className="font-semibold">Speaker labels (optional)</p>
            <p className="mt-1 text-text-2">
              Speaker labels would colour captions by who is speaking, using pyannote.audio. It needs a free Hugging Face account, accepting the model's conditions on its page, and an access token. ViralCut works fully without it. This version does not include speaker labels yet, so the Podcast caption style uses one colour.
            </p>
          </div>
          {models ? <ModelList status={models} onChange={loadModels} /> : <Skeleton className="h-40" />}
        </Section>

        <Section title="Video">
          <Choices label="Default clip length" value={s.default_length} onChange={(v) => change({ default_length: v })} options={[{ value: "auto", label: "Auto", recommended: true }, { value: "30", label: "30 s" }, { value: "60", label: "60 s" }, { value: "15", label: "15 s" }, { value: "45", label: "45 s" }, { value: "90", label: "90 s" }]} />
          <Choices label="Default aspect ratio" value={s.aspect} onChange={(v) => change({ aspect: v })} options={[{ value: "9:16", label: "9:16", recommended: true }, { value: "1:1", label: "1:1" }, { value: "16:9", label: "16:9" }]} />
          <Choices label="Default quality" value={s.quality} onChange={(v) => change({ quality: v })} options={[{ value: "high", label: "High", recommended: true }, { value: "standard", label: "Standard" }, { value: "maximum", label: "Maximum" }]} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Largest video file (GB)" htmlFor="mu">
              <input id="mu" type="number" min={0.1} max={64} step={0.5} className={inputCls} defaultValue={s.max_upload_gb} onBlur={(e) => change({ max_upload_gb: Number(e.target.value) })} />
            </Field>
            <Field label="Longest video (hours)" htmlFor="md">
              <input id="md" type="number" min={0.05} max={12} step={0.5} className={inputCls} defaultValue={s.max_duration_hours} onBlur={(e) => change({ max_duration_hours: Number(e.target.value) })} />
            </Field>
          </div>
          <Field label="FFmpeg folder (optional)" htmlFor="ff" hint="Only needed if FFmpeg is installed somewhere ViralCut cannot find it.">
            <input id="ff" className={inputCls} defaultValue={s.ffmpeg_path} onBlur={(e) => e.target.value !== s.ffmpeg_path && change({ ffmpeg_path: e.target.value.trim() })} placeholder="C:\ffmpeg\bin" />
          </Field>
        </Section>

        <Section title="Storage">
          {storage ? (
            <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
              {[
                ["Videos and projects", storage.media_bytes],
                ["Exports", storage.exports_bytes],
                ["AI models", storage.models_bytes],
                ["Temporary files", storage.temp_bytes],
              ].map(([k, v]) => (
                <div key={k as string} className="rounded-xl bg-surface-2 p-3">
                  <dt className="text-xs text-text-2">{k}</dt>
                  <dd className="tabular font-semibold">{bytes(v as number)}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <Skeleton className="h-16" />
          )}
          <p className="text-sm text-text-2">{storage ? `${storage.disk.free_gb} GB free on this drive.` : ""}</p>
          <Button
            variant="secondary"
            onClick={async () => {
              try {
                setStorage(await post<Storage>("/api/storage/clear-temp"));
              } catch (e) {
                setErr(e);
              }
            }}
          >
            Clear temporary files
          </Button>
          <p className="text-xs text-text-2">To delete an AI model, use Delete next to it in the AI section above.</p>
        </Section>
      </div>
    </Page>
  );
}
