"use client";

import { Link2, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { Dropzone, takePendingFile } from "@/components/Dropzone";
import { JobProgress } from "@/components/JobProgress";
import { LivingTimeline } from "@/components/LivingTimeline";
import { Thumb } from "@/components/ProjectRow";
import { Page } from "@/components/Shell";
import { Button, Card, Choices, ErrorPanel, Field, Meter, inputCls } from "@/components/ui";
import { get, post, uploadFile, type Job, type Project } from "@/lib/api";
import { bytes, duration } from "@/lib/format";
import { useJob, useLive } from "@/lib/live";
import { t } from "@/lib/strings";

interface YT {
  id: string;
  url: string;
  kind: string;
  title: string;
  channel: string;
  thumbnail: string;
}

const YT_RE = /^https?:\/\/((www\.|m\.|music\.)?youtube\.com\/(watch\?(.*&)?v=|shorts\/|live\/|embed\/)|youtu\.be\/)[A-Za-z0-9_-]{11}/;

function CreateInner() {
  const router = useRouter();
  const { track } = useLive();
  const [file, setFile] = useState<File | null>(null);
  const [rights, setRights] = useState(false);
  const [rightsWarn, setRightsWarn] = useState(false);
  const [sent, setSent] = useState<{ sent: number; total: number } | null>(null);
  const [abort, setAbort] = useState<(() => void) | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [project, setProject] = useState<Project | null>(null);
  const [prepJobId, setPrepJobId] = useState<string | null>(null);
  const prep = useJob(prepJobId);
  const [peaks, setPeaks] = useState<number[]>([]);
  const [yt, setYt] = useState<YT | null>(null);
  const [ytUrl, setYtUrl] = useState("");
  const [ytBusy, setYtBusy] = useState(false);
  const [ytErr, setYtErr] = useState<unknown>(null);
  const [showYt, setShowYt] = useState(false);
  const [length, setLength] = useState("auto");
  const [language, setLanguage] = useState("auto");
  const [audience, setAudience] = useState("");
  const [mode, setMode] = useState("auto");
  const [maxClips, setMaxClips] = useState(10);
  const [moreOpts, setMoreOpts] = useState(false);
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    const f = takePendingFile();
    if (f) setFile(f);
    get<{ settings: { default_length: string } }>("/api/settings")
      .then((r) => setLength(r.settings.default_length))
      .catch(() => undefined);
  }, []);

  // When the import finishes, load the real details and waveform.
  useEffect(() => {
    if (!project || !prep || prep.status === "running" || prep.status === "queued") return;
    get<{ project: Project }>(`/api/projects/${project.id}`).then((r) => setProject(r.project));
    get<{ peaks: number[] }>(`/api/projects/${project.id}/waveform`).then((w) => setPeaks(w.peaks));
  }, [prep?.status, project?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const startUpload = async () => {
    if (!file) return;
    if (!rights) {
      setRightsWarn(true);
      return;
    }
    setError(null);
    const q = new URLSearchParams({ rights: "1" });
    if (yt) q.set("youtube", JSON.stringify(yt));
    const up = uploadFile(`/api/uploads?${q}`, file, (s, total) => setSent({ sent: s, total }));
    setAbort(() => up.abort);
    try {
      const res = (await up.promise) as { project: Project; job_id: string };
      setProject(res.project);
      setPrepJobId(res.job_id);
      track({ id: res.job_id, kind: "prepare", project_id: res.project.id, clip_id: null, status: "queued", stage: "import", stages: ["import"], stages_done: [], percent: 0, message: "", eta_seconds: null });
    } catch (e) {
      setError(e);
    } finally {
      setSent(null);
      setAbort(null);
    }
  };

  const checkYt = async () => {
    setYtErr(null);
    if (!YT_RE.test(ytUrl.trim())) {
      setYtErr({ title: "That is not a YouTube video link", why: "ViralCut recognises standard, youtu.be, Shorts and live links.", next: "Copy the link from the video's Share button and paste it again." });
      return;
    }
    setYtBusy(true);
    try {
      setYt(await post<YT>("/api/youtube/preview", { url: ytUrl.trim() }));
    } catch (e) {
      setYtErr(e);
    } finally {
      setYtBusy(false);
    }
  };

  const start = async () => {
    if (!project) return;
    setStarting(true);
    try {
      const r = await post<{ job_id: string }>(`/api/projects/${project.id}/analyze`, { length, language, audience, mode, max_clips: maxClips });
      router.push(`/project/?id=${project.id}&job=${r.job_id}`);
    } catch (e) {
      setError(e);
      setStarting(false);
    }
  };

  const imported = project && prep?.status === "done";

  return (
    <Page title={t.create.title}>
      {error ? (
        <div className="mb-4">
          <ErrorPanel error={error} onRetry={() => setError(null)} />
        </div>
      ) : null}

      {!project && (
        <div className="space-y-4">
          {yt && (
            <Card className="flex gap-4 p-4">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={yt.thumbnail} alt="" className="h-20 w-36 rounded-lg object-cover" />
              <div className="min-w-0 flex-1 text-sm">
                <p className="font-semibold">{yt.title}</p>
                <p className="text-text-2">{yt.channel}</p>
                <p className="mt-2 text-text-2">
                  ViralCut does not download from YouTube. If this is your own video, get its original file, then drop it below. It will be linked to these details.
                </p>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-text-2">
                  <li>
                    <strong className="text-text">YouTube Studio:</strong> Content, then the three dots next to the video, then Download.
                  </li>
                  <li>
                    <strong className="text-text">Google Takeout:</strong> choose YouTube and YouTube Music, then Videos, to get all your uploads.
                  </li>
                </ul>
              </div>
            </Card>
          )}

          {!file ? (
            <Dropzone big={!yt} onFile={setFile} />
          ) : (
            <Card className="space-y-4 p-5">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate font-semibold">{file.name}</p>
                  <p className="text-sm text-text-2">{bytes(file.size)}</p>
                </div>
                {!sent && (
                  <Button variant="ghost" onClick={() => setFile(null)}>
                    Choose another
                  </Button>
                )}
              </div>
              {sent ? (
                <div className="space-y-2">
                  <div className="flex justify-between text-sm">
                    <span>{t.create.uploading}</span>
                    <span className="tabular text-text-2">
                      {bytes(sent.sent)} of {bytes(sent.total)}
                    </span>
                  </div>
                  <Meter value={(100 * sent.sent) / Math.max(1, sent.total)} label="Upload progress" />
                  {abort && (
                    <Button variant="ghost" onClick={abort}>
                      {t.cancel}
                    </Button>
                  )}
                </div>
              ) : (
                <Button variant="primary" onClick={startUpload} className="w-full sm:w-auto">
                  Import video
                </Button>
              )}
            </Card>
          )}

          <label className="flex items-start gap-3 rounded-2xl border border-line bg-surface p-4 text-sm">
            <input
              type="checkbox"
              checked={rights}
              onChange={(e) => {
                setRights(e.target.checked);
                setRightsWarn(false);
              }}
              className="mt-0.5 size-5 accent-[var(--primary)]"
            />
            <span>
              {t.create.rights}
              {rightsWarn && (
                <span role="alert" className="mt-1 block text-danger">
                  {t.create.rightsNeeded}
                </span>
              )}
            </span>
          </label>

          {!yt && (
            <div>
              <button className="flex items-center gap-2 text-sm text-text-2 hover:text-text" onClick={() => setShowYt(!showYt)} aria-expanded={showYt}>
                <Link2 className="size-4" aria-hidden />
                {t.create.youtube}
              </button>
              {showYt && (
                <div className="mt-3 space-y-3">
                  <Field label={t.create.youtubeLabel} htmlFor="yt">
                    <div className="flex gap-2">
                      <input id="yt" className={inputCls} value={ytUrl} onChange={(e) => setYtUrl(e.target.value)} placeholder="https://www.youtube.com/watch?v=…" onKeyDown={(e) => e.key === "Enter" && checkYt()} />
                      <Button onClick={checkYt} busy={ytBusy}>
                        {t.create.youtubeCheck}
                      </Button>
                    </div>
                  </Field>
                  {ytErr ? <ErrorPanel error={ytErr} /> : null}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {project && (
        <div className="space-y-5">
          <Card className="space-y-4 p-5">
            <div className="flex flex-wrap items-center gap-4">
              {imported ? <Thumb id={project.id} className="h-20 w-36 rounded-lg object-cover" /> : <div className="h-20 w-36 animate-pulse rounded-lg bg-surface-2" />}
              <div className="min-w-0 flex-1">
                <p className="truncate text-lg font-semibold">{project.name}</p>
                <p className="tabular text-sm text-text-2">
                  {duration(project.duration)} · {project.width}×{project.height} · {project.fps} fps
                  {!project.has_audio && " · no sound track"}
                </p>
              </div>
            </div>
            <LivingTimeline peaks={peaks} duration={project.duration} filled={0} label="Waveform of the video" height={72} />
            {prep && !imported && <JobProgress job={prep as Job} />}
          </Card>

          {imported && (
            <Card className="space-y-5 p-5">
              <Choices
                label={t.create.length}
                value={length}
                onChange={setLength}
                options={[
                  { value: "auto", label: "Auto", hint: "15 to 90 seconds", recommended: true },
                  { value: "30", label: "30 s" },
                  { value: "60", label: "60 s" },
                  { value: "15", label: "15 s" },
                  { value: "45", label: "45 s" },
                  { value: "90", label: "90 s" },
                ]}
              />
              <Choices
                label={t.create.language}
                value={language}
                onChange={setLanguage}
                options={[
                  { value: "auto", label: "Detect", recommended: true },
                  { value: "en", label: "English" },
                  { value: "bn", label: "Bangla" },
                ]}
              />
              <Field label={t.create.audience} htmlFor="aud" hint="Used for the audience fit part of the clip score. Leave empty for neutral.">
                <input id="aud" className={inputCls} value={audience} maxLength={300} onChange={(e) => setAudience(e.target.value)} placeholder={t.create.audiencePlaceholder} />
              </Field>
              <div>
                <button className="text-sm text-text-2 hover:text-text" onClick={() => setMoreOpts(!moreOpts)} aria-expanded={moreOpts}>
                  {moreOpts ? t.less : `${t.more} options`}
                </button>
              </div>
              {moreOpts && (
                <div className="space-y-5">
                  <Choices
                    label={t.create.mode}
                    value={mode}
                    onChange={setMode}
                    options={[
                      { value: "auto", label: "Automatic", hint: "AI if available, otherwise Basic mode", recommended: true },
                      { value: "basic", label: "Basic mode", hint: "Simple rules, faster" },
                      { value: "action", label: "Action moments", hint: "For gameplay or music" },
                    ]}
                  />
                  <Field label={t.create.maxClips} htmlFor="mc" hint="ViralCut returns fewer if fewer good moments exist.">
                    <input id="mc" type="number" min={1} max={30} className={inputCls + " w-28"} value={maxClips} onChange={(e) => setMaxClips(Math.max(1, Math.min(30, Number(e.target.value) || 10)))} />
                  </Field>
                </div>
              )}
              <div>
                <Button variant="primary" className="w-full text-base sm:w-auto" icon={<Sparkles className="size-4" />} busy={starting} onClick={start}>
                  {t.create.start}
                </Button>
              </div>
            </Card>
          )}
        </div>
      )}
    </Page>
  );
}

export default function CreatePage() {
  return (
    <Suspense>
      <CreateInner />
    </Suspense>
  );
}
