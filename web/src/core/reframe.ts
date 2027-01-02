// Vertical framing: a smooth camera path that follows a face, holds still in a dead zone, moves at a limited
// speed and jumps only at scene cuts. One layout per clip: follow, split, blur (full frame) or centre.
export const DEAD_ZONE = 0.05;
export const MAX_SPEED = 0.3;
export const LAYOUTS = ["follow", "split", "blur", "centre"] as const;
export type Layout = (typeof LAYOUTS)[number];
export const LAYOUT_LABELS: Record<Layout, string> = { follow: "Follow the face", split: "Split screen", blur: "Full frame", centre: "Centre crop" };

export interface Face { cx: number; cy: number; w: number; h: number; score: number } // normalised to the source frame
export interface Sample { t: number; faces: Face[]; cut: boolean; edge: number; motion: number }
export interface Plan { layout: Layout; why: string; confidence: number; path: [number, number][]; split: [number, number, number][] }

export function fillTrack(xs: (number | null)[]): (number | null)[] {
  const out = [...xs];
  const known = out.map((v, i) => (v === null ? -1 : i)).filter((i) => i >= 0);
  if (!known.length) return out;
  for (let i = 0; i < out.length; i++) {
    if (out[i] !== null) continue;
    const prev = [...known].reverse().find((k) => k < i);
    const nxt = known.find((k) => k > i);
    if (prev !== undefined && nxt !== undefined) out[i] = out[prev]! + ((out[nxt]! - out[prev]!) * (i - prev)) / (nxt - prev);
    else out[i] = out[(prev ?? nxt)!];
  }
  return out;
}

/** Returns [t, cropLeft] pairs, normalised 0..1 across the source width. Jumps straight to the target at a cut. */
export function smoothPath(times: number[], targets: number[], cropW: number, cuts: boolean[] = [], deadZone = DEAD_ZONE, maxSpeed = MAX_SPEED): [number, number][] {
  if (!times.length) return [];
  const half = cropW / 2, lo = half, hi = 1 - half;
  const clamp = (v: number) => Math.min(hi, Math.max(lo, v));
  let cur = clamp(targets[0]);
  const out: [number, number][] = [[times[0], round5(cur - half)]];
  let moving = false;
  for (let i = 1; i < times.length; i++) {
    const dt = Math.max(1e-3, times[i] - times[i - 1]);
    const tgt = clamp(targets[i]);
    if (cuts[i]) { cur = tgt; moving = false; out.push([times[i], round5(cur - half)]); continue; }
    const diff = tgt - cur;
    if (!moving && Math.abs(diff) > deadZone) moving = true;
    else if (moving && Math.abs(diff) < deadZone * 0.3) moving = false;
    if (moving) { const step = Math.min(Math.abs(diff) * 0.35, maxSpeed * dt); cur += diff > 0 ? step : -step; }
    cur = clamp(cur);
    out.push([times[i], round5(cur - half)]);
  }
  return out;
}
const round5 = (x: number) => Math.round(x * 1e5) / 1e5;
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };

export function planClip(samples: Sample[], srcW: number, srcH: number, outW: number, outH: number, override?: Layout | null): Plan {
  const cropW = Math.min(1, (srcH * outW) / outH / Math.max(1, srcW));
  const n = Math.max(1, samples.length);
  const one = samples.filter((s) => s.faces.length === 1).length / n;
  const two = samples.filter((s) => s.faces.length >= 2).length / n;
  const anyFace = samples.filter((s) => s.faces.length).length / n;
  const edge = samples.reduce((a, s) => a + s.edge, 0) / n;
  const motion = samples.reduce((a, s) => a + s.motion, 0) / n;
  const srcAspect = srcW / Math.max(1, srcH), outAspect = outW / outH;
  const splitFaces = (): [number, number, number][] => {
    const pairs = samples.filter((s) => s.faces.length >= 2);
    if (!pairs.length) return [];
    const L = pairs.map((s) => s.faces[0]), R = pairs.map((s) => s.faces[1]);
    return [[median(L.map((f) => f.cx)), median(L.map((f) => f.cy)), median(L.map((f) => f.h))],
            [median(R.map((f) => f.cx)), median(R.map((f) => f.cy)), median(R.map((f) => f.h))]];
  };
  let p: Plan;
  if (outAspect >= srcAspect * 0.98) p = { layout: "blur", confidence: 1, why: "The output is as wide as the source, so the full frame is shown", path: [], split: [] };
  else if (two >= 0.5) p = { layout: "split", confidence: 0.6, why: "Two faces, so both are shown (guessing the speaker would be unreliable)", path: [], split: splitFaces() };
  else if (one >= 0.5 || anyFace >= 0.6) p = { layout: "follow", confidence: anyFace, why: "One clear face, so the crop follows it", path: [], split: [] };
  else if (edge > 14 || motion > 18 || srcAspect > 2) p = { layout: "blur", confidence: 0.6, why: "No reliable subject (screen recording or wide action), so the full frame is shown", path: [], split: [] };
  else p = { layout: "centre", confidence: 0.5, why: "No face found, so the crop stays centred", path: [], split: [] };
  if (override && override !== p.layout) {
    p = { ...p, layout: override, why: "Layout chosen by you" };
    if (override === "split") p.split = splitFaces();
  }
  if (p.layout === "follow") {
    const xs = fillTrack(samples.map((s) => (s.faces.length ? s.faces.reduce((a, f) => (f.w > a.w ? f : a)).cx : null)));
    if (xs.length && xs.every((v) => v !== null)) p.path = smoothPath(samples.map((s) => s.t), xs as number[], cropW, samples.map((s) => s.cut));
    else p = { ...p, layout: "centre", why: "No face was found to follow, so the crop stays centred" };
  }
  if (p.layout === "split" && p.split.length < 2) p = { ...p, layout: "centre", why: "Not enough two-face frames for a split screen" };
  if (p.layout === "centre") p.path = [[0, round5((1 - cropW) / 2)]];
  return p;
}

/** FFmpeg filter graph from [0:v] to [v] for a plan. */
export function cropFilter(p: Plan, srcW: number, srcH: number, W: number, H: number, nudge = 0): string {
  const cropWpx = Math.min(srcW, Math.round((srcH * W) / H / 2) * 2);
  const cropHpx = Math.min(srcH, Math.round((cropWpx * H) / W / 2) * 2);
  const y0 = Math.floor((srcH - cropHpx) / 2);
  if (p.layout === "follow" || p.layout === "centre") {
    const xn = p.path.length ? p.path[0][1] : (1 - cropWpx / srcW) / 2;
    const x0 = Math.floor(Math.max(0, Math.min(srcW - cropWpx, (xn + nudge) * srcW)));
    const cmd = p.layout === "follow" && p.path.length > 1 ? "sendcmd=f=crop.cmd," : "";
    return `[0:v]${cmd}crop@vc=w=${cropWpx}:h=${cropHpx}:x=${x0}:y=${y0},scale=${W}:${H}:flags=bicubic,setsar=1[v]`;
  }
  if (p.layout === "split") {
    const ph = Math.floor(H / 2);
    const parts = p.split.slice(0, 2).map(([cx, cy, fh], i) => {
      let phSrc = Math.floor(Math.max(0.35 * srcH, Math.min(0.95 * srcH, fh * srcH * 2.8)) / 2) * 2;
      let pwSrc = Math.round((phSrc * W) / ph / 2) * 2;
      if (pwSrc > srcW) { pwSrc = Math.floor(srcW / 2) * 2; phSrc = Math.round((pwSrc * ph) / W / 2) * 2; }
      const x = Math.floor(Math.max(0, Math.min(srcW - pwSrc, cx * srcW - pwSrc / 2)));
      const y = Math.floor(Math.max(0, Math.min(srcH - phSrc, cy * srcH - phSrc * 0.42)));
      return `[s${i}]crop=${pwSrc}:${phSrc}:${x}:${y},scale=${W}:${ph}:flags=bicubic,setsar=1[p${i}]`;
    });
    return `[0:v]split=2[s0][s1];${parts.join(";")};[p0][p1]vstack=inputs=2,setsar=1[v]`;
  }
  const bw = Math.max(2, Math.floor(W / 4 / 2) * 2), bh = Math.max(2, Math.floor(H / 4 / 2) * 2);
  return `[0:v]split=2[b][f];[b]scale=${bw}:${bh}:force_original_aspect_ratio=increase,crop=${bw}:${bh},boxblur=12:2,eq=brightness=-0.06,scale=${W}:${H}[bb];` +
    `[f]scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=bicubic[ff];[bb][ff]overlay=(W-w)/2:(H-h)/2,setsar=1[v]`;
}

export function sendcmd(p: Plan, srcW: number, srcH: number, W: number, H: number, nudge = 0): string {
  const cropWpx = Math.min(srcW, Math.round((srcH * W) / H / 2) * 2);
  const lines: string[] = [];
  let last = -1;
  for (const [t, xn] of p.path) {
    const x = Math.floor(Math.max(0, Math.min(srcW - cropWpx, (xn + nudge) * srcW)));
    if (x !== last) { lines.push(`${t.toFixed(3)} crop@vc x ${x};`); last = x; }
  }
  return lines.join("\n") + "\n";
}

/** Face boxes in output pixels, for keeping captions off faces. */
export function faceBoxesOut(samples: Sample[], p: Plan, srcW: number, srcH: number, W: number, H: number): [number, number, number, number, number, number][] {
  if (p.layout !== "follow" && p.layout !== "centre") return [];
  const cropW = Math.min(1, (srcH * W) / H / Math.max(1, srcW));
  const out: [number, number, number, number, number, number][] = [];
  for (const s of samples) {
    const left = p.path.reduce((best, q) => (Math.abs(q[0] - s.t) < Math.abs(best[0] - s.t) ? q : best), p.path[0])[1];
    for (const f of s.faces) {
      const x0 = ((f.cx - f.w / 2 - left) / cropW) * W, x1 = ((f.cx + f.w / 2 - left) / cropW) * W;
      if (x1 < 0 || x0 > W) continue;
      out.push([s.t - 0.25, s.t + 0.25, x0, (f.cy - f.h / 2) * H, x1, (f.cy + f.h / 2) * H]);
    }
  }
  return out;
}
