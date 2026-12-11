from __future__ import annotations

from pathlib import Path

import pytest
from PIL import Image

from lede.config import SAMPLE_DIR
from lede.services.layout_detector import DetectedRegion, NormBox
from lede.services.pdf_parser import (
    ScannedPdfError,
    TextSpan,
    build_page_blocks,
    join_lines_with_dehyphenation,
    merge_split_paragraphs,
    normalize_typography_spaces,
    parse_pdf_document,
)


class _StubDetector:
    def detect(self, _image, _model_path, panel_confidence=0.22):
        return [
            DetectedRegion("header", 0.9, 0, NormBox(0.05, 0.02, 0.90, 0.08)),
            DetectedRegion("paragraph_title", 0.95, 1, NormBox(0.05, 0.30, 0.50, 0.36)),
            DetectedRegion("text", 0.95, 2, NormBox(0.05, 0.36, 0.95, 0.55)),
            DetectedRegion("image", 0.90, 3, NormBox(0.08, 0.55, 0.92, 0.76)),
            DetectedRegion("figure_title", 0.85, 4, NormBox(0.08, 0.76, 0.92, 0.82)),
        ]


def test_dehyphenation_rejoins_broken_words_and_preserves_compounds():
    assert join_lines_with_dehyphenation(["represen-", "tation learning"]) == "representation learning"
    assert join_lines_with_dehyphenation(["multi-", "modal fusion"]) == "multi-modal fusion"
    assert join_lines_with_dehyphenation(["cross-", "attention stack"]) == "cross-attention stack"
    # PDFium soft-hyphen sentinel (0x02) from LaTeX two-column wraps
    assert join_lines_with_dehyphenation(["in\x02", "formation underexplored."]) == "information underexplored."
    assert join_lines_with_dehyphenation(["we in\x02", "troduce AffToM and train\x02", "ing pairs."]) == "we introduce AffToM and training pairs."
    assert join_lines_with_dehyphenation(["Individual Af\x02", "fective Reasoning infers emo\x02", "tions"]) == "Individual Affective Reasoning infers emotions"
    assert join_lines_with_dehyphenation(["a two-stage post\x02", "training pipeline"]) == "a two-stage post-training pipeline"
    assert join_lines_with_dehyphenation(["estimate the post\x02", "erior distribution"]) == "estimate the posterior distribution"
    assert join_lines_with_dehyphenation(["state-of\x02", "the-art MLLMs"]) == "state-of-the-art MLLMs"
    assert join_lines_with_dehyphenation(["Across CMU\x02", "MOSI benchmarks"]) == "Across CMU-MOSI benchmarks"
    assert join_lines_with_dehyphenation(["dy\x02", "namic graphs that explic\x02", "itly capture rela\x02", "tions."]) == "dynamic graphs that explicitly capture relations."


def test_normalize_typography_spaces_and_cross_column_merge():
    raw = "action understanding ( Lian et al. , 2025 ; Cheng et al. , 2024 ; Li et al. , 2025a ) ."
    assert normalize_typography_spaces(raw) == "action understanding (Lian et al., 2025; Cheng et al., 2024; Li et al., 2025a)."

    blocks = [
        {"id": "p1-b1", "type": "paragraph", "section": "body", "page_idx": 0, "bbox": [70, 820, 470, 920], "text": "emotion description,"},
        {"id": "p1-b2", "type": "paragraph", "section": "body", "page_idx": 0, "bbox": [510, 100, 910, 200], "text": "and action understanding."},
    ]
    merged = merge_split_paragraphs(blocks)
    assert len(merged) == 1
    assert merged[0]["text"] == "emotion description, and action understanding."


def test_build_page_blocks_crops_assets_pairs_caption_and_inline_fallback(tmp_path: Path):
    assets_dir = tmp_path / "assets"
    assets_dir.mkdir()
    img = Image.new("RGB", (600, 800), (255, 255, 255))

    regions = [
        DetectedRegion("header", 0.9, 0, NormBox(0.05, 0.02, 0.5, 0.06)),
        DetectedRegion("text", 0.95, 1, NormBox(0.05, 0.15, 0.90, 0.25)),
        DetectedRegion("inline_formula", 0.9, 1.1, NormBox(0.35, 0.16, 0.45, 0.20)),
        DetectedRegion("display_formula", 0.92, 2, NormBox(0.15, 0.30, 0.78, 0.36)),
        DetectedRegion("formula_number", 0.90, 2.1, NormBox(0.84, 0.31, 0.92, 0.35)),
        DetectedRegion("table", 0.91, 3, NormBox(0.10, 0.45, 0.90, 0.62)),
        DetectedRegion("figure_title", 0.88, 4, NormBox(0.10, 0.63, 0.90, 0.67)),
        DetectedRegion("reference_content", 0.93, 5, NormBox(0.05, 0.78, 0.90, 0.84)),
    ]
    spans = [
        TextSpan("Running Header", NormBox(0.06, 0.03, 0.35, 0.05)),
        TextSpan("We optimize", NormBox(0.06, 0.17, 0.30, 0.20)),
        # Private-use math glyph inside inline_formula triggers tight inline image crop
        TextSpan("\ue012", NormBox(0.36, 0.17, 0.44, 0.19)),
        TextSpan("jointly.", NormBox(0.47, 0.17, 0.62, 0.20)),
        TextSpan("Table 1: Main results.", NormBox(0.12, 0.64, 0.50, 0.66)),
        TextSpan("[1] Doe et al. (2024). Paper.", NormBox(0.06, 0.79, 0.65, 0.83)),
    ]

    blocks = build_page_blocks(
        paper_id="p_demo",
        page_idx=0,
        regions=regions,
        spans=spans,
        high_img=img,
        assets_dir=assets_dir,
    )
    assert all("Running Header" not in b.get("text", "") for b in blocks)
    para = next(b for b in blocks if b["type"] == "paragraph")
    assert "[[INLINE_IMG:p1-if1.png|" in para["text"]
    assert (assets_dir / "p1-if1.png").is_file()

    eq = next(b for b in blocks if b.get("asset_label") == "display_formula")
    assert eq["asset_kind"] == "ink"
    assert eq["bbox"][2] >= 900  # merged formula_number box rightward

    tbl = next(b for b in blocks if b.get("asset_label") == "table")
    assert tbl["caption"] == "Table 1: Main results."


def test_parse_real_sample_pdf_with_stub_detector(tmp_path: Path):
    sample_pdf = SAMPLE_DIR / "source.pdf"
    parsed = parse_pdf_document(
        paper_id="p_test",
        pdf_path=sample_pdf,
        paper_dir=tmp_path,
        model_path=tmp_path / "unused.onnx",
        detector=_StubDetector(),  # type: ignore[arg-type]
    )
    assert parsed["page_count"] == 2
    assert parsed["pdf_metadata"]["title"].startswith("Decoupled Cross-Modal Gating")
    assert len(parsed["blocks"]) >= 4
    assert any(b["type"] == "asset" for b in parsed["blocks"])


def test_scanned_pdf_without_text_raises(tmp_path: Path):
    # Minimal valid 1-page PDF containing zero text stream.
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>",
        b"<< /Length 0 >>\nstream\n\nendstream",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offs = [0]
    for i, obj in enumerate(objs, 1):
        offs.append(len(out))
        out.extend(f"{i} 0 obj\n".encode() + obj + b"\nendobj\n")
    xp = len(out)
    out.extend(f"xref\n0 {len(objs)+1}\n0000000000 65535 f \n".encode())
    for off in offs[1:]:
        out.extend(f"{off:010d} 00000 n \n".encode())
    out.extend(f"trailer\n<< /Size {len(objs)+1} /Root 1 0 R >>\nstartxref\n{xp}\n%%EOF\n".encode())
    blank_pdf = tmp_path / "scan.pdf"
    blank_pdf.write_bytes(out)

    with pytest.raises(ScannedPdfError):
        parse_pdf_document(
            paper_id="p_scan",
            pdf_path=blank_pdf,
            paper_dir=tmp_path / "out",
            model_path=tmp_path / "unused.onnx",
            detector=_StubDetector(),  # type: ignore[arg-type]
        )
