// The analysis job: real stages, real progress, saved after every transcript chunk so a refresh loses nothing.
import { analyzeAction, analyzeSpeech, hasSpeech } from "../core/analyze.ts";
import { peaks, planChunks } from "../core/audio.ts";
import type { Word } from "../core/transcript.ts";
import { extractAudio, inputPath, motionSignals, probe, stopFF } from "./ffmpeg.ts";
import { saveProject, type Project } from "./store.ts";

export const STAGES = [
  ["import", "Import"], ["audio", "Sound"], ["transcript", "Transcript"], ["moments", "Find moments"], ["score", "Score"],
] as const;
export type StageId = (typeof STAGES)[number][0];
export interface JobEvent { stage: StageId; fraction: number; message: string; done?: StageId[]; highlight?: [number, number]; peaks?: number[] }

export class Cancelled extends Error { constructor() { super("cancelled"); } }
let worker: Worker | null = null;
let cancelled = false;
let audioCache: { id: string; samples: Float32Array } | null = null;

export function cancelJob(): void {
  cancelled = true;
  worker?.terminate(); worker = null;
  stopFF();
}
const check = () => { if (cancelled) throw new Cancelled(); };
const mmss = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;

export async function getAudio(file: File, p: Project, onProgress?: (f: number) => void): Promise<Float32Array | null> {
  if (!p.hasAudio) return null;
  if (audioCache?.id === p.id) return audioCache.samples;
  const samples = await extractAudio(await inputPath(file), p.duration, onProgress);
  audioCache = { id: p.id, samples };
  return samples;
}

export async function importFile(file: File, base: Omit<Project, "duration" | "width" | "height" | "fps" | "hasAudio">): Promise<Project> {
  const info = await probe(await inputPath(file));
  return { ...base, duration: info.duration, width: info.width, height: info.height, fps: info.fps, hasAudio: info.hasAudio };
}

export async function runAnalysis(file: File, p: Project, emit: (e: JobEvent) => void): Promise<Project> {
  cancelled = false;
  const done: StageId[] = ["import"];
  emit({ stage: "audio", fraction: 0, message: "Extracting the sound track", done });
  const samples = await getAudio(file, p, (f) => emit({ stage: "audio", fraction: f, message: `Extracted sound: ${mmss(f * p.duration)} of ${mmss(p.duration)}`, done }));
  check();
  if (samples) { p.peaks = Array.from(peaks(samples, 600)); emit({ stage: "audio", fraction: 1, message: "Extracted the sound track", done, peaks: p.peaks }); }
  done.push("audio");

  // Transcript, resumable chunk by chunk.
  if (samples && p.stage !== "analysed") {
    if (!p.chunks.length) { p.chunks = planChunks(samples); p.chunkWords = []; }
    p.stage = "transcribing";
    await saveProject(p);
    const startAt = p.chunkWords.length;
    if (startAt < p.chunks.length) {
      emit({ stage: "transcript", fraction: startAt / p.chunks.length, message: startAt ? `Carrying on from ${mmss(p.chunks[startAt][0])}` : "Loading the speech model", done });
      await new Promise<void>((resolve, reject) => {
        worker = new Worker(new URL("./transcribe.worker.ts", import.meta.url), { type: "module" });
        worker.onmessage = async (ev) => {
          const m = ev.data;
          if (m.type === "download") emit({ stage: "transcript", fraction: 0, message: `Downloading the speech model once: ${Math.round(m.loaded / 1e6)} of ${Math.round(m.total / 1e6)} MB`, done });
          else if (m.type === "chunk") {
            p.chunkWords[m.index] = m.words as Word[];
            await saveProject(p);
            const upTo = p.chunks[m.index][1];
            emit({ stage: "transcript", fraction: (m.index + 1) / p.chunks.length, message: `Transcribed ${mmss(upTo)} of ${mmss(p.duration)}`, done });
          } else if (m.type === "done") { worker?.terminate(); worker = null; resolve(); }
          else if (m.type === "error") { worker?.terminate(); worker = null; reject(new Error("speech: " + m.message)); }
        };
        worker.onerror = (e) => reject(new Error("speech: " + e.message));
        worker.postMessage({ type: "run", audio: samples, model: p.options.model, language: p.options.language, base: new URL(import.meta.env.BASE_URL, location.href).href, startAt, chunks: p.chunks });
      });
    }
    check();
    p.words = p.chunkWords.flat();
    p.language = /[\u0980-\u09FF]/.test(p.words.slice(0, 200).map((w) => w.w).join("")) ? "bn" : p.options.language === "auto" ? "en" : p.options.language;
  }
  done.push("transcript");
  emit({ stage: "moments", fraction: 0, message: "Looking for moments worth clipping", done });

  let res;
  if (hasSpeech(p.words, p.duration)) {
    res = analyzeSpeech({ words: p.words, samples, duration: p.duration, length: p.options.length, audience: p.options.audience });
    p.mode = "basic";
  } else {
    emit({ stage: "moments", fraction: 0, message: "Little speech found, so measuring motion and scene changes", done });
    const sig = await motionSignals(await inputPath(file), p.duration, (f) => emit({ stage: "moments", fraction: f, message: `Measured motion: ${mmss(f * p.duration)} of ${mmss(p.duration)}`, done }));
    res = analyzeAction({ words: [], samples, duration: p.duration, length: p.options.length, audience: "", motion: sig.motion, scenes: sig.scenes });
    p.mode = "action";
  }
  check();
  done.push("moments");
  emit({ stage: "score", fraction: 0.5, message: `Found ${res.clips.length} moments worth keeping`, done });
  for (const c of res.clips) emit({ stage: "score", fraction: 1, message: `Clip score ${c.score}`, done, highlight: [c.start, c.end] });
  if (p.options.language === "bengali" && p.words.length && !/[\u0980-\u09FF]/.test(p.words.map((w) => w.w).join("")))
    res.notes.push("The speech model wrote this Bangla speech in Latin letters, which usually means it couldn't hear it clearly. Check and correct the transcript before you export.");
  p.clips = res.clips; p.notes = res.notes; p.stage = "analysed";
  await saveProject(p);
  done.push("score");
  emit({ stage: "score", fraction: 1, message: `Kept ${res.clips.length} clips`, done });
  return p;
}

export function moreClips(p: Project, samples: Float32Array | null): number {
  const existing = p.clips.map((c) => ({ start: c.start, end: c.end, score: c.score, text: c.text }));
  const res = p.mode === "action" ? analyzeAction({ words: [], samples, duration: p.duration, length: p.options.length, audience: "", existing })
    : analyzeSpeech({ words: p.words, samples, duration: p.duration, length: p.options.length, audience: p.options.audience, existing });
  const fresh = res.clips.filter((c) => !p.clips.some((o) => Math.abs(o.start - c.start) < 0.5));
  p.clips = [...p.clips, ...fresh];
  return fresh.length;
}
