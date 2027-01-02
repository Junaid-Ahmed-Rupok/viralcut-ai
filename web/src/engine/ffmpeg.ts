// FFmpeg compiled to WebAssembly, running in a worker inside this browser tab. The video file is read in place
// (WORKERFS mount), never uploaded anywhere.
import { FFmpeg } from "@ffmpeg/ffmpeg";

let ff: FFmpeg | null = null;
let loading: Promise<FFmpeg> | null = null;
let mounted: File | null = null;
let fontsWritten = false;
const base = () => new URL(import.meta.env.BASE_URL, location.href).href;
export type Progress = (fraction: number) => void;

export async function getFF(): Promise<FFmpeg> {
  if (ff) return ff;
  if (!loading) loading = (async () => {
    const f = new FFmpeg();
    await f.load({ coreURL: base() + "ffmpeg/ffmpeg-core.js", wasmURL: base() + "ffmpeg/ffmpeg-core.wasm" });
    ff = f;
    return f;
  })();
  return loading;
}

/** Stop whatever FFmpeg is doing now. The next call loads it again. */
export function stopFF(): void {
  if (ff) ff.terminate();
  ff = null; loading = null; mounted = null; fontsWritten = false;
}

export async function inputPath(file: File): Promise<string> {
  const f = await getFF();
  if (mounted !== file) {
    if (mounted) { try { await f.unmount("/in"); } catch { /* not mounted */ } }
    else { try { await f.createDir("/in"); } catch { /* exists */ } }
    await f.mount("WORKERFS" as never, { files: [file] }, "/in");
    mounted = file;
  }
  return "/in/" + file.name;
}

async function run(args: string[], onProgress?: Progress, total?: number): Promise<string[]> {
  const f = await getFF();
  const log: string[] = [];
  const onLog = ({ message }: { message: string }) => { log.push(message); if (log.length > 400) log.shift(); };
  const onProg = ({ time }: { time: number }) => { if (onProgress && total) onProgress(Math.min(1, Math.max(0, time / 1e6 / total))); };
  f.on("log", onLog);
  f.on("progress", onProg);
  try {
    const rc = await f.exec(args);
    if (rc !== 0) throw new Error("FFmpeg stopped with an error:\n" + log.slice(-15).join("\n"));
  } finally {
    f.off("log", onLog);
    f.off("progress", onProg);
  }
  return log;
}

export interface Probe { duration: number; width: number; height: number; fps: number; hasAudio: boolean; hasVideo: boolean; vcodec: string }

export async function probe(path: string): Promise<Probe> {
  const f = await getFF();
  const rc = await f.ffprobe(["-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height,avg_frame_rate:format=duration", "-of", "json", path, "-o", "/probe.json"]);
  let data: { streams?: { codec_type: string; codec_name?: string; width?: number; height?: number; avg_frame_rate?: string }[]; format?: { duration?: string } } = {};
  try { data = JSON.parse(new TextDecoder().decode((await f.readFile("/probe.json")) as Uint8Array)); } catch { /* unreadable */ }
  const v = data.streams?.find((s) => s.codec_type === "video");
  const a = data.streams?.find((s) => s.codec_type === "audio");
  const [num, den] = (v?.avg_frame_rate || "0/1").split("/").map(Number);
  const duration = Number(data.format?.duration || 0);
  if (rc !== 0 || !v || !duration) throw new Error("not-a-video");
  return { duration, width: v.width || 0, height: v.height || 0, fps: den ? num / den : 30, hasAudio: !!a, hasVideo: true, vcodec: v.codec_name || "" };
}

/** 16 kHz mono samples of the whole sound track. */
export async function extractAudio(path: string, duration: number, onProgress?: Progress): Promise<Float32Array> {
  const f = await getFF();
  await run(["-i", path, "-vn", "-ac", "1", "-ar", "16000", "-f", "f32le", "-y", "/audio.raw"], onProgress, duration);
  const data = (await f.readFile("/audio.raw")) as Uint8Array;
  await f.deleteFile("/audio.raw");
  return new Float32Array(data.buffer, data.byteOffset, Math.floor(data.byteLength / 4)).slice();
}

/** Per-second motion and scene-change counts, from tiny grey frames twice a second. */
export async function motionSignals(path: string, duration: number, onProgress?: Progress): Promise<{ motion: Float32Array; scenes: Float32Array }> {
  const f = await getFF();
  const w = 96, h = 54;
  await run(["-i", path, "-an", "-vf", `fps=2,scale=${w}:${h},format=gray`, "-f", "rawvideo", "-y", "/frames.raw"], onProgress, duration);
  const raw = (await f.readFile("/frames.raw")) as Uint8Array;
  await f.deleteFile("/frames.raw");
  const n = Math.ceil(duration) + 1;
  const motion = new Float32Array(n), scenes = new Float32Array(n), counts = new Float32Array(n);
  const size = w * h, frames = Math.floor(raw.length / size);
  let prevHist: Float32Array | null = null;
  for (let k = 1; k < frames; k++) {
    const sec = Math.min(n - 1, Math.floor(k / 2));
    const a = raw.subarray((k - 1) * size, k * size), b = raw.subarray(k * size, (k + 1) * size);
    let d = 0;
    const hist = new Float32Array(32);
    for (let i = 0; i < size; i++) { d += Math.abs(b[i] - a[i]); hist[b[i] >> 3]++; }
    for (let i = 0; i < 32; i++) hist[i] /= size;
    motion[sec] += d / size; counts[sec]++;
    if (prevHist) { let s = 0; for (let i = 0; i < 32; i++) s += Math.abs(hist[i] - prevHist[i]); if (0.5 * s > 0.45) scenes[sec]++; }
    prevHist = hist;
  }
  for (let i = 0; i < n; i++) if (counts[i]) motion[i] /= counts[i];
  return { motion, scenes };
}

/** A small playable copy for formats this browser can't play (for example MKV with older codecs). */
export async function previewCopy(path: string, duration: number, onProgress?: Progress): Promise<Blob> {
  const f = await getFF();
  await run(["-i", path, "-vf", "scale=-2:360", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "30", "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", "-y", "/preview.mp4"], onProgress, duration);
  const out = (await f.readFile("/preview.mp4")) as Uint8Array;
  await f.deleteFile("/preview.mp4");
  return new Blob([out.slice()], { type: "video/mp4" });
}

async function writeFonts(): Promise<void> {
  if (fontsWritten) return;
  const f = await getFF();
  try { await f.createDir("/fonts"); } catch { /* exists */ }
  for (const name of ["Inter-Regular.otf", "Inter-Bold.otf", "Inter-ExtraBold.otf", "Inter-Black.otf", "NotoSansBengali-Regular.ttf", "NotoSansBengali-Bold.ttf"]) {
    const buf = new Uint8Array(await (await fetch(base() + "fonts/" + name)).arrayBuffer());
    await f.writeFile("/fonts/" + name, buf);
  }
  fontsWritten = true;
}

export const QUALITY = {
  standard: { preset: "veryfast", crf: 23, audio: "128k", label: "Standard" },
  high: { preset: "veryfast", crf: 20, audio: "160k", label: "High" },
  maximum: { preset: "medium", crf: 17, audio: "192k", label: "Maximum (slow)" },
} as const;
export type Quality = keyof typeof QUALITY;

export interface RenderJob {
  path: string; start: number; end: number; filter: string; sendcmd: string | null; ass: string | null;
  W: number; H: number; fps: number; quality: Quality; hasAudio: boolean; frameAt?: number;
}
export interface Checked { duration: number; width: number; height: number; vcodec: string; acodec: string; size: number }

function graph(job: RenderJob): string {
  return job.ass ? `${job.filter};[v]ass=/clip.ass:fontsdir=/fonts[vout]` : job.filter.replace(/\[v\]$/, "[vout]");
}
async function prepare(job: RenderJob): Promise<void> {
  const f = await getFF();
  if (job.ass) { await writeFonts(); await f.writeFile("/clip.ass", new TextEncoder().encode(job.ass)); }
  await f.writeFile("crop.cmd", new TextEncoder().encode(job.sendcmd || "0.000 crop@vc x 0;\n"));
}

/** Renders one clip to MP4 (H.264 video, AAC sound) and checks the file before calling it ready. */
export async function renderClip(job: RenderJob, onProgress?: Progress): Promise<{ blob: Blob; check: Checked }> {
  const f = await getFF();
  await prepare(job);
  const q = QUALITY[job.quality];
  const dur = job.end - job.start;
  const args = ["-ss", job.start.toFixed(3), "-t", dur.toFixed(3), "-i", job.path, "-filter_complex", graph(job), "-map", "[vout]"];
  if (job.hasAudio) args.push("-map", "0:a:0?", "-c:a", "aac", "-b:a", q.audio, "-ar", "48000");
  args.push("-c:v", "libx264", "-preset", q.preset, "-crf", String(q.crf), "-pix_fmt", "yuv420p", "-r", String(job.fps), "-fps_mode", "cfr",
    "-movflags", "+faststart", "-y", "/out.mp4");
  await run(args, onProgress, dur);
  const check = await checkOutput("/out.mp4");
  const data = (await f.readFile("/out.mp4")) as Uint8Array;
  await f.deleteFile("/out.mp4");
  if (Math.abs(check.duration - dur) > 1 || check.width !== job.W || check.height !== job.H || check.vcodec !== "h264" || (job.hasAudio && check.acodec !== "aac"))
    throw new Error(`The exported file did not pass its check: ${JSON.stringify(check)}`);
  return { blob: new Blob([data.slice()], { type: "video/mp4" }), check: { ...check, size: data.byteLength } };
}

async function checkOutput(path: string): Promise<Checked> {
  const f = await getFF();
  await f.ffprobe(["-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height:format=duration,size", "-of", "json", path, "-o", "/check.json"]);
  const d = JSON.parse(new TextDecoder().decode((await f.readFile("/check.json")) as Uint8Array));
  const v = d.streams.find((s: { codec_type: string }) => s.codec_type === "video") || {};
  const a = d.streams.find((s: { codec_type: string }) => s.codec_type === "audio") || {};
  return { duration: Number(d.format.duration), width: v.width, height: v.height, vcodec: v.codec_name, acodec: a.codec_name || "", size: Number(d.format.size) };
}

/** One exact frame, drawn by the same FFmpeg and libass as the export. */
export async function exactFrame(job: RenderJob): Promise<Blob> {
  const f = await getFF();
  await prepare(job);
  const t = job.frameAt ?? 0;
  await run(["-ss", job.start.toFixed(3), "-t", (t + 0.2).toFixed(3), "-i", job.path, "-filter_complex", graph(job), "-map", "[vout]",
    "-ss", t.toFixed(3), "-frames:v", "1", "-y", "/frame.png"]);
  const data = (await f.readFile("/frame.png")) as Uint8Array;
  await f.deleteFile("/frame.png");
  return new Blob([data.slice()], { type: "image/png" });
}
