// Loudness and silence from 16 kHz mono samples.
export const HOP = 0.05;

export function loudnessCurve(samples: Float32Array, rate = 16000): Float32Array {
  const hop = Math.round(rate * HOP);
  const n = Math.floor(samples.length / hop);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let acc = 0;
    for (let j = i * hop; j < (i + 1) * hop; j++) acc += samples[j] * samples[j];
    const rms = Math.sqrt(acc / hop + 1e-12);
    out[i] = 20 * Math.log10(rms + 1e-9);
  }
  return out;
}

export function percentile(a: ArrayLike<number>, p: number): number {
  if (!a.length) return 0;
  const s = Array.from(a).sort((x, y) => x - y);
  const k = (s.length - 1) * (p / 100);
  const lo = Math.floor(k), hi = Math.ceil(k);
  return s[lo] + (s[hi] - s[lo]) * (k - lo);
}

export function silences(curve: Float32Array, thresholdDb?: number, minLen = 0.15): [number, number][] {
  if (!curve.length) return [];
  const th = thresholdDb ?? Math.max(-60, percentile(curve, 70) - 22);
  const out: [number, number][] = [];
  let i = 0;
  while (i < curve.length) {
    if (curve[i] < th) {
      let j = i;
      while (j < curve.length && curve[j] < th) j++;
      if ((j - i) * HOP >= minLen) out.push([i * HOP, j * HOP]);
      i = j;
    } else i++;
  }
  return out;
}

export function meanLoudness(curve: Float32Array, start: number, end: number): number {
  const a = Math.floor(start / HOP);
  const b = Math.max(a + 1, Math.floor(end / HOP));
  const seg = curve.subarray(a, b);
  if (!seg.length) return -60;
  let s = 0;
  for (const v of seg) s += v;
  return s / seg.length;
}

/** Peaks for drawing the waveform: max absolute sample per bucket, 0..1. */
export function peaks(samples: Float32Array, buckets: number): Float32Array {
  const out = new Float32Array(buckets);
  const per = Math.max(1, Math.floor(samples.length / buckets));
  for (let b = 0; b < buckets; b++) {
    let m = 0;
    for (let i = b * per; i < Math.min(samples.length, (b + 1) * per); i += 4) m = Math.max(m, Math.abs(samples[i]));
    out[b] = m;
  }
  let top = 0;
  for (const v of out) top = Math.max(top, v);
  if (top > 0) for (let b = 0; b < buckets; b++) out[b] /= top;
  return out;
}

/** Chunks of at most `maxLen` seconds, each cut at the quietest 50 ms after `minLen`, so no word is split. */
export function planChunks(samples: Float32Array, rate = 16000, minLen = 20, maxLen = 28): [number, number][] {
  const total = samples.length / rate;
  const curve = loudnessCurve(samples, rate);
  const out: [number, number][] = [];
  let a = 0;
  while (total - a > maxLen) {
    let best = a + maxLen, bestV = Infinity;
    for (let t = a + minLen; t < a + maxLen; t += HOP) {
      const v = curve[Math.floor(t / HOP)] ?? 0;
      if (v < bestV) { bestV = v; best = t; }
    }
    out.push([a, best]);
    a = best;
  }
  if (total - a > 0.05) out.push([a, total]);
  return out;
}
