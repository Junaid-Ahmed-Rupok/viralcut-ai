// Copies the self-hosted runtime files into public/ so the site needs no CDN (Content Delivery Network).
import { cpSync, mkdirSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
const nm = "node_modules", pub = "public";
const copy = (src, dst) => { mkdirSync(join(pub, dst), { recursive: true }); cpSync(src, join(pub, dst, src.split("/").pop())); };
for (const f of ["ffmpeg-core.js", "ffmpeg-core.wasm"]) copy(join(nm, "@ffmpeg/core/dist/esm", f), "ffmpeg");
for (const f of readdirSync(join(nm, "@mediapipe/tasks-vision/wasm"))) if (f.startsWith("vision_wasm")) copy(join(nm, "@mediapipe/tasks-vision/wasm", f), "mediapipe");
for (const f of readdirSync(join(nm, "onnxruntime-web/dist"))) if (/^ort-wasm-simd-threaded.*\.(mjs|wasm)$/.test(f)) copy(join(nm, "onnxruntime-web/dist", f), "ort");
const fonts = "../backend/viralcut/assets/fonts";
for (const f of readdirSync(fonts)) if (/\.(otf|ttf)$/.test(f)) copy(join(fonts, f), "fonts");
if (!existsSync(join(pub, "models/blaze_face_short_range.tflite"))) console.warn("Face model missing: run scripts/get-models.sh");
console.log("assets copied");
