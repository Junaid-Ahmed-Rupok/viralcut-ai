"""Transcript data: words with timestamps, and sentences built from them.

The language model only ever sees numbered sentences and answers with
sentence numbers. This module turns those numbers back into times.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

SENTENCE_END = re.compile(r"[.!?।॥…]+[\"'”’)\]]*$")
MAX_SENTENCE_WORDS = 40
PAUSE_BREAK = 1.0  # seconds of silence that ends a sentence without punctuation
MIN_PAUSE_WORDS = 4  # a pause alone never splits off a fragment shorter than this
# The speech model sometimes times a paragraph's first word ("So", "Here") inside the
# silence before it, which would leave that word stranded as its own "sentence".


@dataclass
class Sentence:
    i: int
    start: float
    end: float
    text: str
    w0: int  # first word index (inclusive)
    w1: int  # last word index (inclusive)

    def to_dict(self) -> dict[str, Any]:
        return {"i": self.i, "s": round(self.start, 3), "e": round(self.end, 3), "text": self.text,
                "w0": self.w0, "w1": self.w1}


def clean_word(w: str) -> str:
    return w.strip()


def build_sentences(words: list[dict[str, Any]]) -> list[Sentence]:
    out: list[Sentence] = []
    cur: list[int] = []
    for idx, w in enumerate(words):
        cur.append(idx)
        token = clean_word(w["w"])
        nxt = words[idx + 1] if idx + 1 < len(words) else None
        gap = (nxt["s"] - w["e"]) if nxt else 0.0
        paused = gap >= PAUSE_BREAK and len(cur) >= MIN_PAUSE_WORDS
        ends = bool(SENTENCE_END.search(token)) or len(cur) >= MAX_SENTENCE_WORDS or paused
        if ends or nxt is None:
            text = " ".join(clean_word(words[k]["w"]) for k in cur).strip()
            text = re.sub(r"\s+([,.!?;:।])", r"\1", text)
            out.append(Sentence(len(out), words[cur[0]]["s"], words[cur[-1]]["e"], text, cur[0], cur[-1]))
            cur = []
    return out


def sentences_to_time(sentences: list[Sentence], first: int, last: int) -> tuple[float, float]:
    """Sentence numbers (inclusive) to start and end times. Clamps bad numbers."""
    if not sentences:
        raise ValueError("no sentences")
    n = len(sentences)
    first = max(0, min(n - 1, int(first)))
    last = max(0, min(n - 1, int(last)))
    if last < first:
        first, last = last, first
    return sentences[first].start, sentences[last].end


def text_between(sentences: list[Sentence], first: int, last: int) -> str:
    return " ".join(s.text for s in sentences[first: last + 1])


def words_in_range(words: list[dict[str, Any]], start: float, end: float) -> list[dict[str, Any]]:
    return [w for w in words if w["e"] > start + 0.01 and w["s"] < end - 0.01]


def edit_sentence(words: list[dict[str, Any]], sentence: Sentence, new_text: str) -> list[dict[str, Any]]:
    """Replace one sentence's words with corrected text.

    If the word count is unchanged, every word keeps its own timing. Otherwise
    the new words share the sentence's time span by character length, and are
    marked approximate so captions fall back to phrase timing for them.
    """
    tokens = new_text.split()
    old = words[sentence.w0: sentence.w1 + 1]
    if not tokens:
        return words[: sentence.w0] + words[sentence.w1 + 1:]
    if len(tokens) == len(old):
        new = [{**o, "w": t, "edited": True} for o, t in zip(old, tokens)]
    else:
        span = max(0.05, sentence.end - sentence.start)
        total = sum(len(t) + 1 for t in tokens)
        t0 = sentence.start
        new = []
        for t in tokens:
            d = span * (len(t) + 1) / total
            new.append({"w": t, "s": round(t0, 3), "e": round(t0 + d, 3), "p": 0.0, "edited": True, "approx": True})
            t0 += d
    return words[: sentence.w0] + new + words[sentence.w1 + 1:]


def full_text(words: list[dict[str, Any]]) -> str:
    return " ".join(w["w"].strip() for w in words)
