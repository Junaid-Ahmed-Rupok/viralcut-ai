// Basic mode: a rule-based scorer (questions, numbers, emphasis, pace, pauses, loudness).
import { meanLoudness } from "./audio.ts";
import { NEUTRAL, computeScore, scoreItems, type ScoreItem } from "./scoring.ts";
import type { Sentence, Word } from "./transcript.ts";

export const EMPHASIS = new Set([
  "never", "always", "secret", "mistake", "mistakes", "best", "worst", "actually", "truth", "shocking", "crazy",
  "important", "must", "wow", "amazing", "love", "hate", "biggest", "nobody", "everyone", "huge", "insane",
  "incredible", "terrible", "honestly", "literally", "problem", "wrong", "real", "really", "stop", "change",
  "free", "money", "fail", "failed", "success", "powerful", "simple", "easy", "hard", "dangerous", "surprising",
  "কখনো", "কখনোই", "সবসময়", "গোপন", "ভুল", "সেরা", "সত্যি", "আসলে", "গুরুত্বপূর্ণ", "অবিশ্বাস্য", "ভয়ংকর",
  "দারুণ", "অসাধারণ", "সমস্যা", "টাকা", "সহজ", "কঠিন", "বিপদ", "ভালোবাসা", "ঘৃণা", "সফল", "ব্যর্থ",
]);
const CURIOUS = new Set(["why", "how", "what", "secret", "imagine", "if", "nobody", "discover", "reason", "কেন", "কিভাবে", "কীভাবে", "কী", "রহস্য", "ভাবুন", "যদি"]);
const USEFUL = new Set(["how", "step", "steps", "tip", "tips", "because", "means", "example", "first", "second", "rule", "way", "method", "learn", "should", "use", "কারণ", "উপায়", "নিয়ম", "শিখুন", "উদাহরণ", "প্রথম", "দ্বিতীয়"]);
const CONNECTORS = new Set(["and", "but", "so", "because", "that", "it", "this", "he", "she", "they", "which", "then", "also", "or", "আর", "কিন্তু", "তাই", "কারণ", "তারপর", "এটা", "সে", "তারা", "এবং"]);
const STORY = new Set(["i", "my", "me", "when", "once", "remember", "আমি", "আমার", "যখন", "একবার", "মনে"]);
const NUMBER = /\d|[০-৯]|\b(one|two|three|four|five|six|seven|eight|nine|ten|hundred|thousand|million|percent)\b/gi;

export function tokens(text: string): string[] {
  return text.toLowerCase().split(/[^\p{L}\p{M}\p{N}_]+/u).filter(Boolean);
}
const cap = (x: number) => Math.max(0, Math.min(5, x));
const count = (re: RegExp, t: string) => (t.match(re) || []).length;
const capitalize = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

export function rateRange(sents: Sentence[], words: Word[], first: number, last: number, loud: Float32Array | null,
  loudMedian: number, audience = ""): [Record<string, number>, Record<string, string>] {
  const seg = sents.slice(first, last + 1);
  const text = seg.map((s) => s.text).join(" ");
  const toks = tokens(text);
  const n = Math.max(1, toks.length);
  const dur = Math.max(0.5, seg[seg.length - 1].end - seg[0].start);
  const firstToks = tokens(seg[0].text);
  const lastText = seg[seg.length - 1].text.trim();
  const questions = count(/[?？]/g, text);
  const numbers = count(NUMBER, text);
  const emph = toks.filter((t) => EMPHASIS.has(t)).length;
  const curious = toks.filter((t) => CURIOUS.has(t)).length;
  const useful = toks.filter((t) => USEFUL.has(t)).length;
  const story = toks.filter((t) => STORY.has(t)).length;
  const excl = count(/!/g, text);
  const pace = n / dur;
  const ws = words.slice(seg[0].w0, seg[seg.length - 1].w1 + 1);
  let pauses = 0;
  for (let i = 1; i < ws.length; i++) if (ws[i].s - ws[i - 1].e > 0.6) pauses++;
  const lv = loud && loud.length ? meanLoudness(loud, seg[0].start, seg[seg.length - 1].end) : loudMedian;
  const louder = lv - loudMedian;
  const r: Record<string, number> = {};
  const why: Record<string, string> = {};
  const hook: string[] = [];
  if (seg[0].text.includes("?")) hook.push("opens with a question");
  if (new RegExp(NUMBER.source, "i").test(seg[0].text)) hook.push("opens with a number");
  if (firstToks.some((t) => EMPHASIS.has(t))) hook.push("strong word in the first line");
  if (firstToks.length && ["you", "imagine", "আপনি", "তুমি", "ভাবুন"].includes(firstToks[0])) hook.push("speaks to the viewer");
  r.hook = cap(1.5 + 1.2 * hook.length);
  why.hook = hook.length ? capitalize(hook.join(", ")) : "Plain opening line";
  const dep = firstToks.length > 0 && CONNECTORS.has(firstToks[0]);
  r.standalone = dep ? 2 : 4;
  why.standalone = dep ? `Starts with '${firstToks[0]}', which may need earlier context` : "Starts a fresh sentence";
  const endsQ = lastText.endsWith("?");
  const endsTerm = /[.!।]$/.test(lastText);
  r.complete = endsQ ? 1.5 : endsTerm ? 4 : 2.5;
  why.complete = endsQ ? "Ends on an open question" : endsTerm ? "Ends on a finished sentence" : "Ending punctuation is unclear";
  const lastToks = tokens(lastText);
  const punchy = lastToks.length > 0 && lastToks.length <= 12;
  const endEmph = lastToks.some((t) => EMPHASIS.has(t)) || lastText.endsWith("!");
  r.ending = cap(2 + (punchy ? 1.5 : 0) + (endEmph ? 1.5 : 0));
  why.ending = punchy && endEmph ? "Short, strong last line" : punchy ? "Short last line" : endEmph ? "Strong word at the end" : "Long or plain last line";
  r.emotion = cap(1 + (8 * (emph + excl)) / n + Math.max(0, louder) / 3);
  why.emotion = `${emph} strong words, ${excl} exclamations, ${louder >= 0 ? "+" : ""}${louder.toFixed(1)} dB versus the video's usual level`;
  r.useful = cap(1 + (10 * useful) / n + 0.6 * numbers);
  why.useful = `${useful} explaining words, ${numbers} numbers`;
  r.curiosity = cap(1 + 1.2 * questions + (8 * curious) / n);
  why.curiosity = `${questions} questions, ${curious} curiosity words`;
  const quotable = seg.some((s) => { const t = tokens(s.text); return t.length >= 6 && t.length <= 20 && t.some((x) => EMPHASIS.has(x)); });
  r.shareable = cap(2 + (quotable ? 2 : 0) + (story ? 1 : 0));
  why.shareable = (quotable ? "Has a short quotable line" : "No clear quotable line") + (story ? ", tells a personal story" : "");
  if (audience.trim()) {
    const aud = new Set(tokens(audience));
    const hit = new Set(toks.filter((t) => aud.has(t))).size;
    r.audience = cap(2 + 1.5 * hit);
    why.audience = `${hit} words match your audience description`;
  } else {
    r.audience = NEUTRAL;
    why.audience = "No target audience given, so this is neutral";
  }
  if (pace >= 2 && pace <= 4) r.hook = cap(r.hook + 0.3);
  if (pauses > 3) { r.standalone = cap(r.standalone - 0.5); why.standalone += `; ${pauses} long pauses`; }
  return [r, why];
}

export function candidateWindows(sents: Sentence[], lo: number, _hi: number, target: number | null): [number, number][] {
  const aim = target ?? 35;
  const out: [number, number][] = [];
  for (let i = 0; i < sents.length; i++) {
    let j = i;
    while (j + 1 < sents.length && sents[j].end - sents[i].start < aim) j++;
    if (sents[j].end - sents[i].start >= lo * 0.6) out.push([i, j]);
  }
  return out;
}

export interface Scored { first: number; last: number; score: number; items: ScoreItem[] }
export function scoreWindow(sents: Sentence[], words: Word[], first: number, last: number, loud: Float32Array | null,
  loudMedian: number, audience: string): Scored {
  const [ratings, reasons] = rateRange(sents, words, first, last, loud, loudMedian, audience);
  return { first, last, score: computeScore(ratings), items: scoreItems(ratings, reasons) };
}

export function ruleCandidates(sents: Sentence[], words: Word[], lo: number, hi: number, target: number | null,
  loud: Float32Array | null, loudMedian: number, audience: string): { first: number; last: number }[] {
  const scored = candidateWindows(sents, lo, hi, target).map(([a, b]) => scoreWindow(sents, words, a, b, loud, loudMedian, audience));
  scored.sort((x, y) => y.score - x.score);
  const used: [number, number][] = [];
  const out: { first: number; last: number }[] = [];
  for (const sc of scored) {
    const a = sc.first, b = sc.last;
    if (used.some(([u0, u1]) => !(b < u0 || a > u1) && Math.min(b, u1) - Math.max(a, u0) + 1 > 0.3 * (b - a + 1))) continue;
    used.push([a, b]);
    out.push({ first: a, last: b });
    if (out.length >= 30) break;
  }
  return out;
}
