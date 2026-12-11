from __future__ import annotations

import re
import shutil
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
        "\u00ad": "",
    }
)

KEEP_HYPHEN_PREFIXES = frozenset(
    {
        "anti", "auto", "bi", "co", "counter", "cross", "de", "dual", "end",
        "ex", "extra", "few", "fine", "first", "full", "half", "high", "in",
        "inter", "intra", "joint", "large", "left", "long", "low", "meta",
        "mid", "mini", "mis", "multi", "near", "neo", "non", "off", "on",
        "one", "open", "out", "over", "post", "pre", "pro", "pseudo", "quasi",
        "re", "real", "right", "second", "self", "semi", "short", "single",
        "small", "soft", "state", "step", "sub", "super", "task", "text",
        "three", "time", "token", "top", "trans", "tri", "two", "ultra",
        "un", "under", "up", "video", "vision", "visual", "well", "word", "zero",
    }
)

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
    cleaned = cleaned.replace("\r\n", "\n").replace("\r", "\n")
    cleaned = re.sub(r"[ \t]+", " ", cleaned)
    return cleaned.strip()


def needs_inline_image(spans: list[TextSpan]) -> bool:
    if not spans:
        return True
    combined = " ".join(s.text for s in spans).strip()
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
        m_prev = re.search(r"([A-Za-z]{2,})-$", out)
        m_next = re.match(r"^([a-z]{2,})\b", line)
        if m_prev and m_next:
            prefix = m_prev.group(1).lower()
            if prefix in KEEP_HYPHEN_PREFIXES:
                out = out + line
            else:
                out = out[:-1] + line
        else:
            out = out + " " + line
    return re.sub(r"\s{2,}", " ", out).strip()


def compose_region_text(spans: list[TextSpan]) -> str:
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
            if abs(cy - line_cy) <= line_h * 0.62:
                line.append(sp)
                placed = True
                break
        if not placed:
            lines.append([sp])

    lines.sort(key=lambda ln: min(x.box.y1 for x in ln))
    rendered_lines: list[str] = []
    for ln in lines:
        ln.sort(key=lambda x: x.box.x1)
        rendered_lines.append(" ".join(x.text for x in ln if x.text))
    return join_lines_with_dehyphenation(rendered_lines)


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
    """Attach adjacent figure_title blocks to their nearest asset block on the same column lane."""
    consumed: set[int] = set()
    for i, blk in enumerate(page_blocks):
        if blk["_label"] != "figure_title" or not blk.get("text"):
            continue
        cb = blk["_box"]
        best_idx = -1
        best_dist = 0.085
        for j, candidate in enumerate(page_blocks):
            if candidate["type"] != "asset":
                continue
            ab = candidate["_box"]
            min_w = min(cb.width, ab.width)
            if min_w <= 0:
                continue
            overlap_x = max(0.0, min(cb.x2, ab.x2) - max(cb.x1, ab.x1))
            if overlap_x / min_w < 0.35:
                continue
            dist = min(abs(cb.y1 - ab.y2), abs(ab.y1 - cb.y2))
            if dist < best_dist:
                best_dist = dist
                best_idx = j
        if best_idx >= 0:
            existing = page_blocks[best_idx].get("caption", "")
            page_blocks[best_idx]["caption"] = f"{existing} {blk['text']}".strip()
            consumed.add(i)
    return [b for idx, b in enumerate(page_blocks) if idx not in consumed]


def index_references(blocks: list[dict]) -> list[dict]:
    refs: list[dict] = []
    seen_keys: set[str] = set()
    in_refs_section = False
    auto_idx = 1

    for blk in blocks:
        if blk["type"] == "heading" and re.match(
            r"^(?:\d+\.?\s+)?(?:references|bibliography)\s*$",
            blk.get("text", "").strip(),
            re.IGNORECASE,
        ):
            in_refs_section = True
            blk["section"] = "references"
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
) -> list[dict]:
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

    # Nest inline_formula detections inside parent textual regions.
    text_like_labels = {"text", "abstract", "footnote", "vision_footnote", "reference_content", "reference", "content"}
    inline_parent: dict[int, int] = {}
    for i, r in enumerate(merged_regions):
        if r.label != "inline_formula" or r.box.area <= 0:
            continue
        best_p = -1
        best_ratio = 0.55
        for j, parent in enumerate(merged_regions):
            if j == i or parent.label not in text_like_labels or j in outer_ref_indices:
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
                if ri in inline_parent or reg.label in BLOCK_ASSET_LABELS:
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
            fname = f"p{page_idx + 1}-if{inline_counter}.png"
            cropped = crop_region(high_img, ireg.box, pad=2)
            cropped.save(assets_dir / fname, format="PNG")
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
        i for i in range(len(merged_regions)) if i not in outer_ref_indices and i not in inline_parent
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
            fname = f"{block_id}.png"
            cropped = crop_region(high_img, reg.box, pad=CROP_PADDING_PX)
            cropped.save(assets_dir / fname, format="PNG")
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

        text = compose_region_text(region_spans[ri])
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
        blocks.append(entry)

    paired = pair_captions(blocks)
    for b in paired:
        b.pop("_label", None)
        b.pop("_box", None)
    return paired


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
    if assets_dir.exists():
        shutil.rmtree(assets_dir)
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

        for page_idx in range(page_count):
            page = doc[page_idx]
            try:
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
                )
                all_blocks.extend(page_blocks)
            finally:
                page.close()

            if on_progress and page_count > 0:
                pct = int(round(((page_idx + 1) / page_count) * 85))
                on_progress(min(85, max(5, pct)))

    finally:
        doc.close()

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
        },
        "blocks": all_blocks,
        "toc": toc,
        "references": references,
        "front_matter_text": "\n\n".join(front_chunks)[:2400],
        "plain_text": "\n\n".join(plain_parts),
    }
