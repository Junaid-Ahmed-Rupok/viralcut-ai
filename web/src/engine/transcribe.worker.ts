// Speech to text with Whisper (OpenAI's open speech model) through Transformers.js, inside this tab.
// Only the model files are downloaded (from Hugging Face); the audio stays here.
import { env, pipeline } from "@huggingface/transformers";
import { dropLoops } from "../core/transcript.ts";

type Msg = { type: "run"; audio: Float32Array; model: string; language: string; base: string; startAt: number; chunks: [number, number][] };
let asr: ((audio: Float32Array, opts: Record<string, unknown>) => Promise<unknown>) | null = null;
let loaded = "";

const MODELS: Record<string, string[]> = {
  tiny: ["onnx-community/whisper-tiny_timestamped", "onnx-community/whisper-tiny"],
  base: ["onnx-community/whisper-base_timestamped", "onnx-community/whisper-base"],
  small: ["onnx-community/whisper-small_timestamped", "onnx-community/whisper-small"],
};

async function load(size: string, base: string): Promise<string> {
  if (asr && loaded === size) return size;
  env.allowLocalModels = false;
  (env.backends.onnx as { wasm?: { wasmPaths?: string; numThreads?: number } }).wasm!.wasmPaths = base + "ort/";
  const threads = (self as unknown as { crossOriginIsolated?: boolean }).crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
  (env.backends.onnx as { wasm?: { numThreads?: number } }).wasm!.numThreads = threads;
  const gpu = "gpu" in navigator && !!(await (navigator as unknown as { gpu: { requestAdapter(): Promise<unknown> } }).gpu.requestAdapter().catch(() => null));
  let lastErr: unknown;
  for (const id of MODELS[size] || MODELS.base) {
    try {
      const p = await pipeline("automatic-speech-recognition", id, {
        device: gpu ? "webgpu" : "wasm", dtype: gpu ? "fp32" : "q8",
        progress_callback: (d: { status: string; loaded?: number; total?: number; file?: string }) => {
          if (d.status === "progress" && d.total) postMessage({ type: "download", loaded: d.loaded, total: d.total, file: d.file });
        },
      } as never);
      asr = p as unknown as typeof asr; loaded = size;
      postMessage({ type: "model", id, device: gpu ? "webgpu" : "wasm", threads });
      return id;
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

type Chunk = { text: string; timestamp: [number, number | null] };

self.onmessage = async (ev: MessageEvent<Msg>) => {
  const m = ev.data;
  try {
    const id = await load(m.model, m.base);
    const timestamped = id.endsWith("_timestamped");
    const rate = 16000;
    for (let ci = m.startAt; ci < m.chunks.length; ci++) {
      const [a, b] = m.chunks[ci];
      const piece = m.audio.subarray(Math.floor(a * rate), Math.floor(b * rate));
      const opts: Record<string, unknown> = { return_timestamps: timestamped ? "word" : true, task: "transcribe" };
      if (m.language !== "auto") opts.language = m.language;
      const out = (await asr!(piece, opts)) as { text: string; chunks?: Chunk[] };
      const words: { w: string; s: number; e: number; approx?: boolean }[] = [];
      for (const c of out.chunks || []) {
        const s = a + (c.timestamp[0] ?? 0), e = a + (c.timestamp[1] ?? c.timestamp[0] ?? 0);
        if (timestamped) { const w = c.text.trim(); if (w) words.push({ w, s, e: Math.max(e, s + 0.05) }); }
        else {
          // Only phrase times are known: share them across the words and mark them approximate.
          const toks = c.text.trim().split(/\s+/).filter(Boolean);
          const total = toks.reduce((x, t) => x + t.length, 0) || 1;
          let t = s;
          for (const tok of toks) { const d = ((e - s) * tok.length) / total; words.push({ w: tok, s: t, e: t + d, approx: true }); t += d; }
        }
      }
      postMessage({ type: "chunk", index: ci, words: dropLoops(words), text: out.text });
    }
    postMessage({ type: "done" });
  } catch (e) {
    postMessage({ type: "error", message: String((e as Error)?.message || e) });
  }
};
