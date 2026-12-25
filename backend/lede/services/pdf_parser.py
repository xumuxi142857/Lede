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
    "audio": frozenset(),
    "belief": frozenset({"s"}),
    "closed": frozenset(),
    "cross": frozenset({"ed", "es", "ing"}),
    "decision": frozenset({"al", "s"}),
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
    "half": frozenset(),
    "high": frozenset({"er", "est", "light", "lighted", "lighting", "lights", "ly", "ness"}),
    "higher": frozenset(),
    "human": frozenset({"ism", "ist", "istic", "ities", "ity", "ize", "ly", "s"}),
    "joint": frozenset({"ly", "s"}),
    "knowledge": frozenset({"able"}),
    "large": frozenset({"ly", "ness", "r", "st"}),
    "left": frozenset(),
    "long": frozenset({"er", "est", "ing", "itude", "itudinal"}),
    "low": frozenset({"er", "ered", "ering", "ers", "est", "ly"}),
    "lower": frozenset({"ed", "ing", "s"}),
    "mental": frozenset({"ity", "ly"}),
    "meta": frozenset({"bol", "bolic", "bolism", "data", "l", "llic", "phor", "phorical", "physical", "stasis"}),
    "modality": frozenset(),
    "multi": frozenset({"ple", "ples", "pli", "plication", "plicative", "plicity", "plied", "plier", "plies", "ply", "plying", "tude"}),
    "multiple": frozenset({"s"}),
    "non": frozenset({"ce", "e", "entity", "pareil", "sense"}),
    "one": frozenset({"ness", "s"}),
    "open": frozenset({"ed", "er", "ing", "ings", "ly", "ness", "s"}),
    "perspective": frozenset({"s"}),
    "post": frozenset({"age", "al", "ed", "er", "erior", "eriors", "erity", "ing", "pone", "poned", "s", "ulate", "ulated", "ulates", "ure"}),
    "pseudo": frozenset(),
    "quasi": frozenset(),
    "real": frozenset({"ism", "ist", "istic", "istically", "ities", "ity", "izable", "ization", "ize", "ized", "izes", "izing", "ly", "m", "ms"}),
    "right": frozenset({"ful", "ly", "s"}),
    "rubric": frozenset({"s"}),
    "second": frozenset({"ary", "arily", "ly", "s"}),
    "self": frozenset({"ish", "less", "lessness"}),
    "short": frozenset({"age", "ages", "coming", "comings", "cut", "cuts", "en", "ened", "ening", "er", "est", "ly", "ness"}),
    "single": frozenset({"d", "s", "ton", "tons"}),
    "small": frozenset({"er", "est", "ness"}),
    "socio": frozenset({"logical", "logy"}),
    "state": frozenset({"d", "less", "ly", "ment", "ments", "s"}),
    "step": frozenset({"ped", "ping", "s", "wise"}),
    "task": frozenset({"ed", "ing", "s"}),
    "text": frozenset({"book", "books", "ile", "iles", "s", "ual", "ually", "ure", "ures"}),
    "third": frozenset({"ly", "s"}),
    "three": frozenset({"fold"}),
    "time": frozenset({"d", "less", "line", "lines", "ly", "r", "s", "stamp", "stamps"}),
    "token": frozenset({"ization", "ize", "ized", "izer", "izers", "s"}),
    "two": frozenset({"fold"}),
    "video": frozenset({"s"}),
    "vision": frozenset({"ary", "s"}),
    "visual": frozenset({"ization", "izations", "ize", "ized", "izes", "izing", "ly"}),
    "well": frozenset({"being", "ness", "s"}),
    "word": frozenset({"ed", "ing", "ings", "less", "s"}),
    "zero": frozenset({"ed", "es", "ing", "s"}),
}

CTRL_STRIP_RE = re.compile(r"[\x00\x01\x03-\x08\x0b\x0c\x0e-\x1f\x7f]")

MAX_CROP_SIDE = 2800
CROP_RENDER_SCALE = 2.5
CROP_PADDING_PX = 4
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


def compose_region_text(spans: list[TextSpan], *, raised_offsets: list[int] | None = None) -> str:
    if not spans:
        return ""
    # Group spans into horizontal visual lines by vertical center tolerance.
    sorted_spans = sorted(spans, key=lambda s: ((s.box.y1 + s.box.y2) * 0.5, s.box.x1))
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
    rendered_lines: list[str] = []
    raised: list[str] = []
    for ln in lines:
        ln.sort(key=lambda x: x.box.x1)
        avg_h = max(0.008, sum(x.box.height for x in ln) / len(ln))
        buf = ""
        prev_box: NormBox | None = None
        for index, sp in enumerate(ln):
            if raised_offsets is not None and sp.text[:1].isdigit():
                if pattern := _raised_marker(ln, index):
                    raised.append(pattern)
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
                if buf.endswith(SOFT_HYPHEN_MARK) or is_trailing_hyphen or is_small_caps_join or gap < ref_h * 0.25:
                    buf += sp.text
                else:
                    buf += " " + sp.text
            prev_box = sp.box
        rendered_lines.append(buf)
    text = join_lines_with_dehyphenation(rendered_lines)
    # Locate the marker after whitespace normalization and dehyphenation.
    # Ambiguous matches are safer left alone. JS offsets count UTF-16 units.
    if raised_offsets is not None:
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
    return 1


def extract_page_spans(page, page_w: float, page_h: float) -> list[TextSpan]:
    spans: list[TextSpan] = []
    if page_w <= 0 or page_h <= 0:
        return spans
    textpage = page.get_textpage()
    try:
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


def pair_captions(page_blocks: list[dict]) -> list[dict]:
    """Match captions one-to-one, including tables with a caption between them."""
    candidates: dict[int, list[tuple[float, int]]] = {}
    for i, blk in enumerate(page_blocks):
        if blk["_label"] != "figure_title" or not blk.get("text"):
            continue
        cb = blk["_box"]
        label = re.match(r"^(tab(?:le)?|fig(?:ure)?|algorithm)\.?\s*\d", blk["text"], re.I)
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
            choices.append((dist, j))
        if choices:
            candidates[i] = sorted(choices)

    # Resolve the least ambiguous pairs first. A caption directly below a table
    # must not displace another caption whose only possible match is that table.
    assigned: dict[int, int] = {}
    for i in sorted(candidates, key=lambda k: (len(candidates[k]), candidates[k][0][0])):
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

    # Identify bibliography containers wrapping individual reference_content rows.
    outer_ref_indices: set[int] = set()
    for i, r in enumerate(merged_regions):
        if r.label != "reference":
            continue
        has_inner = any(
            j != i
            and other.label == "reference_content"
            and other.box.area > 0
            and box_intersection(r.box, other.box) / other.box.area > 0.5
            for j, other in enumerate(merged_regions)
        )
        if has_inner:
            outer_ref_indices.add(i)

    # Suppress child detections (e.g. table-cell inline_formula / display_formula / stray text)
    # that are already visually captured inside a larger table, figure, chart, or algorithm crop.
    container_asset_labels = {"table", "image", "chart", "algorithm"}
    protected_from_absorb = {"figure_title", "doc_title", "paragraph_title"}
    absorbed_indices: set[int] = set()
    for i, r in enumerate(merged_regions):
        if r.box.area <= 0 or r.label in protected_from_absorb:
            continue
        for j, parent in enumerate(merged_regions):
            if j == i or parent.box.area <= 0:
                continue
            is_asset_parent = parent.label in container_asset_labels and parent.box.area > r.box.area * 1.15
            is_formula_parent = (
                parent.label == "display_formula"
                and r.label == "inline_formula"
                and parent.box.area > r.box.area * 1.1
            )
            if not (is_asset_parent or is_formula_parent):
                continue
            if box_intersection(r.box, parent.box) / r.box.area >= 0.50:
                absorbed_indices.add(i)
                break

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

        raised_offsets: list[int] = []
        text = compose_region_text(region_spans[ri], raised_offsets=raised_offsets)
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
        blocks.append(entry)

    paired = pair_captions(blocks)
    for b in paired:
        b.pop("_label", None)
        b.pop("_box", None)
    return paired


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
    references = index_references(all_blocks)
    toc = [
        {
            "block_id": b["id"],
            "level": b.get("level", 1),
            "text": b["text"],
            "page_idx": b["page_idx"],
        }
        for b in all_blocks
        if b["type"] == "heading"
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
