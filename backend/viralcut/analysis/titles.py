"""Titles, description, hashtags and hook lines, checked against the transcript.

Any name, number or quote that does not appear in the clip's own words is
removed, so the text never claims something the video does not say.
"""

from __future__ import annotations

import re
from collections import Counter
from typing import Any

from .rules import EMPHASIS, _tokens

QUOTE = re.compile(r"[\"“”'‘’]([^\"“”'‘’]{3,})[\"“”'‘’]")
NUM = re.compile(r"\d[\d,.]*|[০-৯]+")
STOP = {"the", "a", "an", "and", "or", "but", "to", "of", "in", "on", "for", "is", "are", "was", "were", "it",
        "this", "that", "you", "i", "we", "they", "he", "she", "be", "with", "as", "at", "so", "if", "not", "do",
        "my", "your", "our", "me", "just", "like", "what", "how", "why", "when", "can", "will", "have", "has",
        "আর", "এবং", "এই", "যে", "কি", "না", "ও", "তো", "আমি", "আমরা", "তুমি", "আপনি", "এটা", "সে", "হয়", "করে"}


def _norm(s: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^\w\u0980-\u09FF%]+", " ", s.lower())).strip()


def unsupported_claims(candidate: str, transcript: str) -> list[str]:
    src = _norm(transcript)
    src_nums = {n.replace(",", "") for n in NUM.findall(transcript)}
    bad: list[str] = []
    for n in NUM.findall(candidate):
        if n.rstrip(".,").replace(",", "") not in src_nums:
            bad.append(n)
    for q in QUOTE.findall(candidate):
        if _norm(q) and _norm(q) not in src:
            bad.append(q)
    words = candidate.split()
    for i, w in enumerate(words):
        clean = re.sub(r"[^\w]", "", w)
        # A capitalised word that is not the first word is treated as a name.
        if i > 0 and clean[:1].isupper() and len(clean) > 1 and not words[i - 1].endswith((".", "!", "?", ":")):
            if clean.lower() not in src.split():
                bad.append(clean)
    return bad


def tidy_title(t: str) -> str:
    """Hashtags belong in the hashtag list, not the title. Start with a capital."""
    t = re.sub(r"\s*#[\w\u0980-\u09FF]+", "", t or "").strip()
    t = re.sub(r"\s+", " ", t)
    return t[:1].upper() + t[1:] if t else t


def clean_answer(ans: dict[str, Any], transcript: str) -> dict[str, Any]:
    titles = [t for t in (tidy_title(x) for x in ans.get("titles", []) if x)
              if t and not unsupported_claims(t, transcript)]
    # Very short titles ("What if?") say nothing about the clip.
    titles = [t for t in titles if len(t.split()) >= 3][:5]
    hooks = [h for h in ans.get("hooks", []) if h and not unsupported_claims(h, transcript)][:2]
    desc = ans.get("description", "") or ""
    desc_sents = [s for s in re.split(r"(?<=[.!?।])\s+", desc) if s and not unsupported_claims(s, transcript)]
    src_tokens = set(_tokens(transcript))
    tags = []
    for h in ans.get("hashtags", []):
        body = re.sub(r"[^\w\u0980-\u09FF]", "", h.lstrip("#"))
        parts = re.findall(r"[A-Z]?[a-z]+|[\u0980-\u09FF]+|\d+", body) or [body]
        if body and all(p.lower() in src_tokens for p in parts):
            tags.append("#" + body)
    return {"titles": titles, "hooks": hooks, "description": " ".join(desc_sents)[:300],
            "hashtags": list(dict.fromkeys(tags))[:5]}


def _sentences(text: str) -> list[str]:
    return [s.strip() for s in re.split(r"(?<=[.!?।])\s+", text) if s.strip()]


def _short(s: str, n: int = 70) -> str:
    s = s.strip().strip("\"'")
    if len(s) <= n:
        return s
    cut = s[:n].rsplit(" ", 1)[0].rstrip(",;:")
    return cut + "…"


def rule_titles(text: str) -> dict[str, Any]:
    """Fallback built only from the clip's own words."""
    sents = _sentences(text) or [text]
    toks = [t for t in _tokens(text) if t not in STOP and len(t) > 2]
    common = [w for w, _ in Counter(toks).most_common(8)]
    question = next((s for s in sents if s.endswith(("?", "？"))), None)
    strongest = max(sents, key=lambda s: sum(1 for t in _tokens(s) if t in EMPHASIS) * 10 - abs(len(s) - 60))
    first = sents[0]
    titles: list[str] = []
    if question:
        titles.append(_short(question))
    titles.append(_short(strongest))
    quote = _short(strongest, 60)
    titles.append(f"\u201c{quote.rstrip('.')}\u201d")
    if common:
        titles.append(_short(f"{common[0].capitalize()}: {first}"))
    titles.append(_short(first))
    seen: list[str] = []
    keys: list[str] = []
    for t in (tidy_title(x) if not x.startswith("\u201c") else x for x in titles):
        k = re.sub(r"\W+", " ", t.lower()).strip()[:40]
        if t and k not in keys:
            seen.append(t)
            keys.append(k)
    hooks = [tidy_title(_short(question or first, 60)), tidy_title(_short(strongest, 60))]
    hooks = list(dict.fromkeys(hooks))
    desc = tidy_title(_short(" ".join(sents[:2]), 200))
    tags = ["#" + w for w in common if re.fullmatch(r"[\w\u0980-\u09FF]+", w)][:5]
    return {"titles": seen[:5], "hooks": hooks[:2], "description": desc, "hashtags": tags}
