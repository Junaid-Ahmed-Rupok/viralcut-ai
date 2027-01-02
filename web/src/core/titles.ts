// Titles, description, hashtags and hook lines built only from the clip's own words.
import { EMPHASIS, tokens } from "./rules.ts";

const STOP = new Set(["the", "a", "an", "and", "or", "but", "to", "of", "in", "on", "for", "is", "are", "was", "were", "it",
  "this", "that", "you", "i", "we", "they", "he", "she", "be", "with", "as", "at", "so", "if", "not", "do",
  "my", "your", "our", "me", "just", "like", "what", "how", "why", "when", "can", "will", "have", "has",
  "আর", "এবং", "এই", "যে", "কি", "না", "ও", "তো", "আমি", "আমরা", "তুমি", "আপনি", "এটা", "সে", "হয়", "করে"]);

export interface TitleSet { titles: string[]; hooks: string[]; description: string; hashtags: string[] }

export function tidy(t: string): string {
  const s = (t || "").replace(/\s*#[\p{L}\p{M}\p{N}_]+/gu, "").trim().replace(/\s+/g, " ");
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}
function short(s: string, n = 70): string {
  s = s.trim().replace(/^["']+|["']+$/g, "");
  if (s.length <= n) return s;
  const cut = s.slice(0, n);
  const sp = cut.lastIndexOf(" ");
  return (sp > 0 ? cut.slice(0, sp) : cut).replace(/[,;:]+$/, "") + "…";
}
const sentences = (text: string) => text.split(/(?<=[.!?।])\s+/).map((s) => s.trim()).filter(Boolean);

export function ruleTitles(text: string): TitleSet {
  const sents = sentences(text).length ? sentences(text) : [text];
  const toks = tokens(text).filter((t) => !STOP.has(t) && t.length > 2);
  const counts = new Map<string, number>();
  for (const t of toks) counts.set(t, (counts.get(t) || 0) + 1);
  const common = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([w]) => w);
  const question = sents.find((s) => /[?？]$/.test(s));
  const strongest = sents.reduce((best, s) => {
    const sc = (x: string) => tokens(x).filter((t) => EMPHASIS.has(t)).length * 10 - Math.abs(x.length - 60);
    return sc(s) > sc(best) ? s : best;
  }, sents[0]);
  const first = sents[0];
  const raw: string[] = [];
  if (question) raw.push(short(question));
  raw.push(short(strongest));
  const quote = `\u201c${short(strongest, 60).replace(/\.$/, "")}\u201d`;
  if (common.length) raw.push(short(`${common[0][0].toUpperCase()}${common[0].slice(1)}: ${first}`));
  raw.push(short(first));
  const seen: string[] = [], keys: string[] = [];
  for (const t of [...raw.map(tidy), quote]) {
    const k = t.toLowerCase().replace(/[^\p{L}\p{M}\p{N}_]+/gu, " ").trim().slice(0, 40);
    if (t && !keys.includes(k)) { seen.push(t); keys.push(k); }
  }
  const hooks = [...new Set([tidy(short(question || first, 60)), tidy(short(strongest, 60))])];
  return {
    titles: seen.slice(0, 5),
    hooks: hooks.slice(0, 2),
    description: tidy(short(sents.slice(0, 2).join(" "), 200)),
    hashtags: common.filter((w) => /^[\p{L}\p{M}\p{N}_]+$/u.test(w)).slice(0, 5).map((w) => "#" + w),
  };
}
