// Words with timestamps, and sentences built from them. Ported from the desktop app.
export interface Word { w: string; s: number; e: number; approx?: boolean }
export interface Sentence { i: number; start: number; end: number; text: string; w0: number; w1: number }

const SENTENCE_END = /[.!?।॥…]+["'”’)\]]*$/;
const MAX_SENTENCE_WORDS = 40;
const PAUSE_BREAK = 1.0;
const MIN_PAUSE_WORDS = 4; // a pause alone never strands a short fragment

export function buildSentences(words: Word[]): Sentence[] {
  const out: Sentence[] = [];
  let cur: number[] = [];
  words.forEach((w, idx) => {
    cur.push(idx);
    const nxt = words[idx + 1];
    const gap = nxt ? nxt.s - w.e : 0;
    const paused = gap >= PAUSE_BREAK && cur.length >= MIN_PAUSE_WORDS;
    const ends = SENTENCE_END.test(w.w.trim()) || cur.length >= MAX_SENTENCE_WORDS || paused;
    if (ends || !nxt) {
      const text = cur.map((k) => words[k].w.trim()).join(" ").trim().replace(/\s+([,.!?;:।])/g, "$1");
      out.push({ i: out.length, start: words[cur[0]].s, end: words[cur[cur.length - 1]].e, text, w0: cur[0], w1: cur[cur.length - 1] });
      cur = [];
    }
  });
  return out;
}

export function textBetween(s: Sentence[], a: number, b: number): string {
  return s.slice(a, b + 1).map((x) => x.text).join(" ");
}

export function wordsInRange(words: Word[], start: number, end: number): Word[] {
  return words.filter((w) => w.e > start + 0.01 && w.s < end - 0.01);
}

/** Replace one sentence's words. Same word count keeps timing; otherwise times are shared and marked approximate. */
export function editSentence(words: Word[], sent: Sentence, newText: string): Word[] {
  const tokens = newText.split(/\s+/).filter(Boolean);
  const old = words.slice(sent.w0, sent.w1 + 1);
  let repl: Word[];
  if (tokens.length === old.length) {
    repl = old.map((w, i) => ({ ...w, w: tokens[i] }));
  } else {
    const total = tokens.reduce((a, t) => a + t.length, 0) || 1;
    let t = sent.start;
    const span = sent.end - sent.start;
    repl = tokens.map((tok) => {
      const d = (span * tok.length) / total;
      const w = { w: tok, s: t, e: t + d, approx: true };
      t += d;
      return w;
    });
  }
  return [...words.slice(0, sent.w0), ...repl, ...words.slice(sent.w1 + 1)];
}

/** Speech models sometimes get stuck repeating a word or short phrase. A run of more than 3 repeats keeps 2. */
export function dropLoops<T extends { w: string }>(words: T[]): T[] {
  const key = (w: T) => w.w.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "");
  let out = words;
  for (const n of [1, 2, 3]) {
    const res: T[] = [];
    let i = 0;
    while (i < out.length) {
      const unit = out.slice(i, i + n).map(key).join(" ");
      let reps = 1;
      while (i + (reps + 1) * n <= out.length && out.slice(i + reps * n, i + (reps + 1) * n).map(key).join(" ") === unit) reps++;
      if (reps > 3 && unit.trim()) { res.push(...out.slice(i, i + 2 * n)); i += reps * n; }
      else { res.push(out[i]); i++; }
    }
    out = res;
  }
  return out;
}
