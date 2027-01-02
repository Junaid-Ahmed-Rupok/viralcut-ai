// Turns a transcript and loudness into scored clips (Basic mode), or picks action moments when there is no speech.
import { loudnessCurve, percentile, silences } from "./audio.ts";
import { findActionMoments, loudnessPerSecond } from "./action.ts";
import { dedupe, lengthBounds, makeCut, type Length } from "./cuts.ts";
import { ruleCandidates, scoreWindow } from "./rules.ts";
import type { ScoreItem } from "./scoring.ts";
import { ruleTitles } from "./titles.ts";
import { buildSentences, textBetween, type Word } from "./transcript.ts";

export const MIN_SCORE = { basic: 42, action: 30 } as const;
export type Mode = "basic" | "action";

export interface Clip {
  id: string; start: number; end: number; origStart: number; origEnd: number; first: number; last: number;
  text: string; score: number; items: ScoreItem[]; mode: Mode; notes: string[];
  title: string; titleOptions: string[]; hooks: string[]; description: string; hashtags: string[];
  deleted?: boolean;
}

export interface AnalyzeInput {
  words: Word[]; samples: Float32Array | null; duration: number; length: Length; audience: string;
  maxClips?: number; existing?: { start: number; end: number; score: number; text?: string }[];
  motion?: Float32Array; scenes?: Float32Array;
}

let counter = 0;
const newId = () => `c${Date.now().toString(36)}${(counter++).toString(36)}`;

/** Is there enough speech for the speech path? */
export function hasSpeech(words: Word[], duration: number): boolean {
  return words.length >= Math.max(12, duration / 30);
}

export function analyzeSpeech(inp: AnalyzeInput): { clips: Clip[]; notes: string[] } {
  const notes: string[] = [];
  const sents = buildSentences(inp.words);
  const curve = inp.samples ? loudnessCurve(inp.samples) : new Float32Array(0);
  const sil = silences(curve);
  const median = curve.length ? percentile(curve, 50) : -30;
  const [lo, hi, target] = lengthBounds(inp.length);
  const cands = ruleCandidates(sents, inp.words, lo, hi, target, curve, median, inp.audience);
  const scored = cands.map((c) => {
    const cut = makeCut(sents, inp.words, c.first, c.last, inp.length, sil, inp.duration);
    const res = scoreWindow(sents, inp.words, cut.first, cut.last, curve, median, inp.audience);
    return { ...cut, text: textBetween(sents, cut.first, cut.last), score: res.score, items: res.items };
  });
  const kept = dedupe(scored, inp.existing || []);
  let good = kept.filter((c) => c.score >= MIN_SCORE.basic);
  if (!good.length && kept.length && !(inp.existing || []).length) {
    good = kept.slice(0, 1);
    notes.push("No moment scored highly, so only the best one is shown.");
  }
  good = good.slice(0, inp.maxClips ?? 10);
  const clips = good.map((c) => {
    const t = ruleTitles(c.text);
    return {
      id: newId(), start: c.start, end: c.end, origStart: c.start, origEnd: c.end, first: c.first, last: c.last,
      text: c.text, score: c.score, items: c.items, mode: "basic" as Mode, notes: c.notes,
      title: t.titles[0] || "", titleOptions: t.titles, hooks: t.hooks, description: t.description, hashtags: t.hashtags,
    };
  });
  return { clips, notes };
}

export function analyzeAction(inp: AnalyzeInput): { clips: Clip[]; notes: string[] } {
  const curve = inp.samples ? loudnessCurve(inp.samples) : null;
  const loudSec = curve && curve.length ? loudnessPerSecond(curve, inp.duration) : null;
  const n = Math.ceil(inp.duration) + 1;
  const motion = inp.motion ?? new Float32Array(n);
  const scenes = inp.scenes ?? new Float32Array(n);
  const [lo, hi, target] = lengthBounds(inp.length);
  let found = findActionMoments(inp.duration, loudSec, motion, scenes, lo, hi, target, inp.maxClips ?? 8);
  const existing = inp.existing || [];
  found = found.filter((m) => !existing.some((e) => Math.min(m.end, e.end) - Math.max(m.start, e.start) > 0.2 * Math.min(m.end - m.start, e.end - e.start)));
  const good = found.filter((m) => m.score >= MIN_SCORE.action);
  const pick = good.length ? good : found.slice(0, 1);
  const clips = pick.map((m, i) => ({
    id: newId(), start: m.start, end: m.end, origStart: m.start, origEnd: m.end, first: -1, last: -1, text: "",
    score: m.score, items: m.items, mode: "action" as Mode, notes: [],
    title: `Action moment ${i + 1}`, titleOptions: [`Action moment ${i + 1}`], hooks: [], description: "", hashtags: [],
  }));
  return { clips, notes: ["Little or no speech was found, so these are action moments picked from loudness, motion and scene changes. They have no captions."] };
}
