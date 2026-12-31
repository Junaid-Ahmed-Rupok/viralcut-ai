"""Caption files in ASS (Advanced SubStation Alpha) format, burned in by FFmpeg's libass.

Five styles, adjustable, kept inside a safe area clear of platform buttons and
away from detected faces. When word timing is missing or approximate, the
whole phrase is highlighted instead of inventing word times.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from typing import Any

from pydantic import BaseModel, Field

BENGALI = re.compile(r"[\u0980-\u09FF]")
NUMBERISH = re.compile(r"\d|[০-৯]")

STYLES = ["viral", "karaoke", "podcast", "minimal", "professional"]
STYLE_LABELS = {
    "viral": "Viral Highlight",
    "karaoke": "Karaoke",
    "podcast": "Podcast",
    "minimal": "Minimal",
    "professional": "Professional",
}
SPEAKER_COLORS = ["#FFFFFF", "#7DD3FC", "#FDE68A", "#F9A8D4", "#86EFAC"]
EMPHASIS_HINT = {"never", "always", "secret", "best", "worst", "actually", "truth", "must", "biggest", "nobody",
                 "everyone", "free", "money", "important", "mistake", "wrong", "love", "hate", "stop",
                 "সত্যি", "আসলে", "গোপন", "ভুল", "সেরা", "কখনো", "সবসময়", "গুরুত্বপূর্ণ", "টাকা"}


class CaptionSettings(BaseModel):
    style: str = Field("viral", pattern="^(viral|karaoke|podcast|minimal|professional)$")
    font: str = Field("auto", pattern="^(auto|inter|bengali)$")
    size: int = Field(0, ge=0, le=200)  # 0 = style default, in pixels at 1920 tall
    weight: int = Field(0, ge=0, le=900)  # 0 = style default
    color: str = Field("", pattern="^(|#[0-9a-fA-F]{6})$")
    highlight: str = Field("", pattern="^(|#[0-9a-fA-F]{6})$")
    bg_opacity: float = Field(-1, ge=-1, le=1)  # -1 = style default
    position: str = Field("auto", pattern="^(auto|low|middle|high)$")
    anim_speed: float = Field(1.0, ge=0.25, le=3)
    words_per_line: int = Field(0, ge=0, le=12)  # 0 = style default
    enabled: bool = True


@dataclass
class StyleDef:
    size: int
    weight: int
    color: str
    highlight: str
    bg_opacity: float
    position: str
    words: int
    lines: int
    outline: float
    shadow: float
    anim: str  # pop | fade | none


DEFAULTS: dict[str, StyleDef] = {
    "viral": StyleDef(104, 900, "#FFFFFF", "#FFE03A", 0.0, "middle", 3, 1, 6, 2, "pop"),
    "karaoke": StyleDef(84, 800, "#FFFFFF", "#38A3FF", 0.0, "middle", 4, 1, 5, 2, "none"),
    "podcast": StyleDef(76, 700, "#FFFFFF", "#FFE03A", 0.0, "low", 5, 2, 5, 1, "fade"),
    "minimal": StyleDef(60, 400, "#FFFFFF", "#FFFFFF", 0.0, "low", 6, 2, 0, 4, "fade"),
    "professional": StyleDef(62, 600, "#FFFFFF", "#E8EAF0", 0.45, "low", 7, 2, 0, 0, "fade"),
}

# Default safe area, as fractions of the frame: clear of the top 10 percent,
# the bottom 20 percent and the right 12 percent.
SAFE_TOP, SAFE_BOTTOM, SAFE_RIGHT, SAFE_LEFT = 0.10, 0.20, 0.12, 0.05


def resolve(cs: CaptionSettings) -> StyleDef:
    d = DEFAULTS[cs.style]
    return StyleDef(
        size=cs.size or d.size,
        weight=cs.weight or d.weight,
        color=cs.color or d.color,
        highlight=cs.highlight or d.highlight,
        bg_opacity=d.bg_opacity if cs.bg_opacity < 0 else cs.bg_opacity,
        position=d.position if cs.position == "auto" else cs.position,
        words=cs.words_per_line or d.words,
        lines=d.lines,
        outline=d.outline,
        shadow=d.shadow,
        anim=d.anim,
    )


def ass_color(hex_color: str, alpha: float = 0.0) -> str:
    """#RRGGBB plus transparency (0 opaque .. 1 clear) to &HAABBGGRR."""
    h = hex_color.lstrip("#")
    r, g, b = h[0:2], h[2:4], h[4:6]
    a = max(0, min(255, int(round(alpha * 255))))
    return f"&H{a:02X}{b}{g}{r}".upper()


def inline_color(hex_color: str) -> str:
    h = hex_color.lstrip("#")
    return f"&H{h[4:6]}{h[2:4]}{h[0:2]}&".upper()


def escape(text: str) -> str:
    return text.replace("\\", "/").replace("{", "(").replace("}", ")").replace("\n", " ")


def ts(t: float) -> str:
    t = max(0.0, t)
    cs = int(round(t * 100))
    h, rem = divmod(cs, 360000)
    m, rem = divmod(rem, 6000)
    s, c = divmod(rem, 100)
    return f"{h}:{m:02d}:{s:02d}.{c:02d}"


def font_for(text: str, choice: str, weight: int) -> tuple[str, bool]:
    """Font family name and the bold flag. Bangla text always uses Noto Sans Bengali."""
    if choice == "bengali" or BENGALI.search(text):
        return "Noto Sans Bengali", weight >= 600
    if weight >= 900:
        return "Inter Black", False
    if weight >= 800:
        return "Inter ExtraBold", False
    return "Inter", weight >= 600


@dataclass
class Page:
    words: list[dict[str, Any]]
    start: float
    end: float
    timed: bool  # every word has real timing


def paginate(words: list[dict[str, Any]], per_line: int, lines: int, clip_end: float) -> list[Page]:
    pages: list[Page] = []
    cur: list[dict[str, Any]] = []
    cap = max(1, per_line * lines)
    for i, w in enumerate(words):
        cur.append(w)
        nxt = words[i + 1] if i + 1 < len(words) else None
        brk = len(cur) >= cap or nxt is None or (nxt["s"] - w["e"] > 0.7) or bool(re.search(r"[.!?।]$", w["w"]))
        if brk:
            pages.append(Page(cur, cur[0]["s"], cur[-1]["e"], all(not x.get("approx") for x in cur)))
            cur = []
    for i, pg in enumerate(pages):
        nxt_start = pages[i + 1].start if i + 1 < len(pages) else clip_end
        # Hold a page until the next one starts if the gap is short; never past the clip.
        pg.end = min(clip_end, nxt_start if nxt_start - pg.end < 0.6 else pg.end + 0.25)
    return pages


def _key_word_index(ws: list[dict[str, Any]]) -> set[int]:
    idx: set[int] = set()
    for i, w in enumerate(ws):
        t = re.sub(r"[^\w\u0980-\u09FF]", "", w["w"].lower())
        if NUMBERISH.search(t) or t in EMPHASIS_HINT:
            idx.add(i)
    if not idx and ws:
        longest = max(range(len(ws)), key=lambda i: len(re.sub(r"\W", "", ws[i]["w"])))
        if len(re.sub(r"\W", "", ws[longest]["w"])) >= 5:
            idx.add(longest)
    return idx


def _line_text(ws: list[dict[str, Any]], per_line: int, colored: set[int], hl: str, base: str) -> str:
    parts: list[str] = []
    for i, w in enumerate(ws):
        tok = escape(w["w"])
        if i in colored:
            tok = "{\\c" + inline_color(hl) + "}" + tok + "{\\c" + inline_color(base) + "}"
        if i > 0 and i % per_line == 0:
            parts.append("\\N")
        elif i > 0:
            parts.append(" ")
        parts.append(tok)
    return "".join(parts)


def _margins(position: str, W: int, H: int, size: int, lines: int, avoid: str | None) -> tuple[int, int, int, int]:
    """(alignment, marginL, marginR, marginV) inside the safe area."""
    ml = math.ceil(W * SAFE_LEFT)
    mr = math.ceil(W * SAFE_RIGHT)
    pos = position
    if avoid and pos == avoid:
        pos = {"low": "high", "middle": "low", "high": "low"}[pos]
    if pos == "high":
        return 8, ml, mr, math.ceil(H * SAFE_TOP) + 20
    if pos == "middle":
        return 2, ml, mr, math.ceil(H * 0.36)
    return 2, ml, mr, math.ceil(H * SAFE_BOTTOM) + 20


def caption_band(position: str, W: int, H: int, size: int, lines: int) -> tuple[float, float]:
    """Vertical extent (top, bottom) in pixels that captions occupy for a position."""
    _, _, _, mv = _margins(position, W, H, size, lines, None)
    height = size * 1.25 * lines + 30
    if position == "high":
        return mv, mv + height
    return H - mv - height, H - mv


def build_ass(
    words: list[dict[str, Any]],
    clip_start: float,
    clip_end: float,
    W: int,
    H: int,
    cs: CaptionSettings,
    face_boxes: list[tuple[float, float, float, float, float, float]] | None = None,
) -> str:
    """words use source times; output events use clip-relative times.

    face_boxes: (t0, t1, x0, y0, x1, y1) in output pixels, clip-relative times.
    """
    sd = resolve(cs)
    scale = H / 1920
    size = max(16, int(sd.size * scale))
    ws = [dict(w, s=w["s"] - clip_start, e=w["e"] - clip_start) for w in words
          if w["e"] > clip_start and w["s"] < clip_end]
    for w in ws:
        w["s"] = max(0.0, w["s"])
        w["e"] = min(clip_end - clip_start, w["e"])
    dur = clip_end - clip_start
    has_speakers = any("spk" in w for w in ws)
    pages = paginate(ws, sd.words, sd.lines, dur)
    sample = " ".join(w["w"] for w in ws[:50])
    fam, bold = font_for(sample, cs.font, sd.weight)
    border_style = 3 if sd.bg_opacity > 0 else 1
    back = ass_color("#000000", 1 - sd.bg_opacity) if sd.bg_opacity > 0 else ass_color("#000000", 0.45)
    outline_col = ass_color("#000000", 0.0)
    lines = [
        "[Script Info]",
        "ScriptType: v4.00+",
        f"PlayResX: {W}",
        f"PlayResY: {H}",
        "WrapStyle: 2",
        "ScaledBorderAndShadow: yes",
        "YCbCr Matrix: TV.709",
        "",
        "[V4+ Styles]",
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, "
        "Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, "
        "MarginR, MarginV, Encoding",
    ]
    al, ml, mr, mv = _margins(sd.position, W, H, size, sd.lines, None)
    outline = sd.outline * scale if border_style == 1 else 12 * scale
    lines.append(
        f"Style: Default,{fam},{size},{ass_color(sd.color)},{ass_color(sd.highlight)},{outline_col},{back},"
        f"{-1 if bold else 0},0,0,0,100,100,0,0,{border_style},{outline:.1f},{sd.shadow * scale:.1f},{al},{ml},{mr},"
        f"{mv},1"
    )
    lines += ["", "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text"]

    def avoid_for(t0: float, t1: float) -> str | None:
        if not face_boxes:
            return None
        top, bot = caption_band(sd.position, W, H, size, sd.lines)
        x_lo, x_hi = ml, W - mr
        for (a, b, x0, y0, x1, y1) in face_boxes:
            if b < t0 or a > t1:
                continue
            if y1 > top and y0 < bot and x1 > x_lo and x0 < x_hi:
                return sd.position
        return None

    anim_ms = int(140 / cs.anim_speed)
    for pg in pages:
        avoid = avoid_for(pg.start, pg.end)
        a2, ml2, mr2, mv2 = _margins(sd.position, W, H, size, sd.lines, avoid)
        pfam, pbold = font_for(" ".join(w["w"] for w in pg.words), cs.font, sd.weight)
        prefix = "{\\an%d" % a2
        if pfam != fam:
            prefix += "\\fn" + pfam + ("\\b1" if pbold else "\\b0")
        if sd.anim == "pop" and cs.anim_speed > 0:
            prefix += f"\\fscx82\\fscy82\\t(0,{anim_ms},\\fscx100\\fscy100)"
        elif sd.anim == "fade":
            prefix += f"\\fad({anim_ms // 2},{anim_ms // 2})"
        prefix += "}"
        base_col = sd.color
        if cs.style == "podcast" and has_speakers:
            spk = pg.words[0].get("spk", 0)
            base_col = SPEAKER_COLORS[int(spk) % len(SPEAKER_COLORS)]
            prefix = prefix[:-1] + "\\c" + inline_color(base_col) + "}"
        if cs.style == "karaoke" and pg.timed:
            # One event per word: the spoken word lights up.
            for i, w in enumerate(pg.words):
                t0 = w["s"] if i else pg.start
                t1 = pg.words[i + 1]["s"] if i + 1 < len(pg.words) else pg.end
                if t1 - t0 < 0.02:
                    continue
                txt = _line_text(pg.words, sd.words, {i}, sd.highlight, base_col)
                lines.append(f"Dialogue: 0,{ts(t0)},{ts(t1)},Default,,{ml2},{mr2},{mv2},,{prefix}{txt}")
            continue
        if cs.style == "karaoke":
            colored = set(range(len(pg.words)))  # phrase highlight: no invented word times
        elif cs.style == "viral":
            colored = _key_word_index(pg.words)
        else:
            colored = set()
        txt = _line_text(pg.words, sd.words, colored, sd.highlight, base_col)
        lines.append(f"Dialogue: 0,{ts(pg.start)},{ts(pg.end)},Default,,{ml2},{mr2},{mv2},,{prefix}{txt}")
    return "\n".join(lines) + "\n"


def build_srt(words: list[dict[str, Any]], clip_start: float, clip_end: float, per_line: int = 7) -> str:
    ws = [dict(w, s=max(0.0, w["s"] - clip_start), e=min(clip_end, w["e"]) - clip_start) for w in words
          if w["e"] > clip_start and w["s"] < clip_end]
    pages = paginate(ws, per_line, 2, clip_end - clip_start)

    def st(t: float) -> str:
        ms = int(round(max(0.0, t) * 1000))
        h, rem = divmod(ms, 3600000)
        m, rem = divmod(rem, 60000)
        s, x = divmod(rem, 1000)
        return f"{h:02d}:{m:02d}:{s:02d},{x:03d}"

    out = []
    for i, pg in enumerate(pages, 1):
        toks = [w["w"] for w in pg.words]
        text = " ".join(toks[:per_line])
        if len(toks) > per_line:
            text += "\n" + " ".join(toks[per_line:])
        out.append(f"{i}\n{st(pg.start)} --> {st(pg.end)}\n{text}\n")
    return "\n".join(out)
