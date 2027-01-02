// Action moments for video with little or no speech: loudness peaks, motion and scene changes only.
import { HOP, percentile } from "./audio.ts";
import type { ScoreItem } from "./scoring.ts";

export const ACTION_ITEMS: [string, string, number][] = [["loudness", "Loudness peaks", 40], ["motion", "Motion", 35], ["scenes", "Scene changes", 25]];

export function loudnessPerSecond(curve: Float32Array, duration: number): Float32Array {
  const n = Math.ceil(duration) + 1;
  const out = new Float32Array(n).fill(-60);
  const per = Math.round(1 / HOP);
  for (let s = 0; s < n; s++) {
    const seg = curve.subarray(s * per, (s + 1) * per);
    if (seg.length) out[s] = Math.max(...seg);
  }
  return out;
}
function norm01(a: Float32Array): Float32Array {
  if (!a.length) return a;
  const lo = percentile(a, 5), hi = percentile(a, 98);
  if (hi - lo < 1e-6) return new Float32Array(a.length);
  return a.map((v) => Math.max(0, Math.min(1, (v - lo) / (hi - lo))));
}

export interface ActionMoment { start: number; end: number; score: number; items: ScoreItem[] }

export function findActionMoments(duration: number, loudSec: Float32Array | null, motion: Float32Array, scenes: Float32Array,
  lo: number, _hi: number, target: number | null, maxClips = 8): ActionMoment[] {
  let length = target ?? Math.min(30, Math.max(lo, duration / 4));
  length = Math.max(Math.min(length, duration), 3);
  const n = motion.length;
  const L = new Float32Array(n).fill(-60);
  if (loudSec) L.set(loudSec.subarray(0, n));
  const nl = norm01(L), nm = norm01(motion);
  const sceneTimes: number[] = [];
  for (let i = 0; i < n; i++) if (scenes[i] > 0) sceneTimes.push(i);
  const hasAudio = !!loudSec && Math.max(...L) - Math.min(...L) > 3;
  const w = Math.round(length);
  const weightsA = { loudness: 40, motion: 35, scenes: 25 } as Record<string, number>;
  const weights = hasAudio ? weightsA : { loudness: 0, motion: 55, scenes: 45 } as Record<string, number>;
  const cands: [number, number, number, Record<string, number>][] = [];
  for (let s = 0; s < Math.max(1, n - w); s++) {
    const e = s + w;
    const peak = hasAudio ? Math.max(...nl.subarray(s, e)) : 0;
    const seg = nm.subarray(s, e);
    const mot = seg.length ? seg.reduce((a, b) => a + b, 0) / seg.length : 0;
    const sc = Math.min(1, scenes.subarray(s, e).reduce((a, b) => a + b, 0) / Math.max(1, w / 6));
    const ratings = { loudness: peak * 5, motion: mot * 5, scenes: sc * 5 };
    const score = Object.entries(ratings).reduce((t, [k, r]) => t + (r / 5) * weights[k], 0);
    cands.push([score, s, e, ratings]);
  }
  cands.sort((a, b) => b[0] - a[0]);
  const out: ActionMoment[] = [];
  for (const [score, s, e, ratings] of cands) {
    let start = s, end = Math.min(e, duration);
    const near = sceneTimes.find((t) => Math.abs(t - start) <= 2);
    if (near !== undefined) { const sh = near - start; start = Math.max(0, start + sh); end = Math.min(duration, end + sh); }
    if (out.some((o) => Math.min(end, o.end) - Math.max(start, o.start) > 0.2 * Math.min(end - start, o.end - o.start))) continue;
    const reasons: Record<string, string> = {
      loudness: hasAudio ? `Peak loudness is ${Math.round((ratings.loudness / 5) * 100)}% of the video's range` : "No sound track",
      motion: `Motion is ${Math.round((ratings.motion / 5) * 100)}% of the video's range`,
      scenes: `${scenes.subarray(s, e).reduce((a, b) => a + b, 0)} scene changes`,
    };
    const items = ACTION_ITEMS.map(([key, label]) => ({ key, label, weight: weights[key], rating: Math.round(ratings[key] * 10) / 10,
      points: Math.round((ratings[key] / 5) * weights[key] * 10) / 10, reason: reasons[key] }));
    out.push({ start: Math.round(start * 100) / 100, end: Math.round(end * 100) / 100, score: Math.round(score * 10) / 10, items });
    if (out.length >= maxClips) break;
  }
  return out;
}
