"""Basic mode: a rule-based scorer used when no language model is available.

It looks at what can be measured directly: questions, numbers, emphasis
words, pace, pauses and loudness. Results are labelled "Basic mode".
"""

from __future__ import annotations

import re
from typing import Any

import numpy as np

from .audio_features import mean_loudness
from .scoring import NEUTRAL, compute_score, score_items
from .transcript import Sentence

EMPHASIS = {
    # English
    "never", "always", "secret", "mistake", "mistakes", "best", "worst", "actually", "truth", "shocking", "crazy",
    "important", "must", "wow", "amazing", "love", "hate", "biggest", "nobody", "everyone", "huge", "insane",
    "incredible", "terrible", "honestly", "literally", "problem", "wrong", "real", "really", "stop", "change",
    "free", "money", "fail", "failed", "success", "powerful", "simple", "easy", "hard", "dangerous", "surprising",
    # Bangla
    "কখনো", "কখনোই", "সবসময়", "গোপন", "ভুল", "সেরা", "সত্যি", "আসলে", "গুরুত্বপূর্ণ", "অবিশ্বাস্য", "ভয়ংকর",
    "দারুণ", "অসাধারণ", "সমস্যা", "টাকা", "সহজ", "কঠিন", "বিপদ", "ভালোবাসা", "ঘৃণা", "সফল", "ব্যর্থ",
}
CURIOUS = {"why", "how", "what", "secret", "imagine", "if", "nobody", "discover", "reason", "কেন", "কিভাবে", "কীভাবে",
           "কী", "রহস্য", "ভাবুন", "যদি"}
USEFUL = {"how", "step", "steps", "tip", "tips", "because", "means", "example", "first", "second", "rule", "way",
          "method", "learn", "should", "use", "কারণ", "উপায়", "নিয়ম", "শিখুন", "উদাহরণ", "প্রথম", "দ্বিতীয়"}
CONNECTORS = {"and", "but", "so", "because", "that", "it", "this", "he", "she", "they", "which", "then", "also",
              "or", "আর", "কিন্তু", "তাই", "কারণ", "তারপর", "এটা", "সে", "তারা", "এবং"}
STORY = {"i", "my", "me", "when", "once", "remember", "আমি", "আমার", "যখন", "একবার", "মনে"}
NUMBER = re.compile(r"\d|[০-৯]|\b(one|two|three|four|five|six|seven|eight|nine|ten|hundred|thousand|million|percent)\b",
                    re.I)


def _tokens(text: str) -> list[str]:
    return [t for t in re.split(r"[^\w\u0980-\u09FF]+", text.lower()) if t]


def _cap(x: float) -> float:
    return max(0.0, min(5.0, x))


def rate_range(
    sents: list[Sentence],
    words: list[dict[str, Any]],
    first: int,
    last: int,
    loud: np.ndarray | None,
    loud_median: float,
    audience: str = "",
) -> tuple[dict[str, float], dict[str, str]]:
    seg = sents[first: last + 1]
    text = " ".join(s.text for s in seg)
    toks = _tokens(text)
    n = max(1, len(toks))
    dur = max(0.5, seg[-1].end - seg[0].start)
    first_toks = _tokens(seg[0].text)
    last_text = seg[-1].text.strip()
    questions = text.count("?") + text.count("？")
    numbers = len(NUMBER.findall(text))
    emph = sum(1 for t in toks if t in EMPHASIS)
    curious = sum(1 for t in toks if t in CURIOUS)
    useful = sum(1 for t in toks if t in USEFUL)
    story = sum(1 for t in toks if t in STORY)
    excl = text.count("!")
    pace = n / dur
    ws = words[seg[0].w0: seg[-1].w1 + 1]
    pauses = sum(1 for a, b in zip(ws, ws[1:]) if b["s"] - a["e"] > 0.6)
    lv = mean_loudness(loud, seg[0].start, seg[-1].end) if loud is not None and len(loud) else loud_median
    louder = lv - loud_median

    r: dict[str, float] = {}
    why: dict[str, str] = {}
    hook_hits = []
    if "?" in seg[0].text:
        hook_hits.append("opens with a question")
    if NUMBER.search(seg[0].text):
        hook_hits.append("opens with a number")
    if any(t in EMPHASIS for t in first_toks):
        hook_hits.append("strong word in the first line")
    if first_toks and first_toks[0] in {"you", "imagine", "আপনি", "তুমি", "ভাবুন"}:
        hook_hits.append("speaks to the viewer")
    r["hook"] = _cap(1.5 + 1.2 * len(hook_hits))
    why["hook"] = ", ".join(hook_hits).capitalize() if hook_hits else "Plain opening line"

    starts_dep = bool(first_toks) and first_toks[0] in CONNECTORS
    r["standalone"] = 2.0 if starts_dep else 4.0
    why["standalone"] = (f"Starts with '{first_toks[0]}', which may need earlier context" if starts_dep
                         else "Starts a fresh sentence")

    ends_q = last_text.endswith("?")
    ends_term = bool(re.search(r"[.!।]$", last_text))
    r["complete"] = 1.5 if ends_q else (4.0 if ends_term else 2.5)
    why["complete"] = ("Ends on an open question" if ends_q else
                       "Ends on a finished sentence" if ends_term else "Ending punctuation is unclear")

    last_toks = _tokens(last_text)
    punchy = 0 < len(last_toks) <= 12
    end_emph = any(t in EMPHASIS for t in last_toks) or last_text.endswith("!")
    r["ending"] = _cap(2.0 + (1.5 if punchy else 0) + (1.5 if end_emph else 0))
    why["ending"] = ("Short, strong last line" if punchy and end_emph else "Short last line" if punchy
                     else "Strong word at the end" if end_emph else "Long or plain last line")

    r["emotion"] = _cap(1.0 + 8 * (emph + excl) / n + max(0.0, louder) / 3)
    why["emotion"] = f"{emph} strong words, {excl} exclamations, {louder:+.1f} dB versus the video's usual level"

    r["useful"] = _cap(1.0 + 10 * useful / n + 0.6 * numbers)
    why["useful"] = f"{useful} explaining words, {numbers} numbers"

    r["curiosity"] = _cap(1.0 + 1.2 * questions + 8 * curious / n)
    why["curiosity"] = f"{questions} questions, {curious} curiosity words"

    quotable = any(6 <= len(_tokens(s.text)) <= 20 and any(t in EMPHASIS for t in _tokens(s.text)) for s in seg)
    r["shareable"] = _cap(2.0 + (2.0 if quotable else 0) + (1.0 if story else 0))
    why["shareable"] = ("Has a short quotable line" if quotable else "No clear quotable line") + (
        ", tells a personal story" if story else "")

    if audience.strip():
        aud = set(_tokens(audience))
        hit = len(aud & set(toks))
        r["audience"] = _cap(2.0 + 1.5 * hit)
        why["audience"] = f"{hit} words match your audience description"
    else:
        r["audience"] = NEUTRAL
        why["audience"] = "No target audience given, so this is neutral"

    # Pace and pauses adjust the hook and ending slightly.
    if 2.0 <= pace <= 4.0:
        r["hook"] = _cap(r["hook"] + 0.3)
    if pauses > 3:
        r["standalone"] = _cap(r["standalone"] - 0.5)
        why["standalone"] += f"; {pauses} long pauses"
    return r, why


def candidate_windows(sents: list[Sentence], lo: float, hi: float, target: float | None,
                      step: int = 1) -> list[tuple[int, int]]:
    aim = target or 35.0
    out = []
    n = len(sents)
    for i in range(0, n, step):
        j = i
        while j + 1 < n and sents[j].end - sents[i].start < aim:
            j += 1
        span = sents[j].end - sents[i].start
        if span >= lo * 0.6:
            out.append((i, j))
    return out


def score_window(sents: list[Sentence], words: list[dict[str, Any]], first: int, last: int,
                 loud: np.ndarray | None, loud_median: float, audience: str) -> dict[str, Any]:
    ratings, reasons = rate_range(sents, words, first, last, loud, loud_median, audience)
    return {
        "first": first,
        "last": last,
        "ratings": ratings,
        "reasons": reasons,
        "score": compute_score(ratings),
        "items": score_items(ratings, reasons),
    }
