from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

import pypdfium2 as pdfium
from PIL import Image

from .layout_detector import (
    BLOCK_ASSET_LABELS,
    INK_ASSET_LABELS,
    INPUT_SIZE,
    DetectedRegion,
    LayoutDetector,
    NormBox,
    box_intersection,
    is_page_decoration,
    order_page_blocks,
)

SOFT_HYPHEN_MARK = "\x02"

LIGATURE_MAP = str.maketrans(
    {
        "\ufb00": "ff",
        "\ufb01": "fi",
        "\ufb02": "fl",
        "\ufb03": "ffi",
        "\ufb04": "ffl",
        "\ufb05": "ft",
        "\ufb06": "st",
        "\u00a0": " ",
        "\u2009": " ",
        "\u200a": " ",
        "\u200b": "",
        "\ufeff": "",
        "\ufffe": " ",
        # Preserve soft/non-breaking hyphens as PDFium's sentinel so dehyphenation runs before cleanup.
        "\u00ad": SOFT_HYPHEN_MARK,
        "\u2010": "-",
        "\u2011": "-",
    }
)

# Strictly unambiguous compound stems that should keep a hyphen across line wraps.
# Never include bare syllables like "in", "re", "de", "co", "pre", "un", "ex", "sub", "uni".
KEEP_HYPHEN_PREFIXES: dict[str, frozenset[str]] = {
    "agent": frozenset({"ic", "s"}),
    "audio": frozenset(),
    "behavior": frozenset({"al", "ally", "ism", "ist", "s"}),
    "behaviour": frozenset({"al", "ally", "ism", "ist", "s"}),
    "belief": frozenset({"s"}),
    "closed": frozenset(),
    "context": frozenset({"s", "ual", "ualize", "ualized", "ualizing", "ually"}),
    "cross": frozenset({"ed", "es", "ing"}),
    "decision": frozenset({"al", "s"}),
    "domain": frozenset({"s"}),
    "double": frozenset({"d", "s"}),
    "dual": frozenset({"ity", "ism", "ly", "s"}),
    "emotion": frozenset({"al", "ally", "less", "s"}),
    "end": frozenset({"ed", "ing", "ings", "less", "lessly", "s"}),
    "event": frozenset({"ful", "s", "ual", "uality", "ually"}),
    "few": frozenset({"er", "est"}),
    "fine": frozenset({"d", "ly", "ness", "r", "s", "sse", "st"}),
    "first": frozenset({"ly"}),
    "four": frozenset({"teen", "th", "ths"}),
    "frame": frozenset({"d", "s", "work", "works"}),
    "full": frozenset({"er", "est", "ness", "y"}),
    "goal": frozenset({"s"}),
    "graph": frozenset({"ic", "ical", "ically", "ics", "s"}),
    "half": frozenset(),
    "high": frozenset({"er", "est", "light", "lighted", "lighting", "lights", "ly", "ness"}),
    "higher": frozenset(),
    "human": frozenset({"ism", "ist", "istic", "ities", "ity", "ize", "ly", "s"}),
    "input": frozenset({"s", "ting"}),
    "instruction": frozenset({"al", "s"}),
    "joint": frozenset({"ly", "s"}),
    "knowledge": frozenset({"able"}),
    "large": frozenset({"ly", "ness", "r", "st"}),
    "layer": frozenset({"ed", "ing", "s"}),
    "left": frozenset(),
    "long": frozenset({"er", "est", "ing", "itude", "itudinal"}),
    "low": frozenset({"er", "ered", "ering", "ers", "est", "ly"}),
    "lower": frozenset({"ed", "ing", "s"}),
    "mental": frozenset({"ity", "ly"}),
    "meta": frozenset({"bol", "bolic", "bolism", "data", "l", "llic", "phor", "phorical", "physical", "stasis"}),
    "modality": frozenset(),
    "model": frozenset({"ed", "ing", "led", "ling", "s"}),
    "multi": frozenset({"ple", "ples", "pli", "plication", "plicative", "plicity", "plied", "plier", "plies", "ply", "plying", "tude"}),
    "multiple": frozenset({"s"}),
    "non": frozenset({"ce", "e", "entity", "pareil", "sense"}),
    "one": frozenset({"ness", "s"}),
    "open": frozenset({"ed", "er", "ing", "ings", "ly", "ness", "s"}),
    "output": frozenset({"s", "ting"}),
    "perspective": frozenset({"s"}),
    "post": frozenset({"age", "al", "ed", "er", "erior", "eriors", "erity", "ing", "pone", "poned", "s", "ulate", "ulated", "ulates", "ure"}),
    "prompt": frozenset({"ed", "er", "ing", "ly", "ness", "s"}),
    "pseudo": frozenset(),
    "quasi": frozenset(),
    "real": frozenset({"ism", "ist", "istic", "istically", "ities", "ity", "izable", "ization", "ize", "ized", "izes", "izing", "ly", "m", "ms"}),
    "relation": frozenset({"al", "ally", "s", "ship", "ships"}),
    "right": frozenset({"ful", "ly", "s"}),
    "rubric": frozenset({"s"}),
    "rule": frozenset({"d", "r", "rs", "s"}),
    "second": frozenset({"ary", "arily", "ly", "s"}),
    "self": frozenset({"ish", "less", "lessness"}),
    "sequence": frozenset({"d", "r", "s"}),
    "short": frozenset({"age", "ages", "coming", "comings", "cut", "cuts", "en", "ened", "ening", "er", "est", "ly", "ness"}),
    "single": frozenset({"d", "s", "ton", "tons"}),
    "small": frozenset({"er", "est", "ness"}),
    "socio": frozenset({"logical", "logy"}),
    "span": frozenset({"ned", "ning", "s"}),
    "state": frozenset({"d", "less", "ly", "ment", "ments", "s"}),
    "step": frozenset({"ped", "ping", "s", "wise"}),
    "system": frozenset({"atic", "atically", "ic", "s"}),
    "target": frozenset({"ed", "ing", "s"}),
    "task": frozenset({"ed", "ing", "s"}),
    "text": frozenset({"book", "books", "ile", "iles", "s", "ual", "ually", "ure", "ures"}),
    "third": frozenset({"ly", "s"}),
    "three": frozenset({"fold"}),
    "time": frozenset({"d", "less", "line", "lines", "ly", "r", "s", "stamp", "stamps"}),
    "token": frozenset({"ization", "ize", "ized", "izer", "izers", "s"}),
    "trigger": frozenset({"ed", "ing", "s"}),
    "two": frozenset({"fold"}),
    "video": frozenset({"s"}),
    "vision": frozenset({"ary", "s"}),
    "visual": frozenset({"ization", "izations", "ize", "ized", "izes", "izing", "ly"}),
    "well": frozenset({"being", "ness", "s"}),
    "word": frozenset({"ed", "ing", "ings", "less", "s"}),
    "world": frozenset({"ly", "s", "wide"}),
    "zero": frozenset({"ed", "es", "ing", "s"}),
}

CTRL_STRIP_RE = re.compile(r"[\x00\x01\x03-\x08\x0b\x0c\x0e-\x1f\x7f]")

BULLET_CHARS = frozenset("•●▪◦‣❖➢▸▹")
BULLET_LINE_RE = re.compile(r"^([•●▪◦‣❖➢▸▹])\s*(.+)$", re.DOTALL)
SUBCAPTION_RE = re.compile(r"^(?:\([a-z0-9]{1,3}\)|[a-z]\))(?:\s+\S|$)", re.IGNORECASE)
MAIN_CAPTION_RE = re.compile(r"^(?:fig(?:ure)?|tab(?:le)?|alg(?:orithm)?)\.?\s*(?:\d+|[IVXLCDM]+)\b", re.IGNORECASE)
MAIN_FIG_CAPTION_RE = re.compile(r"^(?:fig(?:ure)?)\.?\s*(?:\d+|[IVXLCDM]+)\b", re.IGNORECASE)
TOC_HEADING_RE = re.compile(r"^(?:table\s+of\s+)?contents\s*$", re.IGNORECASE)
TOC_DOT_LINE_RE = re.compile(r"^(.*?)\s*(?:\.\s*){3,}\s*(\d{1,4})\s*$")
TOC_LABEL_RE = re.compile(
    r"^((?:[IVXLCDM]+(?:-[A-Z]\d*)?)|(?:[A-Z](?:\.\d+)+)|(?:\d+(?:\.\d+)*\.?))\s+(.+)$"
)
PAGE1_AFFIL_FOOTNOTE_RE = re.compile(
    r"\b(?:is|are)\s+with\s+(?:the\s+)?(?:Department|School|College|University|Institute|Faculty|Lab|Laboratory|National|Center|Centre|Academy)\b"
    r"|\bCorresponding\s+author\b|\bManuscript\s+received\b|\bWork\s+done\s+(?:during|while)\b|\bEqual\s+contribution\b",
    re.IGNORECASE,
)

MAX_CROP_SIDE = 2800
CROP_RENDER_SCALE = 2.5
CROP_PADDING_PX = 4
PDF_PAGEOBJ_PATH = 2
PDF_PAGEOBJ_IMAGE = 3


class ScannedPdfError(RuntimeError):
    code = "SCANNED_PDF_UNSUPPORTED"

    def __init__(self, message: str = "This PDF appears to be scanned without an embedded text layer.") -> None:
        super().__init__(message)


@dataclass
class TextSpan:
    text: str
    box: NormBox
    is_inline_img: bool = False


def clean_pdf_text(text: str) -> str:
    cleaned = text.translate(LIGATURE_MAP)
    cleaned = CTRL_STRIP_RE.sub("", cleaned)
    cleaned = cleaned.replace("\r\n", "\n").replace("\r", "\n")
    cleaned = re.sub(r"[ \t]+", " ", cleaned)
    return cleaned.strip()


def _should_keep_hyphen(prev_token: str, next_word: str) -> bool:
    if "-" in prev_token:
        # Chained compounds like "state-of" + "the-art" keep their hyphen.
        return True
    # A wrapped acronym compound ("LLM-\nbased") still has two distinct parts.
    if 2 <= len(prev_token) <= 8 and prev_token.isupper() and next_word in {
        "assisted", "based", "driven", "guided", "powered", "style",
    }:
        return True
    stem = prev_token.lower()
    nxt = next_word.lower()
    if stem not in KEEP_HYPHEN_PREFIXES:
        return False
    return nxt not in KEEP_HYPHEN_PREFIXES[stem]


def normalize_typography_spaces(text: str) -> str:
    # Collapse any residual inline soft-hyphen marker emitted inside single rects (e.g., "in\x02 formation").
    def _resolve_mid(match: re.Match[str]) -> str:
        prev_tok, next_word = match.group(1), match.group(2)
        return f"{prev_tok}-{next_word}" if _should_keep_hyphen(prev_tok, next_word) else f"{prev_tok}{next_word}"

    text = re.sub(r"([A-Za-z]+(?:-[A-Za-z]+)*)\x02\s*([A-Za-z0-9]+)", _resolve_mid, text)
    text = text.replace(SOFT_HYPHEN_MARK, "")

    # Protect inline asset tokens and URLs while tidying spaces around brackets and punctuation.
    protected: list[str] = []

    def _stash(match: re.Match[str]) -> str:
        protected.append(match.group(0))
        return f"@@LEDEKEEP{len(protected) - 1}@@"

    text = re.sub(r"\[\[INLINE_IMG:[^\]]+\]\]|https?://[^\s)\]>]+", _stash, text)
    text = re.sub(r"([(\[{“‘])\s+", r"\1", text)
    text = re.sub(r"\s+([)\]}”’,;:!?])", r"\1", text)
    text = re.sub(r"\s+\.(?!\.)", ".", text)
    text = re.sub(r"\s{2,}", " ", text)

    for idx, original in enumerate(protected):
        text = text.replace(f"@@LEDEKEEP{idx}@@", original)
    return text.strip()


def needs_inline_image(spans: list[TextSpan]) -> bool:
    if not spans:
        return True
    combined = " ".join(s.text for s in spans).replace(SOFT_HYPHEN_MARK, "-").strip()
    if not combined:
        return True
    for ch in combined:
        cp = ord(ch)
        if ch == "\ufffd" or (0xE000 <= cp <= 0xF8FF) or (cp < 32 and ch not in "\n\t "):
            return True
    # Multi-tier stacked spans (e.g., inline fraction / limits) read far better as a tight crop.
    if len(spans) >= 2:
        centers = sorted((s.box.y1 + s.box.y2) * 0.5 for s in spans)
        avg_h = sum(s.box.height for s in spans) / len(spans)
        if avg_h > 0 and (centers[-1] - centers[0]) > avg_h * 0.85:
            return True
    return False


def join_lines_with_dehyphenation(lines: list[str]) -> str:
    out = ""
    for raw in lines:
        line = raw.strip()
        if not line:
            continue
        if not out:
            out = line
            continue
        m_prev = re.search(r"([A-Za-z]+(?:-[A-Za-z]+)*)(?:\x02|-)$", out)
        m_next = re.match(r"^([A-Za-z0-9]+)", line)
        if m_prev and m_next:
            prev_tok = m_prev.group(1)
            next_word = m_next.group(1)
            trailing_char = out[-1]
            # Uppercase continuation like "CMU\x02MOSI" keeps an explicit hyphen.
            if next_word[0].isupper() and (prev_tok.isupper() or trailing_char in (SOFT_HYPHEN_MARK, "-")):
                out = out[:-1] + "-" + line
            elif _should_keep_hyphen(prev_tok, next_word):
                out = out[:-1] + "-" + line
            elif trailing_char == SOFT_HYPHEN_MARK or (len(prev_tok) >= 2 and next_word[0].islower()):
                out = out[:-1] + line
            else:
                out = out + " " + line
        else:
            out = out + " " + line
    return normalize_typography_spaces(out)


def _raised_marker(line: list[TextSpan], index: int) -> str | None:
    """Build a local match for a superscript without changing the searchable text."""
    marker = line[index]
    if not re.fullmatch(r"[0-9]{1,3}(?:,[0-9]{1,3})*", marker.text):
        return None

    def higher_than(neighbor: NormBox, gap: float) -> bool:
        return (
            marker.box.height < neighbor.height * 0.87
            and neighbor.y2 - marker.box.y2 > neighbor.height * 0.3
            and -0.1 * neighbor.height <= gap < 0.45 * neighbor.height
        )

    digits = "(" + marker.text + r")(?!\d)"
    if index > 0:
        left = line[index - 1]
        if left.text.strip() and higher_than(left.box, marker.box.x1 - left.box.x2):
            return re.escape(left.text.split()[-1]) + r" ?" + digits
    # Affiliations and footnote bodies can have a leading raised marker.
    if index + 1 < len(line):
        right = line[index + 1]
        if right.text.strip() and higher_than(right.box, right.box.x1 - marker.box.x2):
            return r"(?<![\d,])" + digits + r" ?" + re.escape(right.text.split()[0])
    return None


def _group_spans_into_lines(spans: list[TextSpan]) -> tuple[list[list[TextSpan]], TextSpan | None]:
    """Group spans into visual horizontal lines, separating an initial drop-cap if present."""
    if not spans:
        return [], None

    drop_cap: TextSpan | None = None
    working = list(spans)
    if len(working) >= 4:
        heights = sorted(s.box.height for s in working if s.box.height > 0)
        median_h = heights[len(heights) // 2] if heights else 0.01
        min_x = min(s.box.x1 for s in working)
        min_y = min(s.box.y1 for s in working)
        for idx, sp in enumerate(working):
            if (
                not sp.is_inline_img
                and len(sp.text) == 1
                and sp.text.isupper()
                and sp.box.height >= max(0.016, median_h * 1.65)
                and sp.box.x1 <= min_x + median_h * 1.5
                and sp.box.y1 <= min_y + median_h * 0.65
            ):
                drop_cap = working.pop(idx)
                break

    sorted_spans = sorted(working, key=lambda s: ((s.box.y1 + s.box.y2) * 0.5, s.box.x1))
    lines: list[list[TextSpan]] = []
    for sp in sorted_spans:
        cy = (sp.box.y1 + sp.box.y2) * 0.5
        placed = False
        for line in reversed(lines[-4:]):
            line_cy = sum((x.box.y1 + x.box.y2) * 0.5 for x in line) / len(line)
            line_h = max(0.008, sum(x.box.height for x in line) / len(line))
            # A raised digit sorts before its baseline. In that case the
            # smaller rectangle alone can put it on a separate line.
            if (len(line) == 1 and line[0].box.height < sp.box.height * 0.87
                    and re.fullmatch(r"\d{1,3}(?:,\d{1,3})*", line[0].text)):
                line_h = max(line_h, sp.box.height)
            if abs(cy - line_cy) <= line_h * 0.62:
                line.append(sp)
                placed = True
                break
        if not placed:
            lines.append([sp])

    lines.sort(key=lambda ln: min(x.box.y1 for x in ln))
    for ln in lines:
        ln.sort(key=lambda x: x.box.x1)
    return lines, drop_cap


def _render_visual_line(
    ln: list[TextSpan],
    *,
    drop_cap: TextSpan | None = None,
    collect_raised: list[str] | None = None,
) -> str:
    avg_h = max(0.008, sum(x.box.height for x in ln) / len(ln))
    buf = ""
    prev_box: NormBox | None = None
    prev_is_img = False
    for index, sp in enumerate(ln):
        if collect_raised is not None and sp.text[:1].isdigit():
            if pattern := _raised_marker(ln, index):
                collect_raised.append(pattern)
        if not sp.text:
            continue
        if not buf or prev_box is None:
            buf = sp.text
        else:
            gap = sp.box.x1 - prev_box.x2
            ref_h = max(avg_h, prev_box.height, sp.box.height)
            # Standalone soft-hyphen sentinel right after a line-end stem never takes a leading space.
            is_trailing_hyphen = sp.text == SOFT_HYPHEN_MARK and gap < ref_h * 0.45
            # LaTeX \textsc{} small-caps switches (e.g. "P" + "ICTURE") have tighter height and kerning gap.
            is_small_caps_join = (
                bool(re.search(r"(?:^|[^A-Za-z])[A-Z]$", buf))
                and sp.text[0].isupper()
                and sp.box.height < prev_box.height * 0.94
                and gap < ref_h * 0.36
            )
            # Keep crisp breathing space between inline formula crops and adjacent words.
            needs_inline_img_space = (
                (sp.is_inline_img and buf[-1].isalnum())
                or (prev_is_img and sp.text[0].isalnum())
            ) and gap > -ref_h * 0.08
            if (
                not needs_inline_img_space
                and (buf.endswith(SOFT_HYPHEN_MARK) or is_trailing_hyphen or is_small_caps_join or gap < ref_h * 0.25)
            ):
                buf += sp.text
            else:
                buf += " " + sp.text
        prev_box = sp.box
        prev_is_img = sp.is_inline_img

    if drop_cap is not None and buf:
        first_sp = ln[0]
        gap = first_sp.box.x1 - drop_cap.box.x2
        m_first = re.match(r"^([A-Za-z]+)(.*)$", buf, re.DOTALL)
        if m_first:
            head, tail = m_first.group(1), m_first.group(2)
            # Standalone single-letter drop-cap word ("A comprehensive...", "I have...") keeps a space.
            if drop_cap.text in ("A", "I") and head[0].islower() and gap >= avg_h * 0.45 and len(head) >= 3:
                buf = f"{drop_cap.text} {buf}"
            elif len(head) >= 2 and head[0].isupper() and head[1].islower():
                # IEEE \IEEEPARstart{E}{Vent} -> "Event"
                buf = f"{drop_cap.text}{head[0].lower()}{head[1:]}{tail}"
            elif len(head) >= 2 and head.isupper() and first_sp.box.height < avg_h * 0.96:
                # LaTeX small-caps drop-cap remainder (e.g. "E" + "VENT") -> "Event"
                buf = f"{drop_cap.text}{head.lower()}{tail}"
            else:
                buf = f"{drop_cap.text}{buf}"
        else:
            buf = f"{drop_cap.text}{buf}"
    return buf


def compose_region_text(spans: list[TextSpan], *, raised_offsets: list[int] | None = None) -> str:
    if not spans:
        return ""
    lines, drop_cap = _group_spans_into_lines(spans)
    if not lines:
        return drop_cap.text if drop_cap else ""
    rendered_lines: list[str] = []
    raised: list[str] | None = [] if raised_offsets is not None else None
    for idx, ln in enumerate(lines):
        rendered_lines.append(
            _render_visual_line(ln, drop_cap=drop_cap if idx == 0 else None, collect_raised=raised)
        )
    text = join_lines_with_dehyphenation(rendered_lines)
    # Locate the marker after whitespace normalization and dehyphenation.
    # Ambiguous matches are safer left alone. JS offsets count UTF-16 units.
    if raised_offsets is not None and raised:
        for pattern in raised:
            matches = list(re.finditer(pattern, text))
            if len(matches) == 1:
                raised_offsets.append(len(text[:matches[0].start(1)].encode("utf-16-le")) // 2)
    return text


def infer_heading_level(text: str, label: str) -> int:
    if label == "doc_title":
        return 1
    stripped = text.strip()
    m = re.match(r"^(\d+(?:\.\d+)*|[A-Z](?:\.\d+)+)\b", stripped)
    if m:
        depth = m.group(1).count(".") + 1
        return max(1, min(3, depth))
    # IEEE Roman-numeral top-level sections ("I. INTRODUCTION", "II. TASKS & TAXONOMY")
    if re.match(r"^(?:X{0,2}(?:IX|IV|V?I{1,3}))\.?\s+\S", stripped):
        return 1
    # IEEE lettered subsections ("A. Text-based EE", "B. Multimodal EE")
    if re.match(r"^[A-Z]\.\s+\S", stripped):
        return 2
    return 1


def _extract_spans_from_chars(textpage, page_w: float, page_h: float) -> list[TextSpan]:
    import pypdfium2.raw as pdfium_c

    n_chars = textpage.count_chars()
    if n_chars <= 0:
        return []

    spans: list[TextSpan] = []
    cur_chars: list[str] = []
    cur_x1 = cur_y1 = 1.0
    cur_x2 = cur_y2 = 0.0
    prev_box: NormBox | None = None

    def _flush() -> None:
        nonlocal cur_chars, cur_x1, cur_y1, cur_x2, cur_y2, prev_box
        if cur_chars and cur_x2 > cur_x1 and cur_y2 > cur_y1:
            txt = "".join(cur_chars).strip()
            if txt:
                spans.append(TextSpan(text=txt, box=NormBox(cur_x1, cur_y1, cur_x2, cur_y2)))
        cur_chars = []
        cur_x1 = cur_y1 = 1.0
        cur_x2 = cur_y2 = 0.0
        prev_box = None

    ci = 0
    while ci < n_chars:
        char_idx = ci
        code = int(pdfium_c.FPDFText_GetUnicode(textpage.raw, ci))
        ci += 1
        if code <= 0:
            continue
        if 0xD800 <= code <= 0xDBFF and ci < n_chars:
            low = int(pdfium_c.FPDFText_GetUnicode(textpage.raw, ci))
            if 0xDC00 <= low <= 0xDFFF:
                code = 0x10000 + ((code - 0xD800) << 10) + (low - 0xDC00)
                ci += 1
        ch = chr(code).translate(LIGATURE_MAP)
        ch = CTRL_STRIP_RE.sub("", ch)
        if not ch:
            continue
        if ch.isspace():
            _flush()
            continue

        left, bottom, right, top = textpage.get_charbox(char_idx)
        nx1 = max(0.0, min(1.0, left / page_w))
        nx2 = max(0.0, min(1.0, right / page_w))
        ny1 = max(0.0, min(1.0, 1.0 - top / page_h))
        ny2 = max(0.0, min(1.0, 1.0 - bottom / page_h))
        box = NormBox(nx1, ny1, nx2, ny2)

        if ch == SOFT_HYPHEN_MARK:
            if cur_chars:
                cur_chars.append(ch)
                if box.width > 0:
                    cur_x2 = max(cur_x2, box.x2)
            elif box.width > 0 and box.height > 0:
                spans.append(TextSpan(text=ch, box=box))
            continue

        if box.width <= 0 or box.height <= 0:
            continue

        if prev_box is not None:
            run_h = max(cur_y2 - cur_y1, prev_box.height, box.height, 0.006)
            gap = box.x1 - prev_box.x2
            backtrack = box.x1 < prev_box.x1 - run_h * 0.25
            prev_cy = (prev_box.y1 + prev_box.y2) * 0.5
            cy = (box.y1 + box.y2) * 0.5
            vert_disjoint = box.y1 > cur_y2 - run_h * 0.12 or box.y2 < cur_y1 + run_h * 0.12
            # Split raised superscripts (e.g. footnote digits, affiliation markers, math exponents)
            # and lowered subscripts (e.g. V_i, F_1) without breaking normal ascenders/descenders or hyphens.
            is_raised = (
                (ch.isdigit() or ch in "†‡*−+")
                and (cur_y2 - box.y2) > run_h * 0.30
                and box.height < run_h * 0.88
            )
            is_lowered = (
                (ch.isalnum() or ch in "−+")
                and box.y1 >= cur_y1 + run_h * 0.45
                and box.y2 > cur_y2 + run_h * 0.08
                and box.height < run_h * 0.85
            )
            # Also flush after a superscript/subscript run returns to normal baseline height.
            prev_was_script = (
                len(cur_chars) <= 4
                and (cur_y2 - cur_y1) < box.height * 0.82
                and abs(cy - ((cur_y1 + cur_y2) * 0.5)) > box.height * 0.24
            )
            drop_cap_split = (
                len(cur_chars) == 1
                and cur_chars[0].isupper()
                and prev_box.height > box.height * 1.60
            )
            bullet_split = (len(cur_chars) == 1 and cur_chars[0] in BULLET_CHARS) or (ch in BULLET_CHARS)
            # PDFium already emits explicit space chars between words; only force-split an unspaced
            # character run on genuine column/tab jumps (> 0.65 * run_h) so narrow glyphs ("118",
            # "2.1.1") and monospace emails ("research@deepseek.com") never shatter.
            if (
                gap > run_h * 0.65
                or backtrack
                or vert_disjoint
                or is_raised
                or is_lowered
                or prev_was_script
                or drop_cap_split
                or bullet_split
            ):
                _flush()

        if not cur_chars:
            cur_x1, cur_y1, cur_x2, cur_y2 = box.x1, box.y1, box.x2, box.y2
        else:
            cur_x1 = min(cur_x1, box.x1)
            cur_y1 = min(cur_y1, box.y1)
            cur_x2 = max(cur_x2, box.x2)
            cur_y2 = max(cur_y2, box.y2)
        cur_chars.append(ch)
        prev_box = box

    _flush()
    return spans


def extract_page_spans(page, page_w: float, page_h: float) -> list[TextSpan]:
    spans: list[TextSpan] = []
    if page_w <= 0 or page_h <= 0:
        return spans
    textpage = page.get_textpage()
    try:
        try:
            return _extract_spans_from_chars(textpage, page_w, page_h)
        except Exception:
            pass
        rect_count = textpage.count_rects()
        for idx in range(rect_count):
            left, bottom, right, top = textpage.get_rect(idx)
            raw = textpage.get_text_bounded(left, bottom, right, top)
            cleaned = clean_pdf_text(raw)
            if not cleaned:
                continue
            nx1 = max(0.0, min(1.0, left / page_w))
            nx2 = max(0.0, min(1.0, right / page_w))
            ny1 = max(0.0, min(1.0, 1.0 - top / page_h))
            ny2 = max(0.0, min(1.0, 1.0 - bottom / page_h))
            box = NormBox(nx1, ny1, nx2, ny2)
            if box.width <= 0 or box.height <= 0:
                continue
            spans.append(TextSpan(text=cleaned, box=box))
    finally:
        textpage.close()
    return spans


def extract_callout_boxes(page, page_w: float, page_h: float) -> list[NormBox]:
    """Detect top-level framed/shaded vector boxes (e.g. tcolorbox takeaways) from PDF path objects."""
    if page_w <= 0 or page_h <= 0:
        return []
    import ctypes
    import pypdfium2.raw as pdfium_c

    raw_boxes: list[NormBox] = []
    try:
        # max_depth=1 restricts strictly to page-level paths and avoids Form XObject local-coordinate paths
        # inside embedded vector figures.
        for obj in page.get_objects(filter=[PDF_PAGEOBJ_PATH], max_depth=1):
            l, b, r, t = obj.get_bounds()
            nx1 = l / page_w
            nx2 = r / page_w
            ny1 = 1.0 - t / page_h
            ny2 = 1.0 - b / page_h
            if nx1 < 0.01 or nx2 > 0.99 or ny1 < 0.01 or ny2 > 0.99:
                continue
            box = NormBox(nx1, ny1, nx2, ny2)
            if not (0.24 <= box.width <= 0.96 and 0.04 <= box.height <= 0.65 and box.area <= 0.55):
                continue
            # Require visible non-white fill or visible stroke (skip clipping paths and white page backgrounds).
            try:
                fillmode = ctypes.c_int(0)
                stroke = ctypes.c_int(0)
                pdfium_c.FPDFPath_GetDrawMode(obj.raw, ctypes.byref(fillmode), ctypes.byref(stroke))
                visible = False
                if stroke.value:
                    sr, sg, sb, sa = ctypes.c_uint(), ctypes.c_uint(), ctypes.c_uint(), ctypes.c_uint()
                    pdfium_c.FPDFPageObj_GetStrokeColor(obj.raw, ctypes.byref(sr), ctypes.byref(sg), ctypes.byref(sb), ctypes.byref(sa))
                    if sa.value > 10 and not (sr.value >= 250 and sg.value >= 250 and sb.value >= 250):
                        visible = True
                if not visible and fillmode.value:
                    fr, fg, fb, fa = ctypes.c_uint(), ctypes.c_uint(), ctypes.c_uint(), ctypes.c_uint()
                    pdfium_c.FPDFPageObj_GetFillColor(obj.raw, ctypes.byref(fr), ctypes.byref(fg), ctypes.byref(fb), ctypes.byref(fa))
                    if fa.value > 10 and not (fr.value >= 252 and fg.value >= 252 and fb.value >= 252):
                        visible = True
                if not visible:
                    continue
            except Exception:
                pass
            raw_boxes.append(box)
    except Exception:
        return []
    if not raw_boxes:
        return []

    # Merge nested/shadowed rectangles belonging to the same callout card into one envelope.
    merged: list[NormBox] = []
    for box in sorted(raw_boxes, key=lambda b: b.area, reverse=True):
        placed = False
        for i, existing in enumerate(merged):
            inter = box_intersection(box, existing)
            if inter <= 0:
                continue
            min_area = min(box.area, existing.area)
            union = box.area + existing.area - inter
            if (min_area > 0 and inter / min_area >= 0.70) or (union > 0 and inter / union >= 0.45):
                merged[i] = NormBox(
                    min(existing.x1, box.x1),
                    min(existing.y1, box.y1),
                    max(existing.x2, box.x2),
                    max(existing.y2, box.y2),
                )
                placed = True
                break
        if not placed:
            merged.append(box)
    return merged


def estimate_image_coverage(page, page_w: float, page_h: float) -> float:
    page_area = page_w * page_h
    if page_area <= 0:
        return 0.0
    total = 0.0
    try:
        for obj in page.get_objects(filter=[PDF_PAGEOBJ_IMAGE]):
            l, b, r, t = obj.get_bounds()
            area = max(0.0, r - l) * max(0.0, t - b)
            total += area
    except Exception:
        return 0.0
    return min(1.0, total / page_area)


def detect_scanned_pdf(doc: pdfium.PdfDocument) -> bool:
    num_pages = len(doc)
    if num_pages == 0:
        return False
    step = max(1, num_pages // 6)
    indices = list(range(0, num_pages, step))[:6]
    sparse_image_pages = 0
    total_chars = 0
    for idx in indices:
        page = doc[idx]
        try:
            pw, ph = page.get_size()
            tp = page.get_textpage()
            try:
                txt = clean_pdf_text(tp.get_text_range())
            finally:
                tp.close()
            char_len = len(re.sub(r"\s+", "", txt))
            total_chars += char_len
            if char_len < 25:
                cov = estimate_image_coverage(page, pw, ph)
                if cov >= 0.45:
                    sparse_image_pages += 1
        finally:
            page.close()
    if sparse_image_pages >= max(1, (len(indices) + 1) // 2):
        return True
    return total_chars == 0


def render_pil(page, scale: float) -> Image.Image:
    bitmap = page.render(scale=scale)
    try:
        return bitmap.to_pil().convert("RGB")
    finally:
        bitmap.close()


def crop_region(high_img: Image.Image, box: NormBox, pad: int = CROP_PADDING_PX) -> Image.Image:
    w, h = high_img.size
    x1 = max(0, int(box.x1 * w) - pad)
    y1 = max(0, int(box.y1 * h) - pad)
    x2 = min(w, int(box.x2 * w) + pad + 1)
    y2 = min(h, int(box.y2 * h) + pad + 1)
    return high_img.crop((x1, y1, max(x1 + 1, x2), max(y1 + 1, y2)))


def merge_formula_numbers(regions: list[DetectedRegion]) -> list[DetectedRegion]:
    """Expand display_formula boxes rightward to include their aligned inline equation number (e.g., (1))."""
    consumed: set[int] = set()
    updated = list(regions)
    for i, reg in enumerate(regions):
        if reg.label != "display_formula":
            continue
        fcy = (reg.box.y1 + reg.box.y2) * 0.5
        fh = max(0.012, reg.box.height)
        for j, other in enumerate(regions):
            if j == i or j in consumed or other.label != "formula_number":
                continue
            ocy = (other.box.y1 + other.box.y2) * 0.5
            same_row = abs(ocy - fcy) <= max(fh, other.box.height) * 0.75
            to_right = other.box.x1 >= reg.box.x1 and (other.box.x1 - reg.box.x2) <= 0.25
            if same_row and to_right:
                merged_box = NormBox(
                    min(reg.box.x1, other.box.x1),
                    min(reg.box.y1, other.box.y1),
                    max(reg.box.x2, other.box.x2),
                    max(reg.box.y2, other.box.y2),
                )
                updated[i] = DetectedRegion(reg.label, reg.confidence, reg.order, merged_box)
                consumed.add(j)
                break
    return [r for idx, r in enumerate(updated) if idx not in consumed and r.label != "formula_number"]


def _crop_has_ink(crop: Image.Image) -> bool:
    if crop.width < 4 or crop.height < 4:
        return False
    hist = crop.convert("L").histogram()
    total = crop.width * crop.height
    dark = sum(hist[:235])
    return dark >= max(6, int(total * 0.005))


def _spans_bbox(spans: list[TextSpan], fallback: NormBox) -> NormBox:
    if not spans:
        return fallback
    return NormBox(
        min(s.box.x1 for s in spans),
        min(s.box.y1 for s in spans),
        max(s.box.x2 for s in spans),
        max(s.box.y2 for s in spans),
    )


def _preview_region_text(box: NormBox, spans: list[TextSpan]) -> str:
    inner = [
        sp
        for sp in spans
        if sp.box.area > 0 and box_intersection(sp.box, box) / sp.box.area >= 0.40
    ]
    return compose_region_text(inner) if inner else ""


def merge_multipanel_figures(
    regions: list[DetectedRegion],
    spans: list[TextSpan],
) -> tuple[list[DetectedRegion], set[int]]:
    """Merge multi-panel subfigures + sub-captions belonging to a shared Fig. N caption into one unified crop."""
    # Pre-read text of figure_title regions so we can distinguish main captions ("Fig. 3...") from sub-captions ("(a)...").
    ftitle_texts: dict[int, str] = {}
    main_fig_caps: list[int] = []
    sub_caps: set[int] = set()
    for i, r in enumerate(regions):
        if r.label != "figure_title":
            continue
        txt = _preview_region_text(r.box, spans)
        ftitle_texts[i] = txt
        if MAIN_FIG_CAPTION_RE.match(txt):
            main_fig_caps.append(i)
        elif SUBCAPTION_RE.match(txt) and not MAIN_CAPTION_RE.match(txt):
            sub_caps.add(i)

    if not main_fig_caps:
        return list(regions), set()

    prose_barrier_labels = {"text", "paragraph_title", "doc_title", "abstract", "content", "table"}
    updated = list(regions)
    consumed: set[int] = set()

    # Process top-to-bottom so upper figures claim their panels before lower figures.
    for cap_idx in sorted(main_fig_caps, key=lambda idx: regions[idx].box.y1):
        if cap_idx in consumed:
            continue
        cb = regions[cap_idx].box

        # Determine if this caption sits under a single-column figure (prose beside it) or a full-width figure band.
        cand_panels = [
            i
            for i, r in enumerate(regions)
            if i not in consumed
            and r.label in ("image", "chart")
            and r.box.y2 <= cb.y1 + 0.040
            and cb.y1 - r.box.y2 <= 0.36
        ]
        if not cand_panels:
            continue

        # Check horizontal barriers: any prose or other main caption sitting vertically between a panel and cb.
        def _is_embedded_in_figure(idx: int) -> bool:
            ob = regions[idx].box
            if ob.area <= 0:
                return False
            return any(
                k != idx
                and k not in consumed
                and regions[k].label in ("image", "chart")
                and regions[k].box.area > ob.area * 1.15
                and box_intersection(ob, regions[k].box) / ob.area >= 0.60
                for k in range(len(regions))
            )

        def _has_barrier_between(pbox: NormBox) -> bool:
            # Find any prose/table/other-main-caption strictly between panel bottom and caption top on overlapping X.
            for j, other in enumerate(regions):
                if j == cap_idx or j in consumed:
                    continue
                is_barrier = other.label in prose_barrier_labels or (
                    other.label == "figure_title" and j in main_fig_caps
                )
                if not is_barrier:
                    continue
                if other.label == "table" and _is_embedded_in_figure(j):
                    continue
                ob = other.box
                if ob.y1 >= pbox.y2 - 0.008 and ob.y2 <= cb.y1 + 0.006:
                    ov_x = max(0.0, min(pbox.x2, ob.x2) - max(pbox.x1, ob.x1))
                    if ov_x > min(pbox.width, ob.width) * 0.25:
                        return True
            return False

        valid_panels = [i for i in cand_panels if not _has_barrier_between(regions[i].box)]
        if not valid_panels:
            continue

        # If another main figure caption sits in the same vertical band, keep only panels closest to this caption.
        sibling_caps = [
            j
            for j in main_fig_caps
            if j != cap_idx and abs(regions[j].box.y1 - cb.y1) <= 0.08
        ]
        if sibling_caps:
            cb_cx = (cb.x1 + cb.x2) * 0.5
            valid_panels = [
                i
                for i in valid_panels
                if abs((regions[i].box.x1 + regions[i].box.x2) * 0.5 - cb_cx)
                <= min(
                    abs((regions[i].box.x1 + regions[i].box.x2) * 0.5 - (regions[sc].box.x1 + regions[sc].box.x2) * 0.5)
                    for sc in sibling_caps
                )
            ]

        # If prose sits beside the figure band in one half of the page, constrain panels to the caption's column.
        band_y1 = min(regions[i].box.y1 for i in valid_panels)
        band_y2 = cb.y1 - 0.005
        has_left_prose = any(
            r.label in prose_barrier_labels
            and not (r.label == "table" and _is_embedded_in_figure(j))
            and r.box.x2 <= 0.52
            and r.box.y2 > band_y1 + 0.02
            and r.box.y1 < band_y2 - 0.02
            for j, r in enumerate(regions)
            if j not in consumed
        )
        has_right_prose = any(
            r.label in prose_barrier_labels
            and not (r.label == "table" and _is_embedded_in_figure(j))
            and r.box.x1 >= 0.48
            and r.box.y2 > band_y1 + 0.02
            and r.box.y1 < band_y2 - 0.02
            for j, r in enumerate(regions)
            if j not in consumed
        )
        if has_right_prose and cb.x2 <= 0.54:
            valid_panels = [i for i in valid_panels if regions[i].box.x2 <= 0.54]
        elif has_left_prose and cb.x1 >= 0.46:
            valid_panels = [i for i in valid_panels if regions[i].box.x1 >= 0.46]

        if not valid_panels:
            continue

        # Also collect sub-captions (e.g. "(a) ...", "(b) ...") sitting within or directly below these panels.
        ux1 = min(regions[i].box.x1 for i in valid_panels)
        uy1 = min(regions[i].box.y1 for i in valid_panels)
        ux2 = max(regions[i].box.x2 for i in valid_panels)
        uy2 = max(regions[i].box.y2 for i in valid_panels)
        matched_subcaps: list[int] = []
        for si in sub_caps:
            if si in consumed:
                continue
            sb = regions[si].box
            if sb.y1 >= uy1 - 0.01 and sb.y2 <= cb.y1 + 0.006 and sb.x2 >= ux1 - 0.04 and sb.x1 <= ux2 + 0.04:
                matched_subcaps.append(si)

        if len(valid_panels) >= 2 or (len(valid_panels) >= 1 and matched_subcaps):
            all_boxes = [regions[i].box for i in valid_panels] + [regions[si].box for si in matched_subcaps]
            merged_box = NormBox(
                min(b.x1 for b in all_boxes),
                min(b.y1 for b in all_boxes),
                max(b.x2 for b in all_boxes),
                min(cb.y1 - 0.001, max(b.y2 for b in all_boxes)),
            )
            if merged_box.y2 <= merged_box.y1:
                merged_box = NormBox(
                    min(b.x1 for b in all_boxes),
                    min(b.y1 for b in all_boxes),
                    max(b.x2 for b in all_boxes),
                    max(b.y2 for b in all_boxes),
                )
            anchor = valid_panels[0]
            anchor_reg = regions[anchor]
            updated[anchor] = DetectedRegion(
                label=anchor_reg.label,
                confidence=max(regions[i].confidence for i in valid_panels),
                order=min(regions[i].order for i in valid_panels),
                box=merged_box,
            )
            for idx in valid_panels[1:]:
                consumed.add(idx)
            for si in matched_subcaps:
                consumed.add(si)

    return updated, consumed


def _infer_toc_level(label: str, indent: float) -> int:
    lbl = label.strip().rstrip(".")
    if lbl:
        if re.fullmatch(r"[IVXLCDM]+-[A-Z]\d+", lbl):
            return 2
        if re.fullmatch(r"[IVXLCDM]+-[A-Z]", lbl):
            return 1
        if re.fullmatch(r"[IVXLCDM]+", lbl):
            return 0
        if re.fullmatch(r"(?:\d+|[A-Z])(?:\.\d+)*", lbl):
            return min(2, lbl.count("."))
    if indent < 0.015:
        return 0
    if indent < 0.038:
        return 1
    return 2


def parse_toc_entries(spans: list[TextSpan], reg_box: NormBox) -> list[dict]:
    """Parse visual lines of an in-paper Table of Contents region into structured entries."""
    lines, _ = _group_spans_into_lines(spans)
    if not lines:
        return []
    min_x = min(ln[0].box.x1 for ln in lines)
    raw_rows: list[dict] = []
    for ln in lines:
        line_x1 = ln[0].box.x1
        indent = max(0.0, line_x1 - min_x)
        page_str = ""
        body_spans = ln
        # Detect right-aligned page number even when no dot leaders are present (e.g. "1 Introduction    4").
        if (
            len(ln) >= 2
            and re.fullmatch(r"\d{1,4}|[ivxlcdm]{1,6}", ln[-1].text.strip(), re.IGNORECASE)
            and ln[-1].box.x1 >= reg_box.x1 + reg_box.width * 0.78
            and (ln[-1].box.x1 - ln[-2].box.x2) > max(0.012, ln[-1].box.height * 1.1)
        ):
            page_str = ln[-1].text.strip()
            body_spans = ln[:-1]

        line_txt = normalize_typography_spaces(_render_visual_line(body_spans))
        if not page_str:
            m_dot = TOC_DOT_LINE_RE.match(line_txt)
            if m_dot:
                line_txt = m_dot.group(1).strip()
                page_str = m_dot.group(2).strip()
            else:
                m_tail = re.match(r"^(.*?)\s+(\d{1,4})\s*$", line_txt)
                if m_tail and len(m_tail.group(1).strip()) >= 2:
                    line_txt = m_tail.group(1).strip()
                    page_str = m_tail.group(2).strip()
        # Strip trailing dot leaders (". . . ." or "....")
        line_txt = re.sub(r"(?:\s*\.){2,}\s*$", "", line_txt).strip()
        if not line_txt:
            continue

        label = ""
        title = line_txt
        m_lbl = TOC_LABEL_RE.match(line_txt)
        if m_lbl:
            label = m_lbl.group(1).strip()
            title = m_lbl.group(2).strip()
        raw_rows.append(
            {
                "label": label,
                "title": title,
                "page": page_str,
                "indent": indent,
                "level": _infer_toc_level(label, indent),
            }
        )

    # Merge wrapped 2-line TOC titles cleanly.
    entries: list[dict] = []
    i = 0
    while i < len(raw_rows):
        row = raw_rows[i]
        if (
            not row["page"]
            and i + 1 < len(raw_rows)
            and raw_rows[i + 1]["page"]
            and not raw_rows[i + 1]["label"]
            and raw_rows[i + 1]["indent"] >= row["indent"] - 0.005
        ):
            nxt = raw_rows[i + 1]
            entries.append(
                {
                    "label": row["label"],
                    "title": normalize_typography_spaces(f"{row['title']} {nxt['title']}"),
                    "page": nxt["page"],
                    "level": row["level"],
                }
            )
            i += 2
            continue
        if (
            not row["page"]
            and not row["label"]
            and entries
            and row["indent"] > 0.008
        ):
            entries[-1]["title"] = normalize_typography_spaces(f"{entries[-1]['title']} {row['title']}")
            i += 1
            continue
        entries.append(
            {
                "label": row["label"],
                "title": row["title"],
                "page": row["page"],
                "level": row["level"],
            }
        )
        i += 1
    return entries


def _is_toc_like_spans(spans: list[TextSpan], reg_box: NormBox) -> bool:
    lines, _ = _group_spans_into_lines(spans)
    if len(lines) < 3:
        return False
    dot_or_page = 0
    for ln in lines:
        txt = _render_visual_line(ln)
        if TOC_DOT_LINE_RE.match(txt):
            dot_or_page += 1
        elif (
            len(ln) >= 2
            and re.fullmatch(r"\d{1,4}", ln[-1].text.strip())
            and ln[-1].box.x1 >= reg_box.x1 + reg_box.width * 0.80
            and (ln[-1].box.x1 - ln[-2].box.x2) > max(0.02, ln[-1].box.height * 2.0)
        ):
            dot_or_page += 1
    return dot_or_page >= max(3, int(len(lines) * 0.60))


def _split_bullet_segments(spans: list[TextSpan]) -> list[tuple[str | None, list[TextSpan]]]:
    """Split a text region's spans into (bullet_marker_or_None, spans) segments if visual lines start with bullets."""
    lines, drop_cap = _group_spans_into_lines(spans)
    if not lines:
        return [(None, spans)]
    bullet_line_indices = [
        idx
        for idx, ln in enumerate(lines)
        if ln and (ln[0].text in BULLET_CHARS or bool(BULLET_LINE_RE.match(ln[0].text)))
    ]
    if not bullet_line_indices:
        return [(None, spans)]

    segments: list[tuple[str | None, list[TextSpan]]] = []
    cur_marker: str | None = None
    cur_spans: list[TextSpan] = [drop_cap] if drop_cap else []
    for idx, ln in enumerate(lines):
        first = ln[0]
        marker: str | None = None
        rest_ln = ln
        if first.text in BULLET_CHARS:
            marker = first.text
            rest_ln = ln[1:]
        else:
            m = BULLET_LINE_RE.match(first.text)
            if m:
                marker = m.group(1)
                remainder = m.group(2).strip()
                rest_ln = ([TextSpan(remainder, first.box, first.is_inline_img)] if remainder else []) + ln[1:]

        if marker is not None:
            if cur_spans:
                segments.append((cur_marker, cur_spans))
            cur_marker = marker
            cur_spans = list(rest_ln)
        else:
            cur_spans.extend(ln)

    if cur_spans:
        segments.append((cur_marker, cur_spans))
    return segments


def pair_captions(page_blocks: list[dict]) -> list[dict]:
    """Match captions one-to-one, prioritizing numbered main captions over sub-captions."""
    candidates: dict[int, list[tuple[float, int]]] = {}
    for i, blk in enumerate(page_blocks):
        if blk["_label"] != "figure_title" or not blk.get("text"):
            continue
        cb = blk["_box"]
        txt = blk["text"].strip()
        label = re.match(r"^(tab(?:le)?|fig(?:ure)?|alg(?:orithm)?)\.?\s*(?:\d+|[IVXLCDM]+)\b", txt, re.I)
        is_subcap = bool(SUBCAPTION_RE.match(txt)) and not label
        choices = []
        for j, candidate in enumerate(page_blocks):
            kind = candidate.get("asset_label")
            if candidate["type"] != "asset" or kind in ("inline_formula", "display_formula"):
                continue
            ab = candidate["_box"]
            min_w = min(cb.width, ab.width)
            if min_w <= 0:
                continue
            overlap_x = max(0.0, min(cb.x2, ab.x2) - max(cb.x1, ab.x1))
            if overlap_x / min_w < 0.35:
                continue
            dist = min(abs(cb.y1 - ab.y2), abs(ab.y1 - cb.y2))
            if dist > 0.085:
                continue
            if label:
                expected = {"tab": ("table",), "fig": ("image", "chart"), "alg": ("algorithm",)}
                if kind not in expected[label[1][:3].lower()]:
                    dist += 0.08
            elif is_subcap:
                dist += 0.20
            choices.append((dist, j))
        if choices:
            candidates[i] = sorted(choices)

    # Resolve real numbered captions before sub-captions, and least ambiguous pairs first.
    assigned: dict[int, int] = {}
    for i in sorted(
        candidates,
        key=lambda k: (
            1 if (SUBCAPTION_RE.match(page_blocks[k]["text"].strip()) and not MAIN_CAPTION_RE.match(page_blocks[k]["text"].strip())) else 0,
            len(candidates[k]),
            candidates[k][0][0],
        ),
    ):
        for _, j in candidates[i]:
            if j not in assigned:
                assigned[j] = i
                page_blocks[j]["caption"] = page_blocks[i]["text"]
                break
    consumed = set(assigned.values())
    return [b for idx, b in enumerate(page_blocks) if idx not in consumed]


def rejoin_known_upper_wraps(blocks: list[dict]) -> None:
    """Rejoin line-wrapped all-caps/small-caps names (e.g. PIC-TURE -> PICTURE) when the unbroken form exists."""
    unbroken_counts: dict[str, int] = {}
    hyphen_counts: dict[str, int] = {}
    for blk in blocks:
        for field in ("text", "caption"):
            s = blk.get(field) or ""
            if not s:
                continue
            for m in re.findall(r"\b[A-Z]{4,}\b", s):
                unbroken_counts[m] = unbroken_counts.get(m, 0) + 1
            for m in re.findall(r"\b[A-Z]{2,}-[A-Z]{2,}\b", s):
                hyphen_counts[m] = hyphen_counts.get(m, 0) + 1

    if not unbroken_counts or not hyphen_counts:
        return

    replacements: dict[str, str] = {}
    for hyph, h_cnt in hyphen_counts.items():
        joined = hyph.replace("-", "")
        if unbroken_counts.get(joined, 0) > h_cnt:
            replacements[hyph] = joined
    if not replacements:
        return

    pattern = re.compile(r"\b(?:" + "|".join(re.escape(k) for k in replacements) + r")\b")
    for blk in blocks:
        for field in ("text", "caption"):
            s = blk.get(field) or ""
            if s:
                if field == "text" and blk.get("raised_offsets"):
                    # Each repaired wrap removes one hyphen before later markers.
                    removed = [len(s[:m.start()].encode("utf-16-le")) // 2 for m in pattern.finditer(s)]
                    blk["raised_offsets"] = [n - sum(pos < n for pos in removed) for n in blk["raised_offsets"]]
                blk[field] = pattern.sub(lambda m: replacements[m.group(0)], s)


def index_references(blocks: list[dict]) -> list[dict]:
    refs: list[dict] = []
    seen_keys: set[str] = set()
    in_refs_section = False
    passed_refs_section = False
    auto_idx = 1

    for blk in blocks:
        if blk["type"] == "heading":
            if re.match(
                r"^(?:\d+\.?\s+)?(?:references|bibliography)\s*$",
                blk.get("text", "").strip(),
                re.IGNORECASE,
            ):
                in_refs_section = True
                passed_refs_section = True
                blk["section"] = "references"
            elif in_refs_section:
                # Subsequent section headings (e.g. Appendix A/B/C/D, Supplementary) exit References.
                in_refs_section = False
            continue

        if passed_refs_section and not in_refs_section:
            # Restore any post-References appendix blocks mislabeled as bibliography entries by layout detection.
            if blk["type"] == "reference":
                blk["type"] = "paragraph"
                blk["section"] = "body"
            continue

        if blk["type"] == "reference" or (in_refs_section and blk["type"] == "paragraph"):
            blk["type"] = "reference"
            blk["section"] = "references"
            txt = blk.get("text", "").strip()
            if not txt:
                continue
            parts = re.split(r"(?=\[\d{1,4}\]\s+)", txt)
            for part in parts:
                entry = part.strip()
                if not entry:
                    continue
                m = re.match(r"^\[(\d{1,4})\]\s*(.+)$", entry, re.DOTALL)
                if m:
                    key, body = m.group(1), m.group(2).strip()
                else:
                    m_dot = re.match(r"^(\d{1,4})\.\s+(.+)$", entry, re.DOTALL)
                    if m_dot:
                        key, body = m_dot.group(1), m_dot.group(2).strip()
                    else:
                        key, body = str(auto_idx), entry
                auto_idx += 1
                if key not in seen_keys and body:
                    seen_keys.add(key)
                    refs.append({"key": key, "text": body, "block_id": blk["id"]})
    return refs


def build_page_blocks(
    *,
    paper_id: str,
    page_idx: int,
    regions: list[DetectedRegion],
    spans: list[TextSpan],
    high_img: Image.Image | None,
    assets_dir: Path,
    version_assets: bool = False,
    callout_boxes: list[NormBox] | None = None,
) -> list[dict]:
    def save_crop(crop: Image.Image, stem: str) -> str:
        # Different crops must never reuse a URL served with immutable caching.
        if version_assets:
            digest = hashlib.sha256(crop.tobytes()).hexdigest()[:16]
            stem += f"-{crop.width}x{crop.height}-{digest}"
        name = f"{stem}.png"
        crop.save(assets_dir / name, format="PNG")
        return name

    merged_regions = merge_formula_numbers(regions)
    merged_regions, multipanel_consumed = merge_multipanel_figures(merged_regions, spans)

    # Identify bibliography containers wrapping individual reference_content rows.
    outer_ref_indices: set[int] = set()
    for i, r in enumerate(merged_regions):
        if i in multipanel_consumed or r.label != "reference":
            continue
        has_inner = any(
            j != i
            and j not in multipanel_consumed
            and other.label == "reference_content"
            and other.box.area > 0
            and box_intersection(r.box, other.box) / other.box.area > 0.5
            for j, other in enumerate(merged_regions)
        )
        if has_inner:
            outer_ref_indices.add(i)

    # Suppress nested duplicates and child detections captured inside larger assets or containers.
    container_asset_labels = {"table", "image", "chart", "algorithm"}
    protected_from_absorb = {"figure_title", "doc_title", "paragraph_title"}
    absorbed_indices: set[int] = set(multipanel_consumed)

    for i, r in enumerate(merged_regions):
        if i in absorbed_indices or r.box.area <= 0:
            continue
        for j, parent in enumerate(merged_regions):
            if j == i or j in absorbed_indices or parent.box.area <= 0:
                continue
            ov_ratio = box_intersection(r.box, parent.box) / r.box.area
            # 1. Nested duplicate figure_title (e.g. "TABLE V" inside "TABLE V CATEGORIZATION OF TOOLS").
            if r.label == "figure_title" and parent.label == "figure_title" and parent.box.area > r.box.area * 1.15:
                if ov_ratio >= 0.65:
                    absorbed_indices.add(i)
                    break
            # 2. Inner "Abstract" paragraph_title embedded inside an IEEE-style abstract box.
            if r.label == "paragraph_title" and parent.label == "abstract" and parent.box.area > r.box.area * 2.0:
                if ov_ratio >= 0.70:
                    absorbed_indices.add(i)
                    break
            # 3. Non-main figure_title strictly inside an image/chart crop (e.g. diagram labels or sub-captions).
            if r.label == "figure_title" and parent.label in ("image", "chart") and parent.box.area > r.box.area * 2.0:
                if ov_ratio >= 0.45:
                    ftxt = _preview_region_text(r.box, spans)
                    if not MAIN_CAPTION_RE.match(ftxt) and (ov_ratio >= 0.65 or SUBCAPTION_RE.match(ftxt)):
                        absorbed_indices.add(i)
                        break
            if r.label in protected_from_absorb:
                continue
            is_asset_parent = parent.label in container_asset_labels and parent.box.area > r.box.area * 1.15
            is_formula_parent = (
                parent.label == "display_formula"
                and r.label == "inline_formula"
                and parent.box.area > r.box.area * 1.1
            )
            if not (is_asset_parent or is_formula_parent):
                continue
            if ov_ratio >= 0.50:
                absorbed_indices.add(i)
                break

    # Validate vector callout boxes (framed/shaded takeaway boxes) and recover any missed header bars inside them.
    valid_callouts: list[NormBox] = []
    if callout_boxes:
        blocking_labels = {"table", "image", "chart", "algorithm", "display_formula", "abstract", "content"}
        for cb in callout_boxes:
            if cb.area <= 0:
                continue
            blocked = any(
                ri not in absorbed_indices
                and r.label in blocking_labels
                and box_intersection(cb, r.box) / cb.area >= 0.25
                for ri, r in enumerate(merged_regions)
            )
            if blocked:
                continue
            inner_spans = [
                sp for sp in spans if sp.box.area > 0 and box_intersection(sp.box, cb) / sp.box.area >= 0.50
            ]
            if len(inner_spans) < 4:
                continue
            total_chars = sum(len(sp.text) for sp in inner_spans)
            if total_chars < 40:
                continue
            valid_callouts.append(cb)
            # Recover unclaimed header text at the top of a callout card (e.g. white text on a colored header bar).
            unclaimed_top: list[TextSpan] = []
            for sp in inner_spans:
                if sp.box.y1 > cb.y1 + min(0.055, cb.height * 0.40):
                    continue
                covered = any(
                    ri not in absorbed_indices
                    and ri not in outer_ref_indices
                    and r.label not in BLOCK_ASSET_LABELS
                    and box_intersection(sp.box, r.box) / sp.box.area >= 0.25
                    for ri, r in enumerate(merged_regions)
                )
                if not covered:
                    unclaimed_top.append(sp)
            if unclaimed_top:
                hdr_box = _spans_bbox(unclaimed_top, cb)
                if hdr_box.height <= 0.045:
                    merged_regions.append(
                        DetectedRegion(label="paragraph_title", confidence=0.80, order=0.0, box=hdr_box)
                    )

    # Nest inline_formula detections inside parent textual regions (including captions and headings).
    text_like_labels = {
        "text",
        "abstract",
        "footnote",
        "vision_footnote",
        "reference_content",
        "reference",
        "content",
        "figure_title",
        "paragraph_title",
        "doc_title",
    }
    inline_parent: dict[int, int] = {}
    for i, r in enumerate(merged_regions):
        if i in absorbed_indices or r.label != "inline_formula" or r.box.area <= 0:
            continue
        best_p = -1
        best_ratio = 0.40
        for j, parent in enumerate(merged_regions):
            if j == i or j in absorbed_indices or parent.label not in text_like_labels or j in outer_ref_indices:
                continue
            ratio = box_intersection(r.box, parent.box) / r.box.area
            if ratio > best_ratio:
                best_ratio = ratio
                best_p = j
        if best_p >= 0:
            inline_parent[i] = best_p

    # Partition text spans into non-inline regions (inner reference_content claimed first).
    inline_spans: dict[int, list[TextSpan]] = {i: [] for i in inline_parent}
    region_spans: dict[int, list[TextSpan]] = {i: [] for i in range(len(merged_regions))}

    for sp in spans:
        if sp.box.area <= 0:
            continue
        claimed_inline = -1
        best_inline = 0.50
        for ii in inline_parent:
            ratio = box_intersection(sp.box, merged_regions[ii].box) / sp.box.area
            if ratio > best_inline:
                best_inline = ratio
                claimed_inline = ii
        if claimed_inline >= 0:
            inline_spans[claimed_inline].append(sp)
            continue

        best_r = -1
        best_score = 0.22
        for pass_outer in (False, True):
            for ri, reg in enumerate(merged_regions):
                if ri in absorbed_indices or ri in inline_parent or reg.label in BLOCK_ASSET_LABELS:
                    continue
                if (ri in outer_ref_indices) != pass_outer:
                    continue
                ratio = box_intersection(sp.box, reg.box) / sp.box.area
                if ratio > best_score:
                    best_score = ratio
                    best_r = ri
        if best_r >= 0:
            region_spans[best_r].append(sp)

    # Resolve inline_formula segments: keep clean Unicode text, crop garbled/stacked formulas tightly.
    inline_counter = 0
    for ii, parent_idx in inline_parent.items():
        grp = inline_spans[ii]
        ireg = merged_regions[ii]
        if not grp:
            # Guard against false-positive inline_formula boxes sitting inside an already-captured clean text span.
            already_covered = any(
                box_intersection(ireg.box, sp.box) / ireg.box.area >= 0.45
                for sp in region_spans[parent_idx]
                if not sp.is_inline_img and ireg.box.area > 0
            )
            if already_covered or high_img is None:
                continue
            cropped = crop_region(high_img, ireg.box, pad=2)
            if not _crop_has_ink(cropped):
                continue
            inline_counter += 1
            fname = save_crop(cropped, f"p{page_idx + 1}-if{inline_counter}")
            region_spans[parent_idx].append(
                TextSpan(
                    text=f"[[INLINE_IMG:{fname}|{cropped.width}|{cropped.height}]]",
                    box=ireg.box,
                    is_inline_img=True,
                )
            )
            continue

        if needs_inline_image(grp) and high_img is not None:
            inline_counter += 1
            cropped = crop_region(high_img, ireg.box, pad=2)
            fname = save_crop(cropped, f"p{page_idx + 1}-if{inline_counter}")
            region_spans[parent_idx].append(
                TextSpan(
                    text=f"[[INLINE_IMG:{fname}|{cropped.width}|{cropped.height}]]",
                    box=ireg.box,
                    is_inline_img=True,
                )
            )
        else:
            region_spans[parent_idx].extend(grp)

    active_indices = [
        i
        for i in range(len(merged_regions))
        if i not in outer_ref_indices and i not in inline_parent and i not in absorbed_indices
    ]
    ordered_indices = order_page_blocks(active_indices, lambda idx: merged_regions[idx].box)

    def _callout_index_for(box: NormBox) -> int | None:
        if not valid_callouts or box.area <= 0:
            return None
        cx = (box.x1 + box.x2) * 0.5
        cy = (box.y1 + box.y2) * 0.5
        for c_idx, cb in enumerate(valid_callouts):
            if cb.x1 <= cx <= cb.x2 and cb.y1 <= cy <= cb.y2:
                if box_intersection(box, cb) / box.area >= 0.55:
                    return c_idx
        return None

    blocks: list[dict] = []
    block_seq = 0
    for ri in ordered_indices:
        reg = merged_regions[ri]
        label = reg.label

        if label in BLOCK_ASSET_LABELS or label == "inline_formula":
            if high_img is None:
                continue
            block_seq += 1
            block_id = f"p{page_idx + 1}-b{block_seq}"
            cropped = crop_region(high_img, reg.box, pad=CROP_PADDING_PX)
            fname = save_crop(cropped, block_id)
            blocks.append(
                {
                    "id": block_id,
                    "type": "asset",
                    "asset_label": label,
                    "asset_kind": "ink" if label in INK_ASSET_LABELS else "figure",
                    "asset_url": f"/api/papers/{paper_id}/assets/{fname}",
                    "width": cropped.width,
                    "height": cropped.height,
                    "caption": "",
                    "text": "",
                    "page_idx": page_idx,
                    "bbox": reg.box.to_1000(),
                    "section": "body",
                    "_label": label,
                    "_box": reg.box,
                }
            )
            continue

        r_spans = region_spans[ri]
        if not r_spans:
            continue

        # 1. Structured in-paper Table of Contents ("content" label or dot-leader TOC lines).
        if label == "content" or (label == "text" and _is_toc_like_spans(r_spans, reg.box)):
            toc_entries = parse_toc_entries(r_spans, reg.box)
            if len(toc_entries) >= 2:
                block_seq += 1
                block_id = f"p{page_idx + 1}-b{block_seq}"
                plain_toc = "\n".join(
                    " ".join(part for part in (e["label"], e["title"], e["page"]) if part)
                    for e in toc_entries
                )
                blocks.append(
                    {
                        "id": block_id,
                        "type": "toc",
                        "text": plain_toc,
                        "toc_title": "",
                        "toc_entries": toc_entries,
                        "page_idx": page_idx,
                        "bbox": reg.box.to_1000(),
                        "section": "body",
                        "_label": label,
                        "_box": reg.box,
                    }
                )
                continue

        # 2. Bulleted list regions (split multi-bullet regions cleanly into individual list_item blocks).
        if label == "text":
            bullet_segments = _split_bullet_segments(r_spans)
            if any(marker is not None for marker, _ in bullet_segments):
                for marker, seg_spans in bullet_segments:
                    raised_offsets: list[int] = []
                    seg_text = compose_region_text(seg_spans, raised_offsets=raised_offsets)
                    seg_box = _spans_bbox(seg_spans, reg.box)
                    if not seg_text or is_page_decoration(label, seg_text, seg_box):
                        continue
                    block_seq += 1
                    block_id = f"p{page_idx + 1}-b{block_seq}"
                    entry: dict = {
                        "id": block_id,
                        "type": "list_item" if marker is not None else "paragraph",
                        "text": seg_text,
                        "page_idx": page_idx,
                        "bbox": seg_box.to_1000(),
                        "section": "body",
                        "_label": label,
                        "_box": seg_box,
                    }
                    if marker is not None:
                        entry["list_marker"] = marker
                    if raised_offsets:
                        entry["raised_offsets"] = raised_offsets
                    c_idx = _callout_index_for(seg_box)
                    if c_idx is not None:
                        entry["callout_group"] = f"p{page_idx + 1}-c{c_idx + 1}"
                    blocks.append(entry)
                continue

        raised_offsets = []
        text = compose_region_text(r_spans, raised_offsets=raised_offsets)
        if not text or is_page_decoration(label, text, reg.box):
            continue

        block_seq += 1
        block_id = f"p{page_idx + 1}-b{block_seq}"
        if label == "doc_title":
            btype = "title"
            level = 1
        elif label == "paragraph_title":
            btype = "heading"
            level = infer_heading_level(text, label)
        elif label == "abstract":
            btype = "abstract"
            level = None
        elif label in ("reference", "reference_content"):
            btype = "reference"
            level = None
        elif label in ("footnote", "vision_footnote"):
            btype = "footnote"
            level = None
        elif page_idx == 0 and label == "text" and reg.box.y1 >= 0.76 and PAGE1_AFFIL_FOOTNOTE_RE.search(text):
            btype = "footnote"
            level = None
        else:
            btype = "paragraph"
            level = None

        entry = {
            "id": block_id,
            "type": btype,
            "text": text,
            "page_idx": page_idx,
            "bbox": reg.box.to_1000(),
            "section": "references" if btype == "reference" else "body",
            "_label": label,
            "_box": reg.box,
        }
        if level is not None:
            entry["level"] = level
        if raised_offsets:
            entry["raised_offsets"] = raised_offsets
        c_idx = _callout_index_for(reg.box)
        if c_idx is not None and btype in ("heading", "paragraph", "list_item"):
            entry["callout_group"] = f"p{page_idx + 1}-c{c_idx + 1}"
        blocks.append(entry)

    # Drop trivial lone-heading false callouts and mark the opening title inside real callout cards
    # so it renders as a card header and does not pollute the paper's main section outline.
    callout_counts: dict[str, list[dict]] = {}
    for blk in blocks:
        cg = blk.get("callout_group")
        if cg:
            callout_counts.setdefault(cg, []).append(blk)
    for cg, members in callout_counts.items():
        if len(members) == 1 and (members[0]["type"] == "heading" or len(members[0].get("text", "")) < 60):
            members[0].pop("callout_group", None)
            continue
        first = members[0]
        if first["type"] == "heading" or (
            len(members) >= 2 and first["type"] == "paragraph" and len(first.get("text", "")) <= 120
        ):
            first["callout_role"] = "title"

    paired = pair_captions(blocks)
    for b in paired:
        b.pop("_label", None)
        b.pop("_box", None)
    return paired


def consolidate_toc_blocks(blocks: list[dict]) -> list[dict]:
    """Fold standalone CONTENTS headings into toc blocks and merge multi-column/multi-page TOC halves."""
    out: list[dict] = []
    deferred_footnotes: list[dict] = []

    def _flush_footnotes() -> None:
        if deferred_footnotes:
            out.extend(deferred_footnotes)
            deferred_footnotes.clear()

    i = 0
    while i < len(blocks):
        blk = blocks[i]
        # Fold a "CONTENTS" / "Contents" heading immediately preceding a toc block into toc_title.
        if (
            blk["type"] == "heading"
            and TOC_HEADING_RE.match(blk.get("text", "").strip())
            and i + 1 < len(blocks)
            and blocks[i + 1]["type"] == "toc"
        ):
            nxt = dict(blocks[i + 1])
            nxt["toc_title"] = blk["text"].strip()
            blk = nxt
            i += 2
        else:
            i += 1

        if blk["type"] == "toc":
            if out and out[-1]["type"] == "toc" and blk["page_idx"] <= out[-1]["page_idx"] + 1:
                prev = out[-1]
                prev_entries = list(prev.get("toc_entries") or [])
                new_entries = list(blk.get("toc_entries") or [])
                prev["toc_entries"] = prev_entries + new_entries
                prev["text"] = "\n".join(x for x in (prev.get("text", ""), blk.get("text", "")) if x)
                if not prev.get("toc_title") and blk.get("toc_title"):
                    prev["toc_title"] = blk["toc_title"]
                # Expand bbox horizontally when merging two columns on the same page.
                if blk["page_idx"] == prev["page_idx"]:
                    pb, nb = prev["bbox"], blk["bbox"]
                    prev["bbox"] = [min(pb[0], nb[0]), min(pb[1], nb[1]), max(pb[2], nb[2]), max(pb[3], nb[3])]
            else:
                _flush_footnotes()
                out.append(blk)
            continue

        # On Page 1, an IEEE bottom-left affiliation footnote can sit between left-col TOC and right-col TOC.
        # Defer it until right after the unified TOC card finishes so the TOC never splits in half.
        if (
            blk["type"] == "footnote"
            and blk["page_idx"] == 0
            and out
            and out[-1]["type"] == "toc"
            and out[-1]["page_idx"] == 0
            and i < len(blocks)
            and blocks[i]["type"] == "toc"
            and blocks[i]["page_idx"] == 0
        ):
            deferred_footnotes.append(blk)
            continue

        _flush_footnotes()
        out.append(blk)

    _flush_footnotes()
    return out


def merge_split_paragraphs(blocks: list[dict]) -> list[dict]:
    """Merge consecutive paragraph blocks interrupted purely by a column break or page break."""
    merged: list[dict] = []
    for blk in blocks:
        if (
            merged
            and merged[-1]["type"] == "paragraph"
            and blk["type"] == "paragraph"
            and merged[-1].get("section") == "body"
            and blk.get("section") == "body"
            and merged[-1].get("callout_group") == blk.get("callout_group")
        ):
            prev = merged[-1]
            ptxt = prev.get("text", "").rstrip()
            ntxt = blk.get("text", "").lstrip()
            same_page_next_col = (
                blk["page_idx"] == prev["page_idx"] and blk["bbox"][0] > prev["bbox"][2] - 60
            )
            next_page = blk["page_idx"] == prev["page_idx"] + 1
            ends_open = bool(ptxt) and not re.search(r'[.!?:"”’]\s*$', ptxt)
            starts_cont = bool(ntxt) and ntxt[0].islower()
            if (same_page_next_col or next_page) and ends_open and starts_cont:
                prev["text"] = join_lines_with_dehyphenation([ptxt, ntxt])
                if blk.get("raised_offsets"):
                    shift = len(prev["text"].encode("utf-16-le")) // 2 - len(ntxt.encode("utf-16-le")) // 2
                    prev.setdefault("raised_offsets", []).extend(shift + n for n in blk["raised_offsets"])
                continue
        merged.append(blk)
    return merged


def _slice_page1_raw(raw_text: str) -> str:
    cleaned = (raw_text or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    if len(cleaned) <= 2500:
        return cleaned
    head = cleaned[:1600].rstrip()
    tail = cleaned[-900:].lstrip()
    return f"{head}\n\n...\n\n{tail}"


def extract_page1_raw_text(pdf_path: Path) -> tuple[str, dict[str, str]]:
    """Fast read-only extraction of page 1 raw text (headers, footers, arXiv stamps) and PDF metadata."""
    if not pdf_path.is_file():
        return "", {}
    doc = pdfium.PdfDocument(str(pdf_path))
    try:
        meta_raw: dict[str, str] = {}
        try:
            meta_raw = {k: (v or "").strip() for k, v in doc.get_metadata_dict().items()}
        except Exception:
            meta_raw = {}
        pdf_metadata = {
            "title": meta_raw.get("Title", ""),
            "author": meta_raw.get("Author", ""),
            "subject": meta_raw.get("Subject", ""),
            "keywords": meta_raw.get("Keywords", ""),
            "creator": meta_raw.get("Creator", ""),
            "creation_date": meta_raw.get("CreationDate", ""),
        }
        raw_text = ""
        if len(doc) > 0:
            page = doc[0]
            try:
                tp = page.get_textpage()
                try:
                    raw_text = _slice_page1_raw(tp.get_text_range())
                finally:
                    tp.close()
            finally:
                page.close()
        return raw_text, pdf_metadata
    finally:
        doc.close()


def parse_pdf_document(
    *,
    paper_id: str,
    pdf_path: Path,
    paper_dir: Path,
    model_path: Path,
    detector: LayoutDetector,
    panel_confidence: float = 0.22,
    on_progress: Callable[[int], None] | None = None,
) -> dict:
    assets_dir = paper_dir / "assets"
    assets_dir.mkdir(parents=True, exist_ok=True)

    doc = pdfium.PdfDocument(str(pdf_path))
    try:
        if detect_scanned_pdf(doc):
            raise ScannedPdfError()

        meta_raw = {}
        try:
            meta_raw = {k: (v or "").strip() for k, v in doc.get_metadata_dict().items()}
        except Exception:
            meta_raw = {}

        page_count = len(doc)
        all_blocks: list[dict] = []
        page1_raw_text = ""

        for page_idx in range(page_count):
            page = doc[page_idx]
            try:
                if page_idx == 0:
                    try:
                        tp0 = page.get_textpage()
                        try:
                            page1_raw_text = _slice_page1_raw(tp0.get_text_range())
                        finally:
                            tp0.close()
                    except Exception:
                        page1_raw_text = ""
                pw, ph = page.get_size()
                detect_scale = max(0.5, INPUT_SIZE / max(1.0, max(pw, ph)))
                detect_img = render_pil(page, detect_scale)
                regions = detector.detect(detect_img, model_path, panel_confidence=panel_confidence)
                spans = extract_page_spans(page, pw, ph)
                callout_boxes = extract_callout_boxes(page, pw, ph)

                needs_crop = any(
                    r.label in BLOCK_ASSET_LABELS or r.label == "inline_formula" for r in regions
                )
                high_img = None
                if needs_crop:
                    max_scale = MAX_CROP_SIDE / max(1.0, max(pw, ph))
                    crop_scale = min(CROP_RENDER_SCALE, max(1.0, max_scale))
                    high_img = render_pil(page, crop_scale)

                page_blocks = build_page_blocks(
                    paper_id=paper_id,
                    page_idx=page_idx,
                    regions=regions,
                    spans=spans,
                    high_img=high_img,
                    assets_dir=assets_dir,
                    version_assets=True,
                    callout_boxes=callout_boxes,
                )
                all_blocks.extend(page_blocks)
            finally:
                page.close()

            if on_progress and page_count > 0:
                pct = int(round(((page_idx + 1) / page_count) * 85))
                on_progress(min(85, max(5, pct)))

    finally:
        doc.close()

    all_blocks = merge_split_paragraphs(all_blocks)
    rejoin_known_upper_wraps(all_blocks)
    all_blocks = consolidate_toc_blocks(all_blocks)
    references = index_references(all_blocks)
    toc = [
        {
            "block_id": b["id"],
            "level": b.get("level", 1),
            "text": b["text"],
            "page_idx": b["page_idx"],
        }
        for b in all_blocks
        if b["type"] == "heading" and b.get("callout_role") != "title"
    ]

    front_chunks: list[str] = []
    front_len = 0
    for b in all_blocks:
        if b["page_idx"] > 1 and front_len >= 1200:
            break
        t = (b.get("text") or "").strip()
        if not t:
            continue
        front_chunks.append(t)
        front_len += len(t)
        if front_len >= 2400:
            break

    plain_parts: list[str] = []
    for b in all_blocks:
        if b.get("text"):
            plain_parts.append(re.sub(r"\[\[INLINE_IMG:[^\]]+\]\]", "", b["text"]))
        elif b.get("caption"):
            plain_parts.append(b["caption"])

    return {
        "schema_version": 1,
        "coord_space": "normalized_1000",
        "page_count": page_count,
        "pdf_metadata": {
            "title": meta_raw.get("Title", ""),
            "author": meta_raw.get("Author", ""),
            "subject": meta_raw.get("Subject", ""),
            "keywords": meta_raw.get("Keywords", ""),
            "creator": meta_raw.get("Creator", ""),
            "creation_date": meta_raw.get("CreationDate", ""),
        },
        "page1_raw_text": page1_raw_text,
        "blocks": all_blocks,
        "toc": toc,
        "references": references,
        "front_matter_text": "\n\n".join(front_chunks)[:2400],
        "plain_text": "\n\n".join(plain_parts),
    }
