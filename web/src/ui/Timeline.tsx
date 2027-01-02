// The Living Timeline: the real waveform of the video with one glowing playhead. It draws itself on import,
// fills as each part is processed, and lights up each moment as it is found.
import { useEffect, useRef, useState } from "react";

interface Props {
  peaks: number[]; duration: number; filled?: number; highlights?: [number, number][]; playhead?: number | null;
  view?: [number, number]; onSeek?: (t: number) => void; height?: number; label: string;
}
const css = (n: string) => getComputedStyle(document.documentElement).getPropertyValue(n).trim() || "#888";
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export function Timeline({ peaks, duration, filled, highlights = [], playhead, view, onSeek, height = 88, label }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const [w, setW] = useState(600);
  const [reveal, setReveal] = useState(1);
  const seen = useRef(0);
  const [v0, v1] = view ?? [0, duration || 1];

  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, Math.floor(e.contentRect.width))));
    if (wrap.current) ro.observe(wrap.current);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    if (!peaks.length || seen.current === peaks.length || reduced()) return;
    seen.current = peaks.length;
    const t0 = performance.now(); let raf = 0;
    const step = (now: number) => { const p = Math.min(1, (now - t0) / 700); setReveal(1 - (1 - p) ** 3); if (p < 1) raf = requestAnimationFrame(step); };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [peaks.length]);
  useEffect(() => {
    const c = cv.current; if (!c) return;
    const dpr = devicePixelRatio || 1;
    c.width = w * dpr; c.height = height * dpr;
    const g = c.getContext("2d")!; g.scale(dpr, dpr); g.clearRect(0, 0, w, height);
    const x = (t: number) => ((t - v0) / Math.max(0.001, v1 - v0)) * w;
    for (const [a, b] of highlights) { g.fillStyle = css("--primary") + "55"; g.fillRect(x(a), 0, Math.max(2, x(b) - x(a)), height); }
    const bars = Math.floor(w / 3), mid = height / 2;
    for (let i = 0; i < bars * reveal; i++) {
      const t = v0 + ((i + 0.5) / bars) * (v1 - v0);
      const pk = peaks.length ? peaks[Math.min(peaks.length - 1, Math.floor((t / Math.max(0.001, duration)) * peaks.length))] : 0.1;
      const h = Math.max(2, pk * (height - 10));
      g.fillStyle = filled === undefined || t <= filled ? css("--live") : css("--wave");
      g.fillRect(i * 3, mid - h / 2, 2, h);
    }
    const ph = playhead ?? filled;
    if (ph !== undefined && ph !== null && ph >= v0 && ph <= v1) {
      g.shadowColor = css("--live"); g.shadowBlur = 10; g.fillStyle = css("--text");
      g.fillRect(x(ph) - 1, 0, 2, height); g.shadowBlur = 0;
    }
  }, [w, height, peaks, filled, highlights, playhead, reveal, v0, v1, duration]);

  const seek = (clientX: number) => {
    if (!onSeek || !wrap.current) return;
    const r = wrap.current.getBoundingClientRect();
    onSeek(v0 + Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * (v1 - v0));
  };
  return (
    <div ref={wrap} style={{ width: "100%" }}>
      <canvas ref={cv} role={onSeek ? "slider" : "img"} aria-label={label} tabIndex={onSeek ? 0 : -1}
        aria-valuemin={onSeek ? v0 : undefined} aria-valuemax={onSeek ? v1 : undefined} aria-valuenow={onSeek ? playhead ?? v0 : undefined}
        onPointerDown={(e) => seek(e.clientX)}
        onKeyDown={(e) => { if (!onSeek) return; const p = playhead ?? v0; if (e.key === "ArrowRight") onSeek(Math.min(v1, p + 0.5)); if (e.key === "ArrowLeft") onSeek(Math.max(v0, p - 0.5)); }}
        style={{ width: w, height, display: "block", cursor: onSeek ? "pointer" : "default", borderRadius: 10 }} />
    </div>
  );
}
