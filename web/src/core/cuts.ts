// Cut rules: whole sentences, small padding, snapped to silence, no duplicates.
import type { Sentence, Word } from "./transcript.ts";

export const PAD = 0.2;
const SNAP = 0.3;
export const AUTO_MIN = 15, AUTO_MAX = 90;
const TERMINAL = /[.!।॥…]["'”’)\]]*$/;
const QUESTION = /[?？]["'”’)\]]*$/;

export interface Cut { first: number; last: number; start: number; end: number; notes: string[] }
export type Length = "auto" | number;

export function lengthBounds(length: Length): [number, number, number | null] {
  if (length === "auto") return [AUTO_MIN, AUTO_MAX, null];
  return [length * 0.8, length * 1.2, length];
}
const span = (s: Sentence[], a: number, b: number) => s[b].end - s[a].start;

export function completeThought(s: Sentence[], first: number, last: number, maxExtra = 3): number {
  let extra = 0;
  while (last + 1 < s.length && extra < maxExtra) {
    const t = s[last].text.trim();
    if (QUESTION.test(t) || !TERMINAL.test(t)) { last++; extra++; continue; }
    break;
  }
  return last;
}

export function fitLength(s: Sentence[], first: number, last: number, lo: number, hi: number, target: number | null): [number, number, string[]] {
  const notes: string[] = [];
  const n = s.length;
  let guard = 0;
  while (span(s, first, last) < lo && guard++ < 400) {
    if (last + 1 < n && (first === 0 || span(s, first, last + 1) <= hi)) last++;
    else if (first > 0 && span(s, first - 1, last) <= hi) first--;
    else if (last + 1 < n) last++;
    else if (first > 0) first--;
    else break;
  }
  if (target === null && span(s, first, last) < lo) notes.push("shorter than 15 seconds because the video is short");
  guard = 0;
  while (span(s, first, last) > hi && last > first && guard++ < 400) {
    const cand = last - 1;
    const t = s[cand].text.trim();
    if (TERMINAL.test(t) && !QUESTION.test(t) && span(s, first, cand) >= lo * 0.6) last = cand;
    else if (first < last) first++;
    else break;
  }
  if (span(s, first, last) > hi) notes.push("longer than the chosen length to keep sentences whole");
  if (target !== null) {
    let best: [number, number, number] = [Math.abs(span(s, first, last) - target), first, last];
    for (let a = Math.max(0, first - 2); a <= first; a++)
      for (let b = last; b < Math.min(n, last + 3); b++) {
        const sp = span(s, a, b);
        if (sp >= lo && sp <= hi && Math.abs(sp - target) < best[0]) best = [Math.abs(sp - target), a, b];
      }
    [, first, last] = best;
  }
  return [first, last, notes];
}

function snap(t: number, loLimit: number, hiLimit: number, sil: [number, number][]): number {
  let best = t, bestD = SNAP + 1;
  for (const [a, b] of sil) {
    if (b < t - SNAP || a > t + SNAP) continue;
    const p = Math.min(Math.max(t, a), b);
    if (p >= loLimit && p <= hiLimit && Math.abs(p - t) < bestD) { best = p; bestD = Math.abs(p - t); }
  }
  return Math.max(loLimit, Math.min(hiLimit, best));
}
const r3 = (x: number) => Math.round(x * 1000) / 1000;

export function makeCut(s: Sentence[], words: Word[], first: number, last: number, length: Length,
  sil: [number, number][], mediaDuration: number): Cut {
  const [lo, hi, target] = lengthBounds(length);
  last = completeThought(s, first, last);
  let notes: string[];
  [first, last, notes] = fitLength(s, first, last, lo, hi, target);
  const sf = s[first], sl = s[last];
  const prevEnd = sf.w0 > 0 ? words[sf.w0 - 1].e : 0;
  const nextStart = sl.w1 + 1 < words.length ? words[sl.w1 + 1].s : mediaDuration;
  const start = snap(sf.start - PAD, Math.max(0, prevEnd + 0.02), sf.start, sil);
  const end = snap(sl.end + PAD, sl.end, Math.min(mediaDuration, Math.max(sl.end, nextStart - 0.02)), sil);
  return { first, last, start: r3(start), end: r3(end), notes };
}

export function overlapRatio(a: [number, number], b: [number, number]): number {
  const inter = Math.max(0, Math.min(a[1], b[1]) - Math.max(a[0], b[0]));
  return inter / Math.max(1e-6, Math.min(a[1] - a[0], b[1] - b[0]));
}
const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{M}\p{N}_]+/gu, " ").trim();

function ratio(a: string, b: string): number {
  // Similarity of two strings by longest-common-subsequence over words, 0..1.
  const x = a.split(" "), y = b.split(" ");
  const dp = new Array(y.length + 1).fill(0);
  for (let i = 1; i <= x.length; i++) {
    let prev = 0;
    for (let j = 1; j <= y.length; j++) {
      const tmp = dp[j];
      dp[j] = x[i - 1] === y[j - 1] ? prev + 1 : Math.max(dp[j], dp[j - 1]);
      prev = tmp;
    }
  }
  return (2 * dp[y.length]) / Math.max(1, x.length + y.length);
}

export function similarText(a: string, b: string): boolean {
  const na = norm(a), nb = norm(b);
  if (!na || !nb) return false;
  if (ratio(na, nb) >= 0.85) return true;
  const sa = new Set(na.split(" ")), sb = new Set(nb.split(" "));
  const inter = [...sa].filter((w) => sb.has(w)).length;
  return inter / Math.max(1, Math.min(sa.size, sb.size)) >= 0.9 && Math.min(sa.size, sb.size) >= 6;
}

export interface Spanned { start: number; end: number; score: number; text?: string }
/** Keep the higher-scoring of any pair overlapping more than 20 percent, or saying nearly the same. Existing clips always win. */
export function dedupe<T extends Spanned>(items: T[], existing: Spanned[] = []): T[] {
  const kept: T[] = [];
  for (const it of [...items].sort((a, b) => b.score - a.score)) {
    const clash = [...existing, ...kept].some((k) => overlapRatio([it.start, it.end], [k.start, k.end]) > 0.2 || similarText(it.text || "", k.text || ""));
    if (!clash) kept.push(it);
  }
  return kept;
}
