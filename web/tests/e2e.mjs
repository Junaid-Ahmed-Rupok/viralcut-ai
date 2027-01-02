// End-to-end test of the built site in a real browser (Chromium), driven like a person would.
// node tests/e2e.mjs VIDEO OUT_DIR [--seed]   (--seed skips speech to text with a known transcript)
import { createServer } from "node:http";
import { readFile, stat, mkdir, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(process.env.PW_REQUIRE || import.meta.url);
const { chromium } = require("playwright");
const [video, outDir] = [resolve(process.argv[2]), resolve(process.argv[3] || "e2e-out")];
const seed = process.argv.includes("--seed");
const langArg = process.argv.indexOf("--language");
const language = langArg > 0 ? process.argv[langArg + 1] : "auto";
const dist = resolve(new URL("../dist", import.meta.url).pathname);
const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".otf": "font/otf", ".ttf": "font/ttf", ".tflite": "application/octet-stream" };
const server = createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (!p.startsWith("/viralcut-ai/")) { res.writeHead(404); return res.end(); }
  p = join(dist, p.slice("/viralcut-ai/".length) || "index.html");
  try { if ((await stat(p)).isDirectory()) p = join(p, "index.html"); res.writeHead(200, { "Content-Type": types[extname(p)] || "application/octet-stream" }); res.end(await readFile(p)); }
  catch { res.writeHead(404); res.end(); }
}).listen(4177);
await mkdir(outDir, { recursive: true });
const report = { steps: {}, errors: [], console: [] };
const t = () => performance.now() / 1000;
const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ["--enable-features=SharedArrayBuffer"] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
const page = await ctx.newPage();
page.on("pageerror", (e) => report.errors.push(e.message));
page.on("console", (m) => { if (["error", "warning"].includes(m.type())) report.console.push(m.type() + ": " + m.text().slice(0, 300)); });
let exitCode = 1;
try {
  await page.goto("http://127.0.0.1:4177/viralcut-ai/");
  await page.waitForTimeout(1500);
  await page.reload(); // second load is controlled by the service worker
  await page.waitForSelector("text=Drop a video here");
  report.crossOriginIsolated = await page.evaluate(() => crossOriginIsolated);
  await page.screenshot({ path: join(outDir, "home.png") });

  const t0 = t();
  await page.setInputFiles("input[type=file]", video);
  if (language !== "auto") await page.getByLabel("Language").selectOption(language);
  await page.getByLabel("I own this video or have permission to edit it.").check();
  if (seed) {
    // A known transcript, stored as a half-finished project for this exact file, so speech to text is skipped.
    await page.evaluate(async () => {
      const f = document.querySelector("input[type=file]").files[0];
      const v = document.createElement("video"); v.muted = true; v.src = URL.createObjectURL(f);
      await new Promise((r) => (v.onloadedmetadata = r));
      const lines = ["Why do most people quit?", "Because they start too big.", "Here is the secret nobody tells you.", "Start with one tiny habit every day.",
        "I remember when I failed three times in a row.", "It was the biggest mistake of my life.", "So what changed?", "I learned to stop and breathe.",
        "That simple rule changed everything for me.", "You can try it today."];
      const all = lines.join(" ").split(" ");
      const per = (v.duration - 1) / all.length;
      const words = all.map((w, i) => ({ w, s: 0.5 + i * per, e: 0.5 + i * per + per * 0.8 }));
      const id = `${f.name}|${f.size}|${f.lastModified}`;
      const p = { id, name: f.name, size: f.size, lastModified: f.lastModified, created: Date.now(), updated: Date.now(), duration: v.duration,
        width: v.videoWidth, height: v.videoHeight, fps: 25, hasAudio: true, rights: { owned: true, at: new Date().toISOString() },
        options: { length: "auto", model: "base", language: "auto", audience: "" }, chunks: [[0, v.duration]], chunkWords: [words], language: "en", words,
        stage: "transcribing", mode: null, notes: [], peaks: [], clips: [], edits: {}, history: {}, exported: 0 };
      await new Promise((res, rej) => { const r = indexedDB.open("viralcut", 1); r.onupgradeneeded = () => r.result.createObjectStore("projects", { keyPath: "id" });
        r.onsuccess = () => { const tx = r.result.transaction("projects", "readwrite"); tx.objectStore("projects").put(p); tx.oncomplete = res; tx.onerror = rej; }; });
    });
  }
  await page.getByRole("button", { name: "Find clips" }).click();
  const ticker = setInterval(async () => {
    const live = await page.locator("[aria-live=polite]").first().innerText().catch(() => "");
    console.log(`[${Math.round(t() - t0)} s] ${live}`);
  }, 30000);
  // Finished, or an error shown to the person: either way stop waiting.
  await page.waitForFunction(() => /clips? from/.test(document.querySelector("h1")?.textContent || "") || !!document.querySelector("[role=alert]"), null, { timeout: 60 * 60 * 1000, polling: 1000 });
  if (await page.locator("[role=alert]").count()) throw new Error("The app showed an error: " + (await page.locator("[role=alert]").innerText()));
  clearInterval(ticker);
  report.steps.analysis_s = Math.round(t() - t0);
  report.clipsTitle = await page.locator("h1").innerText();
  await page.screenshot({ path: join(outDir, "clips.png"), fullPage: true });
  const projects = await page.evaluate(() => new Promise((res) => { const r = indexedDB.open("viralcut"); r.onsuccess = () => { const q = r.result.transaction("projects").objectStore("projects").getAll(); q.onsuccess = () => res(q.result); }; }));
  const pj = projects[0];
  report.project = { duration: pj.duration, words: pj.words.length, mode: pj.mode, language: pj.language, chunks: pj.chunks.length,
    sample: pj.words.slice(0, 40).map((w) => w.w).join(" "), approxWords: pj.words.filter((w) => w.approx).length,
    clips: pj.clips.map((c) => ({ score: c.score, start: c.start, end: c.end, title: c.title, text: c.text.slice(0, 120) })) };
  // Open the best clip, switch to Karaoke, check an exact frame, export, and download.
  await page.getByRole("button", { name: "Edit and export" }).first().click();
  await page.waitForSelector("text=Framing");
  await page.waitForFunction(() => !document.body.innerText.includes("Finding faces"), null, { timeout: 300000 });
  report.framing = await page.locator("text=/: (One clear face|Two faces|No face|No reliable|The output)/").first().innerText().catch(() => "");
  await page.getByRole("button", { name: "Karaoke" }).click();
  await page.getByRole("button", { name: "Check exact frame" }).click();
  await page.waitForSelector('img[alt="Exact frame rendered by FFmpeg"]', { timeout: 300000 });
  await page.screenshot({ path: join(outDir, "editor.png"), fullPage: true });
  const t1 = t();
  await page.getByRole("button", { name: "Export MP4" }).click();
  await page.waitForSelector("text=Ready and checked", { timeout: 30 * 60 * 1000 });
  report.steps.export_s = Math.round(t() - t1);
  report.exportLine = await page.locator("text=Ready and checked").innerText();
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download MP4" }).click()]);
  await dl.saveAs(join(outDir, "clip.mp4"));
  const [dl2] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download captions (SRT)" }).click()]);
  await dl2.saveAs(join(outDir, "clip.srt"));
  await page.screenshot({ path: join(outDir, "exported.png"), fullPage: true });
  // More clips, then delete and undo.
  await page.getByRole("button", { name: "All clips" }).click();
  await page.getByRole("button", { name: "More clips" }).click();
  report.moreClips = await page.locator(".toast").innerText();
  exitCode = report.errors.length ? 1 : 0;
} catch (e) {
  report.failure = String(e?.stack || e);
  await page.screenshot({ path: join(outDir, "failure.png"), fullPage: true }).catch(() => {});
  report.bodyText = (await page.locator("body").innerText().catch(() => "")).slice(0, 3000);
}
await writeFile(join(outDir, "report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();
server.close();
process.exit(exitCode);
