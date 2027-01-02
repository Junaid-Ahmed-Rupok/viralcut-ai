// Caption files in ASS (Advanced SubStation Alpha) format, burned in by FFmpeg's libass.
import type { Word } from "./transcript.ts";

const BENGALI = /[\u0980-\u09FF]/;
const NUMBERISH = /\d|[০-৯]/;
export const STYLES = ["viral", "karaoke", "podcast", "minimal", "professional"] as const;
export type Style = (typeof STYLES)[number];
export const STYLE_LABELS: Record<Style, string> = {
  viral: "Viral Highlight", karaoke: "Karaoke", podcast: "Podcast", minimal: "Minimal", professional: "Professional",
};
const EMPHASIS_HINT = new Set(["never", "always", "secret", "best", "worst", "actually", "truth", "must", "biggest", "nobody",
  "everyone", "free", "money", "important", "mistake", "wrong", "love", "hate", "stop",
  "সত্যি", "আসলে", "গোপন", "ভুল", "সেরা", "কখনো", "সবসময়", "গুরুত্বপূর্ণ", "টাকা"]);

export interface CaptionSettings {
  style: Style; font: "auto" | "inter" | "bengali"; size: number; weight: number; color: string; highlight: string;
  bgOpacity: number; position: "auto" | "low" | "middle" | "high"; animSpeed: number; wordsPerLine: number; enabled: boolean;
}
export const DEFAULT_CAPTIONS: CaptionSettings = {
  style: "viral", font: "auto", size: 0, weight: 0, color: "", highlight: "", bgOpacity: -1, position: "auto",
  animSpeed: 1, wordsPerLine: 0, enabled: true,
};
interface StyleDef { size: number; weight: number; color: string; highlight: string; bg: number; position: "low" | "middle" | "high"; words: number; lines: number; outline: number; shadow: number; anim: "pop" | "fade" | "none" }
const D = (size: number, weight: number, color: string, highlight: string, bg: number, position: StyleDef["position"], words: number, lines: number, outline: number, shadow: number, anim: StyleDef["anim"]): StyleDef =>
  ({ size, weight, color, highlight, bg, position, words, lines, outline, shadow, anim });
export const DEFAULTS: Record<Style, StyleDef> = {
  viral: D(104, 900, "#FFFFFF", "#FFE03A", 0, "middle", 3, 1, 6, 2, "pop"),
  karaoke: D(84, 800, "#FFFFFF", "#38A3FF", 0, "middle", 4, 1, 5, 2, "none"),
  podcast: D(76, 700, "#FFFFFF", "#FFE03A", 0, "low", 5, 2, 5, 1, "fade"),
  minimal: D(60, 400, "#FFFFFF", "#FFFFFF", 0, "low", 6, 2, 0, 4, "fade"),
  professional: D(62, 600, "#FFFFFF", "#E8EAF0", 0.45, "low", 7, 2, 0, 0, "fade"),
};
// Safe area: clear of the top 10 percent, bottom 20 percent and right 12 percent.
export const SAFE_TOP = 0.1, SAFE_BOTTOM = 0.2, SAFE_RIGHT = 0.12, SAFE_LEFT = 0.05;

export function resolve(cs: CaptionSettings): StyleDef {
  const d = DEFAULTS[cs.style];
  return { ...d, size: cs.size || d.size, weight: cs.weight || d.weight, color: cs.color || d.color,
    highlight: cs.highlight || d.highlight, bg: cs.bgOpacity < 0 ? d.bg : cs.bgOpacity,
    position: cs.position === "auto" ? d.position : cs.position, words: cs.wordsPerLine || d.words };
}
export function assColor(hex: string, alpha = 0): string {
  const h = hex.replace("#", "");
  const a = Math.max(0, Math.min(255, Math.round(alpha * 255))).toString(16).padStart(2, "0");
  return `&H${a}${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}`.toUpperCase();
}
const inlineColor = (hex: string) => { const h = hex.replace("#", ""); return `&H${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}&`.toUpperCase(); };
export const escapeAss = (t: string) => t.replace(/\\/g, "/").replace(/\{/g, "(").replace(/\}/g, ")").replace(/\n/g, " ");
export function ts(t: number): string {
  const cs = Math.round(Math.max(0, t) * 100);
  const h = Math.floor(cs / 360000), m = Math.floor((cs % 360000) / 6000), s = Math.floor((cs % 6000) / 100), c = cs % 100;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(c).padStart(2, "0")}`;
}
export function fontFor(text: string, choice: string, weight: number): [string, boolean] {
  if (choice === "bengali" || BENGALI.test(text)) return ["Noto Sans Bengali", weight >= 600];
  if (weight >= 900) return ["Inter Black", false];
  if (weight >= 800) return ["Inter ExtraBold", false];
  return ["Inter", weight >= 600];
}
interface Page { words: Word[]; start: number; end: number; timed: boolean }
export function paginate(words: Word[], perLine: number, lines: number, clipEnd: number): Page[] {
  const pages: Page[] = [];
  let cur: Word[] = [];
  const cap = Math.max(1, perLine * lines);
  words.forEach((w, i) => {
    cur.push(w);
    const nxt = words[i + 1];
    if (cur.length >= cap || !nxt || nxt.s - w.e > 0.7 || /[.!?।]$/.test(w.w)) {
      pages.push({ words: cur, start: cur[0].s, end: cur[cur.length - 1].e, timed: cur.every((x) => !x.approx) });
      cur = [];
    }
  });
  pages.forEach((pg, i) => {
    const nxtStart = i + 1 < pages.length ? pages[i + 1].start : clipEnd;
    pg.end = Math.min(clipEnd, nxtStart - pg.end < 0.6 ? nxtStart : pg.end + 0.25);
  });
  return pages;
}
export function keyWords(ws: Word[]): Set<number> {
  const idx = new Set<number>();
  ws.forEach((w, i) => {
    const t = w.w.toLowerCase().replace(/[^\p{L}\p{M}\p{N}_]/gu, "");
    if (NUMBERISH.test(t) || EMPHASIS_HINT.has(t)) idx.add(i);
  });
  if (!idx.size && ws.length) {
    const len = (w: Word) => w.w.replace(/[^\p{L}\p{M}\p{N}_]/gu, "").length;
    let best = 0;
    ws.forEach((w, i) => { if (len(w) > len(ws[best])) best = i; });
    if (len(ws[best]) >= 5) idx.add(best);
  }
  return idx;
}
function lineText(ws: Word[], perLine: number, colored: Set<number>, hl: string, base: string): string {
  return ws.map((w, i) => {
    let tok = escapeAss(w.w);
    if (colored.has(i)) tok = `{\\c${inlineColor(hl)}}${tok}{\\c${inlineColor(base)}}`;
    const sep = i === 0 ? "" : i % perLine === 0 ? "\\N" : " ";
    return sep + tok;
  }).join("");
}
function margins(position: string, W: number, H: number, avoid: string | null): [number, number, number, number] {
  const ml = Math.ceil(W * SAFE_LEFT), mr = Math.ceil(W * SAFE_RIGHT);
  let pos = position;
  if (avoid && pos === avoid) pos = ({ low: "high", middle: "low", high: "low" } as Record<string, string>)[pos];
  if (pos === "high") return [8, ml, mr, Math.ceil(H * SAFE_TOP) + 20];
  if (pos === "middle") return [2, ml, mr, Math.ceil(H * 0.36)];
  return [2, ml, mr, Math.ceil(H * SAFE_BOTTOM) + 20];
}
export function captionBand(position: string, W: number, H: number, size: number, lines: number): [number, number] {
  const mv = margins(position, W, H, null)[3];
  const height = size * 1.25 * lines + 30;
  return position === "high" ? [mv, mv + height] : [H - mv - height, H - mv];
}
export type FaceBox = [number, number, number, number, number, number]; // t0, t1, x0, y0, x1, y1 in output pixels

/** Words use source times; events use clip-relative times. */
export function buildAss(words: Word[], clipStart: number, clipEnd: number, W: number, H: number, cs: CaptionSettings, faces: FaceBox[] = []): string {
  const sd = resolve(cs);
  const scale = H / 1920;
  const size = Math.max(16, Math.floor(sd.size * scale));
  const dur = clipEnd - clipStart;
  const ws = words.filter((w) => w.e > clipStart && w.s < clipEnd)
    .map((w) => ({ ...w, s: Math.max(0, w.s - clipStart), e: Math.min(dur, w.e - clipStart) }));
  const pages = paginate(ws, sd.words, sd.lines, dur);
  const [fam, bold] = fontFor(ws.slice(0, 50).map((w) => w.w).join(" "), cs.font, sd.weight);
  const borderStyle = sd.bg > 0 ? 3 : 1;
  const back = sd.bg > 0 ? assColor("#000000", 1 - sd.bg) : assColor("#000000", 0.45);
  const [al, ml, mr, mv] = margins(sd.position, W, H, null);
  const outline = borderStyle === 1 ? sd.outline * scale : 12 * scale;
  const out = [
    "[Script Info]", "ScriptType: v4.00+", `PlayResX: ${W}`, `PlayResY: ${H}`, "WrapStyle: 2", "ScaledBorderAndShadow: yes", "YCbCr Matrix: TV.709", "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Default,${fam},${size},${assColor(sd.color)},${assColor(sd.highlight)},${assColor("#000000")},${back},${bold ? -1 : 0},0,0,0,100,100,0,0,${borderStyle},${outline.toFixed(1)},${(sd.shadow * scale).toFixed(1)},${al},${ml},${mr},${mv},1`,
    "", "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];
  const avoidFor = (t0: number, t1: number): string | null => {
    const [top, bot] = captionBand(sd.position, W, H, size, sd.lines);
    for (const [a, b, x0, y0, x1, y1] of faces) {
      if (b < t0 || a > t1) continue;
      if (y1 > top && y0 < bot && x1 > ml && x0 < W - mr) return sd.position;
    }
    return null;
  };
  const animMs = Math.floor(140 / cs.animSpeed);
  for (const pg of pages) {
    const [a2, ml2, mr2, mv2] = margins(sd.position, W, H, avoidFor(pg.start, pg.end));
    const [pfam, pbold] = fontFor(pg.words.map((w) => w.w).join(" "), cs.font, sd.weight);
    let prefix = `{\\an${a2}`;
    if (pfam !== fam) prefix += `\\fn${pfam}${pbold ? "\\b1" : "\\b0"}`;
    if (sd.anim === "pop") prefix += `\\fscx82\\fscy82\\t(0,${animMs},\\fscx100\\fscy100)`;
    else if (sd.anim === "fade") prefix += `\\fad(${Math.floor(animMs / 2)},${Math.floor(animMs / 2)})`;
    prefix += "}";
    const base = sd.color;
    if (cs.style === "karaoke" && pg.timed) {
      pg.words.forEach((w, i) => {
        const t0 = i ? w.s : pg.start;
        const t1 = i + 1 < pg.words.length ? pg.words[i + 1].s : pg.end;
        if (t1 - t0 < 0.02) return;
        out.push(`Dialogue: 0,${ts(t0)},${ts(t1)},Default,,${ml2},${mr2},${mv2},,${prefix}${lineText(pg.words, sd.words, new Set([i]), sd.highlight, base)}`);
      });
      continue;
    }
    const colored = cs.style === "karaoke" ? new Set(pg.words.map((_, i) => i)) : cs.style === "viral" ? keyWords(pg.words) : new Set<number>();
    out.push(`Dialogue: 0,${ts(pg.start)},${ts(pg.end)},Default,,${ml2},${mr2},${mv2},,${prefix}${lineText(pg.words, sd.words, colored, sd.highlight, base)}`);
  }
  return out.join("\n") + "\n";
}

export function buildSrt(words: Word[], clipStart: number, clipEnd: number, perLine = 7): string {
  const ws = words.filter((w) => w.e > clipStart && w.s < clipEnd)
    .map((w) => ({ ...w, s: Math.max(0, w.s - clipStart), e: Math.min(clipEnd, w.e) - clipStart }));
  const pages = paginate(ws, perLine, 2, clipEnd - clipStart);
  const st = (t: number) => {
    const ms = Math.round(Math.max(0, t) * 1000);
    const p = (n: number, l = 2) => String(n).padStart(l, "0");
    return `${p(Math.floor(ms / 3600000))}:${p(Math.floor((ms % 3600000) / 60000))}:${p(Math.floor((ms % 60000) / 1000))},${p(ms % 1000, 3)}`;
  };
  return pages.map((pg, i) => {
    const toks = pg.words.map((w) => w.w);
    let text = toks.slice(0, perLine).join(" ");
    if (toks.length > perLine) text += "\n" + toks.slice(perLine).join(" ");
    return `${i + 1}\n${st(pg.start)} --> ${st(pg.end)}\n${text}\n`;
  }).join("\n");
}

/** Plain captions for the fast in-browser preview: the page showing at time t (clip-relative). */
export function pageAt(words: Word[], clipStart: number, clipEnd: number, cs: CaptionSettings, t: number): { text: Word[]; active: number } | null {
  const sd = resolve(cs);
  const dur = clipEnd - clipStart;
  const ws = words.filter((w) => w.e > clipStart && w.s < clipEnd).map((w) => ({ ...w, s: Math.max(0, w.s - clipStart), e: Math.min(dur, w.e - clipStart) }));
  const pg = paginate(ws, sd.words, sd.lines, dur).find((p) => t >= p.start && t < p.end);
  if (!pg) return null;
  let active = -1;
  pg.words.forEach((w, i) => { if (t >= w.s) active = i; });
  return { text: pg.words, active };
}
