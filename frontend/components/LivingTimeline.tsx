"use client";

// The Living Timeline: the real waveform of the user's video with one glowing
// playhead. It draws itself on import, fills as analysis reaches each part,
// lights up highlights as they are found, and becomes the editor's timeline.

import { useCallback, useEffect, useRef, useState } from "react";
import { timecode } from "@/lib/format";

export interface Highlight {
  start: number;
  end: number;
  score?: number;
  active?: boolean;
  id?: string;
}

interface Props {
  peaks: number[];
  duration: number;
  view?: [number, number];
  filled?: number; // seconds analysed so far; undefined = all
  highlights?: Highlight[];
  playhead?: number | null;
  selection?: { start: number; end: number } | null;
  onSelectionChange?: (s: { start: number; end: number }, done: boolean) => void;
  onSeek?: (t: number) => void;
  onHighlightClick?: (h: Highlight) => void;
  height?: number;
  label: string;
  live?: boolean;
}

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "#888";
}

function reducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function LivingTimeline({
  peaks,
  duration,
  view,
  filled,
  highlights = [],
  playhead,
  selection,
  onSelectionChange,
  onSeek,
  onHighlightClick,
  height = 96,
  label,
  live,
}: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(600);
  const [reveal, setReveal] = useState(peaks.length ? 0 : 1);
  const drawnFor = useRef(0);
  const drag = useRef<null | "start" | "end" | "seek">(null);
  const [v0, v1] = view ?? [0, duration || 1];
  const span = Math.max(0.001, v1 - v0);

  // The waveform draws itself once, when its real peaks arrive.
  useEffect(() => {
    if (!peaks.length || drawnFor.current === peaks.length) return;
    drawnFor.current = peaks.length;
    if (reducedMotion()) {
      setReveal(1);
      return;
    }
    const t0 = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / 700);
      setReveal(1 - Math.pow(1 - p, 3));
      if (p < 1) raf = requestAnimationFrame(step);
    };
    setReveal(0);
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [peaks.length]);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(Math.max(100, el.clientWidth)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const x = useCallback((t: number) => ((t - v0) / span) * width, [v0, span, width]);
  const tAt = useCallback((px: number) => Math.max(0, Math.min(duration, v0 + (px / width) * span)), [v0, span, width, duration]);

  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(width * dpr);
    c.height = Math.round(height * dpr);
    const g = c.getContext("2d");
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, width, height);
    const wave = cssVar("--wave");
    const liveC = cssVar("--live");
    const prim = cssVar("--primary");
    const text2 = cssVar("--text-2");
    const mid = height / 2;

    // Highlights glow behind the waveform.
    for (const h of highlights) {
      const a = Math.max(0, x(h.start));
      const b = Math.min(width, x(h.end));
      if (b <= 0 || a >= width) continue;
      g.fillStyle = prim + (h.active ? "55" : "30");
      g.beginPath();
      g.roundRect(a, 4, Math.max(2, b - a), height - 8, 6);
      g.fill();
    }

    const bar = 3;
    const gap = 1;
    const n = Math.floor(width / (bar + gap));
    const fillT = filled ?? duration;
    const revealX = reveal * width;
    for (let i = 0; i < n; i++) {
      const px = i * (bar + gap);
      if (px > revealX) break;
      const t = tAt(px + bar / 2);
      const idx = Math.floor((t / Math.max(0.001, duration)) * peaks.length);
      const p = peaks.length ? (peaks[Math.min(peaks.length - 1, Math.max(0, idx))] ?? 0) : 0.05;
      const h = Math.max(2, p * (height - 16));
      const inHl = highlights.some((hl) => t >= hl.start && t <= hl.end);
      g.fillStyle = inHl ? prim : t <= fillT ? liveC : wave;
      g.globalAlpha = t <= fillT || inHl ? 0.95 : 0.6;
      g.fillRect(px, mid - h / 2, bar, h);
    }
    g.globalAlpha = 1;

    // Live edge: where analysis is right now.
    if (live && filled !== undefined && filled < duration) {
      const fx = x(filled);
      g.strokeStyle = liveC;
      g.lineWidth = 2;
      g.shadowColor = liveC;
      g.shadowBlur = 12;
      g.beginPath();
      g.moveTo(fx, 2);
      g.lineTo(fx, height - 2);
      g.stroke();
      g.shadowBlur = 0;
    }

    if (selection) {
      g.fillStyle = "rgba(0,0,0,0.45)";
      g.fillRect(0, 0, Math.max(0, x(selection.start)), height);
      g.fillRect(x(selection.end), 0, width - x(selection.end), height);
      g.strokeStyle = prim;
      g.lineWidth = 2;
      g.strokeRect(x(selection.start), 1, x(selection.end) - x(selection.start), height - 2);
    }

    if (playhead !== null && playhead !== undefined && playhead >= v0 && playhead <= v1) {
      const px = x(playhead);
      g.strokeStyle = "#ffffff";
      g.shadowColor = liveC;
      g.shadowBlur = 14;
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(px, 0);
      g.lineTo(px, height);
      g.stroke();
      g.shadowBlur = 0;
    }
    g.fillStyle = text2;
    g.font = "11px Inter, sans-serif";
    g.fillText(timecode(v0), 4, height - 4);
    const end = timecode(v1);
    g.fillText(end, width - g.measureText(end).width - 4, height - 4);
  }, [width, height, peaks, duration, filled, highlights, playhead, selection, reveal, x, tAt, v0, v1, live]);

  const pointer = (e: React.PointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const t = tAt(e.clientX - r.left);
    if (e.type === "pointerdown") {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      if (selection && onSelectionChange) {
        const ds = Math.abs(x(selection.start) - (e.clientX - r.left));
        const de = Math.abs(x(selection.end) - (e.clientX - r.left));
        if (Math.min(ds, de) < 12) {
          drag.current = ds < de ? "start" : "end";
          return;
        }
      }
      const hit = highlights.find((h) => t >= h.start && t <= h.end);
      if (hit && onHighlightClick) onHighlightClick(hit);
      drag.current = "seek";
      onSeek?.(t);
    } else if (e.type === "pointermove" && drag.current) {
      if (drag.current === "seek") onSeek?.(t);
      else if (selection && onSelectionChange) {
        const s = drag.current === "start" ? { start: Math.min(t, selection.end - 1), end: selection.end } : { start: selection.start, end: Math.max(t, selection.start + 1) };
        onSelectionChange(s, false);
      }
    } else if (e.type === "pointerup") {
      if ((drag.current === "start" || drag.current === "end") && selection && onSelectionChange) onSelectionChange(selection, true);
      drag.current = null;
    }
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (playhead === null || playhead === undefined || !onSeek) return;
    const step = e.shiftKey ? 5 : 1;
    if (e.key === "ArrowRight") onSeek(Math.min(duration, playhead + step));
    else if (e.key === "ArrowLeft") onSeek(Math.max(0, playhead - step));
    else return;
    e.preventDefault();
  };

  return (
    <div ref={wrap} className="relative w-full select-none" style={{ height }}>
      <canvas
        ref={canvas}
        style={{ width: "100%", height }}
        className="block cursor-pointer touch-none rounded-xl"
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(playhead ?? 0)}
        aria-valuetext={`${timecode(playhead ?? 0)} of ${timecode(duration)}`}
        onPointerDown={pointer}
        onPointerMove={pointer}
        onPointerUp={pointer}
        onKeyDown={onKey}
      />
    </div>
  );
}
