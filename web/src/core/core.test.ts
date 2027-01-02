import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSentences, dropLoops, editSentence, type Word } from "./transcript.ts";
import { computeScore } from "./scoring.ts";
import { dedupe, makeCut, overlapRatio, lengthBounds } from "./cuts.ts";
import { analyzeSpeech, analyzeAction } from "./analyze.ts";
import { buildAss, buildSrt, assColor } from "./ass.ts";
import { smoothPath, planClip, cropFilter, sendcmd, type Sample } from "./reframe.ts";
import { ruleTitles, tidy } from "./titles.ts";

const W = (w: string, s: number, e: number): Word => ({ w, s, e });
function script(n: number): Word[] {
  const lines = ["Why do most people quit?", "Because they start too big.", "Here is the secret nobody tells you.",
    "Start with one tiny habit every day.", "I remember when I failed three times in a row.", "It was the biggest mistake of my life.",
    "So what changed?", "I learned to stop and breathe.", "That simple rule changed everything for me.", "You can try it today."];
  const out: Word[] = []; let t = 0.5;
  for (let i = 0; i < n; i++) for (const w of lines[i % lines.length].split(" ")) { out.push(W(w, t, t + 0.3)); t += 0.38; }
  return out;
}

test("sentences, and a pause never strands a first word", () => {
  const s = buildSentences([W("hours.", 0, 0.4), W("Here", 1.6, 1.8), W("is", 3, 3.1), W("a", 3.15, 3.2), W("strong", 3.25, 3.5), W("opinion.", 3.55, 3.9)]);
  assert.deepEqual(s.map((x) => x.text), ["hours.", "Here is a strong opinion."]);
  const e = editSentence([W("a", 0, 1), W("b.", 1, 2)], s[0] && { i: 0, start: 0, end: 2, text: "a b.", w0: 0, w1: 1 }, "x y.");
  assert.equal(e[0].s, 0); assert.equal(e[1].w, "y.");
});

test("score maths matches the desktop app", () => {
  assert.equal(computeScore({ hook: 5, standalone: 5, complete: 5, ending: 5, emotion: 5, useful: 5, curiosity: 5, shareable: 5, audience: 5 }), 100);
  assert.equal(computeScore({}), 50);
});

test("cuts keep whole sentences with padding, and lengths stay in bounds", () => {
  const words = script(40);
  const s = buildSentences(words);
  const c = makeCut(s, words, 2, 4, 30, [], 999);
  assert.ok(c.start <= s[c.first].start && c.start >= s[c.first].start - 0.21);
  assert.ok(c.end >= s[c.last].end);
  const [lo, hi] = lengthBounds(30);
  assert.ok(c.end - c.start >= lo - 0.5 && c.end - c.start <= hi + 0.5);
});

test("duplicates are removed and existing clips win", () => {
  assert.ok(overlapRatio([0, 10], [8, 20]) > 0.19);
  const kept = dedupe([{ start: 0, end: 10, score: 60, text: "a" }, { start: 5, end: 15, score: 70, text: "b" }, { start: 30, end: 40, score: 50, text: "c" }], [{ start: 29, end: 41, score: 0 }]);
  assert.deepEqual(kept.map((k) => k.text), ["b"]);
});

test("Basic mode finds clips and More clips never repeats them", () => {
  const words = script(80);
  const dur = words[words.length - 1].e + 1;
  const a = analyzeSpeech({ words, samples: null, duration: dur, length: "auto", audience: "" });
  assert.ok(a.clips.length >= 1);
  for (const c of a.clips) { assert.ok(c.score > 0 && c.title); assert.equal(c.mode, "basic"); }
  const b = analyzeSpeech({ words, samples: null, duration: dur, length: "auto", audience: "", existing: a.clips });
  for (const c of b.clips) for (const o of a.clips) assert.ok(overlapRatio([c.start, c.end], [o.start, o.end]) <= 0.2);
});

test("action moments work without sound", () => {
  const n = 120, motion = new Float32Array(n), scenes = new Float32Array(n);
  for (let i = 60; i < 80; i++) motion[i] = 30;
  scenes[61] = 1;
  const r = analyzeAction({ words: [], samples: null, duration: n - 1, length: "auto", audience: "", motion, scenes });
  assert.ok(r.clips.length >= 1 && r.clips[0].start >= 40 && r.clips[0].start <= 75, JSON.stringify(r.clips[0]));
});

test("captions: safe area, karaoke word events, Bangla font, SRT", () => {
  const words = [W("This", 0, 0.3), W("is", 0.35, 0.5), W("never", 0.55, 0.9), W("easy.", 0.95, 1.4)];
  const ass = buildAss(words, 0, 2, 1080, 1920, { style: "karaoke", font: "auto", size: 0, weight: 0, color: "", highlight: "", bgOpacity: -1, position: "low", animSpeed: 1, wordsPerLine: 0, enabled: true });
  assert.equal((ass.match(/^Dialogue:/gm) || []).length, 4);
  assert.match(ass, /Dialogue: 0,[^,]+,[^,]+,Default,,54,130,404,,/); // left 5%, right 12%, bottom 20% + 20
  const bn = buildAss([W("আমি", 0, 0.5), W("ভালো।", 0.5, 1)], 0, 1.5, 1080, 1920, { style: "viral", font: "auto", size: 0, weight: 0, color: "", highlight: "", bgOpacity: -1, position: "auto", animSpeed: 1, wordsPerLine: 0, enabled: true });
  assert.match(bn, /Noto Sans Bengali/);
  assert.match(buildSrt(words, 0, 2), /00:00:00,000 --> /);
  assert.equal(assColor("#FFE03A"), "&H003AE0FF");
});

test("camera path: dead zone, speed limit, jump at a cut", () => {
  const t = Array.from({ length: 41 }, (_, i) => i * 0.25);
  const still = smoothPath(t, t.map(() => 0.52), 0.3);
  assert.ok(still.every((p) => Math.abs(p[1] - still[0][1]) < 1e-9));
  const moving = smoothPath(t, t.map((x) => (x < 2 ? 0.3 : 0.7)), 0.3);
  for (let i = 1; i < moving.length; i++) assert.ok(Math.abs(moving[i][1] - moving[i - 1][1]) <= 0.3 * 0.25 + 1e-6);
  const cuts = t.map((x) => x === 2);
  const jump = smoothPath(t, t.map((x) => (x < 2 ? 0.3 : 0.7)), 0.3, cuts);
  assert.ok(Math.abs(jump[8][1] - (0.7 - 0.15)) < 1e-6);
});

test("layout plan and filters", () => {
  const face = (cx: number) => ({ cx, cy: 0.4, w: 0.1, h: 0.18, score: 0.9 });
  const one: Sample[] = Array.from({ length: 20 }, (_, i) => ({ t: i * 0.5, faces: [face(0.3 + i * 0.01)], cut: false, edge: 5, motion: 2 }));
  const p = planClip(one, 1920, 1080, 1080, 1920);
  assert.equal(p.layout, "follow");
  assert.match(cropFilter(p, 1920, 1080, 1080, 1920), /sendcmd=f=crop.cmd,crop@vc=w=608:h=1080/);
  assert.match(sendcmd(p, 1920, 1080, 1080, 1920), /crop@vc x \d+;/);
  const two: Sample[] = one.map((s) => ({ ...s, faces: [face(0.25), face(0.75)] }));
  assert.equal(planClip(two, 1920, 1080, 1080, 1920).layout, "split");
  assert.equal(planClip(one.map((s) => ({ ...s, faces: [] })), 1920, 1080, 1080, 1920).layout, "centre");
  assert.equal(planClip(one, 1920, 1080, 1920, 1080).layout, "blur");
});

test("titles are tidy and use only the clip's words", () => {
  assert.equal(tidy("what if? #Focus"), "What if?");
  const r = ruleTitles("Why do most people quit? Because they start too big. Start small instead.");
  assert.ok(r.titles.length >= 2 && r.hooks.length <= 2 && r.hashtags.length <= 5);
});

test("speech model loops are cut down, normal speech is kept", () => {
  const ws = (t: string) => t.split(" ").map((w, i) => W(w, i, i + 0.5));
  assert.equal(dropLoops(ws("a b c ʃəkə ʃəkə ʃəkə ʃəkə ʃəkə ʃəkə end")).map((w) => w.w).join(" "), "a b c ʃəkə ʃəkə end");
  assert.equal(dropLoops(ws("nəmə ko nəmə ko nəmə ko nəmə ko nəmə ko x")).map((w) => w.w).join(" "), "nəmə ko nəmə ko x");
  assert.equal(dropLoops(ws("no no no I said no")).map((w) => w.w).join(" "), "no no no I said no");
});
