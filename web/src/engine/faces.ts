// Face detection in this tab with the MediaPipe Tasks API (Face Detector), on frames of the clip only.
import { FaceDetector, FilesetResolver } from "@mediapipe/tasks-vision";
import type { Sample } from "../core/reframe.ts";

let detector: FaceDetector | null = null;
const base = () => new URL(import.meta.env.BASE_URL, location.href).href;

async function getDetector(): Promise<FaceDetector | null> {
  if (detector) return detector;
  try {
    const files = await FilesetResolver.forVisionTasks(base() + "mediapipe");
    detector = await FaceDetector.createFromOptions(files, {
      baseOptions: { modelAssetPath: base() + "models/blaze_face_short_range.tflite", delegate: "CPU" },
      runningMode: "IMAGE", minDetectionConfidence: 0.55,
    });
  } catch (e) {
    console.warn("Face detector unavailable", e);
    detector = null;
  }
  return detector;
}

function seek(v: HTMLVideoElement, t: number): Promise<void> {
  return new Promise((res) => {
    const done = () => { v.removeEventListener("seeked", done); res(); };
    v.addEventListener("seeked", done);
    v.currentTime = t;
  });
}

/** Samples of the clip at `fps`, times relative to the clip start. Returns null faces when the detector can't load. */
export async function sampleClip(videoUrl: string, start: number, end: number, fps = 3, onProgress?: (f: number) => void, signal?: AbortSignal):
  Promise<{ samples: Sample[]; detector: boolean }> {
  const det = await getDetector();
  const v = document.createElement("video");
  v.muted = true; v.preload = "auto"; v.src = videoUrl; v.crossOrigin = "anonymous";
  await new Promise<void>((res, rej) => { v.onloadeddata = () => res(); v.onerror = () => rej(new Error("The browser can't read frames of this video.")); });
  const aw = 480, ah = Math.max(2, Math.round((v.videoHeight * aw) / Math.max(1, v.videoWidth)));
  const canvas = document.createElement("canvas"); canvas.width = aw; canvas.height = ah;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const samples: Sample[] = [];
  let prevHist: Float32Array | null = null, prevGray: Float32Array | null = null;
  const steps = Math.max(1, Math.floor((end - start) * fps));
  for (let k = 0; k <= steps; k++) {
    if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
    const t = Math.min(end - 0.05, start + k / fps);
    await seek(v, t);
    ctx.drawImage(v, 0, 0, aw, ah);
    const px = ctx.getImageData(0, 0, aw, ah).data;
    const gray = new Float32Array(aw * ah), hist = new Float32Array(32);
    for (let i = 0, j = 0; i < px.length; i += 4, j++) { const g = (px[i] + px[i + 1] + px[i + 2]) / 3; gray[j] = g; hist[Math.min(31, g >> 3)]++; }
    for (let i = 0; i < 32; i++) hist[i] /= gray.length;
    let cut = false, motion = 0, edge = 0;
    if (prevHist) { let s = 0; for (let i = 0; i < 32; i++) s += Math.abs(hist[i] - prevHist[i]); cut = 0.5 * s > 0.42; }
    if (prevGray) { for (let i = 0; i < gray.length; i += 7) motion += Math.abs(gray[i] - prevGray[i]); motion /= gray.length / 7; }
    for (let y = 0; y < ah; y += 3) for (let x = 1; x < aw; x += 3) edge += Math.abs(gray[y * aw + x] - gray[y * aw + x - 1]);
    edge /= (ah / 3) * (aw / 3);
    prevHist = hist; prevGray = gray;
    const faces = [] as Sample["faces"];
    if (det) {
      for (const d of det.detect(canvas).detections) {
        const bb = d.boundingBox; if (!bb || bb.width / aw < 0.03) continue;
        faces.push({ cx: (bb.originX + bb.width / 2) / aw, cy: (bb.originY + bb.height / 2) / ah, w: bb.width / aw, h: bb.height / ah, score: d.categories[0]?.score ?? 0 });
      }
      faces.sort((a, b) => a.cx - b.cx);
    }
    samples.push({ t: Math.round((t - start) * 1000) / 1000, faces: faces.slice(0, 4), cut, edge, motion });
    onProgress?.(k / steps);
  }
  v.removeAttribute("src"); v.load();
  return { samples, detector: !!det };
}
