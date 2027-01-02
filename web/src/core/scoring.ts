// Clip score: the app does the maths. Score = sum of (rating / 5 x weight). An estimate, not a view prediction.
export const ITEMS: [string, string, number][] = [
  ["hook", "Opening hook", 20],
  ["standalone", "Makes sense on its own", 15],
  ["complete", "Complete thought or story", 15],
  ["ending", "Strong ending", 10],
  ["emotion", "Emotional intensity", 10],
  ["useful", "Useful information", 10],
  ["curiosity", "Curiosity", 10],
  ["shareable", "Shareability", 5],
  ["audience", "Fit with the target audience", 5],
];
export const NEUTRAL = 2.5;
export interface ScoreItem { key: string; label: string; weight: number; rating: number; points: number; reason: string }

export function clampRating(v: unknown): number {
  const f = Number(v);
  if (v === null || v === undefined || Number.isNaN(f)) return NEUTRAL;
  return Math.max(0, Math.min(5, f));
}
const r1 = (x: number) => Math.round(x * 10) / 10;

export function computeScore(ratings: Record<string, number>): number {
  let total = 0;
  for (const [k, , w] of ITEMS) total += (clampRating(ratings[k] ?? NEUTRAL) / 5) * w;
  return r1(total);
}
export function scoreItems(ratings: Record<string, number>, reasons: Record<string, string>): ScoreItem[] {
  return ITEMS.map(([key, label, weight]) => {
    const r = clampRating(ratings[key] ?? NEUTRAL);
    return { key, label, weight, rating: r1(r), points: r1((r / 5) * weight), reason: (reasons[key] || "").trim().slice(0, 200) };
  });
}
