// Export one clip: find faces in the clip, plan the framing, write captions, render with FFmpeg, check the file.
import type { Clip } from "../core/analyze.ts";
import { buildAss, buildSrt } from "../core/ass.ts";
import { cropFilter, faceBoxesOut, planClip, sendcmd, type Plan, type Sample } from "../core/reframe.ts";
import type { Word } from "../core/transcript.ts";
import { exactFrame, inputPath, renderClip, type Checked } from "./ffmpeg.ts";
import { sampleClip } from "./faces.ts";
import type { ClipEdit, Project } from "./store.ts";

export const ASPECTS = { "9:16": [1080, 1920], "1:1": [1080, 1080], "16:9": [1920, 1080] } as const;
const sampleCache = new Map<string, { key: string; samples: Sample[]; detector: boolean }>();

export interface ExportResult { blob: Blob; srt: string | null; check: Checked; plan: Plan; warnings: string[]; seconds: number }
export type Step = (stage: "faces" | "render", fraction: number, message: string) => void;

export const clipWords = (p: Project, c: Clip): Word[] => p.words.filter((w) => w.e > c.start && w.s < c.end);

async function framing(p: Project, c: Clip, e: ClipEdit, videoUrl: string, step: Step): Promise<{ plan: Plan; samples: Sample[]; detector: boolean }> {
  const [W, H] = ASPECTS[e.aspect];
  const key = `${c.start}-${c.end}`;
  let cached = sampleCache.get(c.id);
  if (!cached || cached.key !== key) {
    step("faces", 0, "Finding faces in the clip");
    const r = await sampleClip(videoUrl, c.start, c.end, 3, (f) => step("faces", f, `Finding faces: ${Math.round(f * 100)}% of the clip`));
    cached = { key, ...r };
    sampleCache.set(c.id, cached);
  }
  return { plan: planClip(cached.samples, p.width, p.height, W, H, e.layout), samples: cached.samples, detector: cached.detector };
}

function job(p: Project, c: Clip, e: ClipEdit, path: string, plan: Plan, samples: Sample[]) {
  const [W, H] = ASPECTS[e.aspect];
  const words = clipWords(p, c);
  const faces = faceBoxesOut(samples, plan, p.width, p.height, W, H);
  const ass = e.captions.enabled && words.length && p.mode !== "action" ? buildAss(words, c.start, c.end, W, H, e.captions, faces) : null;
  const fps = Math.min(60, Math.round(p.fps) || 30);
  return { path, start: c.start, end: c.end, filter: cropFilter(plan, p.width, p.height, W, H, e.nudge), sendcmd: plan.layout === "follow" ? sendcmd(plan, p.width, p.height, W, H, e.nudge) : null,
    ass, W, H, fps, quality: e.quality, hasAudio: p.hasAudio };
}

export async function getPlan(p: Project, c: Clip, e: ClipEdit, videoUrl: string, step: Step): Promise<{ plan: Plan; detector: boolean }> {
  const r = await framing(p, c, e, videoUrl, step);
  return { plan: r.plan, detector: r.detector };
}

export async function exportClip(file: File, videoUrl: string, p: Project, c: Clip, e: ClipEdit, step: Step): Promise<ExportResult> {
  const t0 = performance.now();
  const { plan, samples, detector } = await framing(p, c, e, videoUrl, step);
  const warnings: string[] = [];
  if (!detector) warnings.push("Face tracking could not start in this browser, so the crop is centred.");
  const [W, H] = ASPECTS[e.aspect];
  const cropH = plan.layout === "blur" ? Math.min(p.height, (p.width * H) / W) : p.height;
  const zoom = H / Math.max(1, cropH);
  if (zoom > 2) warnings.push(`The source is low resolution for this crop, so it is enlarged ${zoom.toFixed(1)} times and may look soft.`);
  const path = await inputPath(file);
  step("render", 0, "Rendering the clip");
  const r = await renderClip(job(p, c, e, path, plan, samples), (f) => step("render", f, `Rendered ${Math.round(f * 100)}%`));
  const words = clipWords(p, c);
  return { blob: r.blob, check: r.check, plan, warnings, srt: words.length && p.mode !== "action" ? buildSrt(words, c.start, c.end) : null, seconds: (performance.now() - t0) / 1000 };
}

export async function checkFrame(file: File, videoUrl: string, p: Project, c: Clip, e: ClipEdit, at: number, step: Step): Promise<Blob> {
  const { plan, samples } = await framing(p, c, e, videoUrl, step);
  return exactFrame({ ...job(p, c, e, await inputPath(file), plan, samples), frameAt: at });
}

export function safeName(title: string, fallback: string): string {
  const s = title.normalize("NFKD").replace(/[^\p{L}\p{M}\p{N} _-]+/gu, "").trim().replace(/\s+/g, "-").toLowerCase().slice(0, 60);
  return s || fallback;
}
