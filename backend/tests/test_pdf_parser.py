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
    compose_region_text,
    consolidate_toc_blocks,
    index_references,
    infer_heading_level,
    join_lines_with_dehyphenation,
    merge_split_paragraphs,
    normalize_typography_spaces,
    parse_pdf_document,
    rejoin_known_upper_wraps,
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


def test_raised_footnote_preserves_search_text_and_utf16_offsets():
    offsets = []
    text = compose_region_text([
        TextSpan("📖 privacy-aware LRMs.", NormBox(.1, .31, .4, .322)),
        TextSpan("1", NormBox(.402, .308, .405, .314)),
    ], raised_offsets=offsets)
    assert text == "📖 privacy-aware LRMs.1"
    assert offsets == [len(text)]  # astral character takes two UTF-16 units


def test_baseline_digits_are_not_raised_and_multiple_affiliations_are_kept():
    offsets = []
    text = compose_region_text([
        TextSpan("Model 3.", NormBox(.1, .31, .2, .322)),
        TextSpan("1", NormBox(.201, .312, .205, .322)),
        TextSpan("Alice Lin", NormBox(.21, .31, .4, .322)),
        TextSpan("1,2", NormBox(.401, .308, .410, .315)),
    ], raised_offsets=offsets)
    assert text == "Model 3.1 Alice Lin1,2"
    assert offsets == [text.index("1,2")]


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


def test_acronym_compounds_retain_hyphens_only_for_recognized_suffixes():
    assert join_lines_with_dehyphenation(["An LLM-", "based method"]) == "An LLM-based method"
    assert join_lines_with_dehyphenation(["BERT\x02", "style encoder"]) == "BERT-style encoder"
    assert normalize_typography_spaces("AI\x02 assisted review") == "AI-assisted review"
    assert join_lines_with_dehyphenation(["data-", "base"]) == "database"
    assert join_lines_with_dehyphenation(["IN\x02", "formation"]) == "INformation"
    assert normalize_typography_spaces("PIC\x02 TURE") == "PICTURE"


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


def test_table_contained_inline_formulas_are_absorbed_and_caption_math_nests(tmp_path: Path):
    assets_dir = tmp_path / "assets"
    assets_dir.mkdir()
    img = Image.new("RGB", (600, 800), (255, 255, 255))

    regions = [
        DetectedRegion("table", 0.94, 0, NormBox(0.10, 0.10, 0.90, 0.42)),
        # Cell math detections strictly inside the table must NOT spawn standalone blocks
        DetectedRegion("inline_formula", 0.85, 0.1, NormBox(0.45, 0.15, 0.52, 0.17)),
        DetectedRegion("inline_formula", 0.84, 0.2, NormBox(0.55, 0.15, 0.62, 0.17)),
        DetectedRegion("figure_title", 0.88, 1, NormBox(0.10, 0.44, 0.90, 0.49)),
        # Inline math inside the table caption (e.g. p < 0.05) should nest cleanly inside caption text
        DetectedRegion("inline_formula", 0.82, 1.1, NormBox(0.56, 0.46, 0.63, 0.48)),
    ]
    spans = [
        TextSpan("Table 1: Main results with", NormBox(0.12, 0.46, 0.55, 0.48)),
        TextSpan("p < 0.05.", NormBox(0.565, 0.46, 0.625, 0.48)),
    ]

    blocks = build_page_blocks(
        paper_id="p_tbl",
        page_idx=5,
        regions=regions,
        spans=spans,
        high_img=img,
        assets_dir=assets_dir,
    )
    assert len(blocks) == 1
    assert blocks[0]["type"] == "asset"
    assert blocks[0]["asset_label"] == "table"
    assert blocks[0]["caption"] == "Table 1: Main results with p < 0.05."


def test_small_caps_kerning_join_and_known_upper_wrap_rejoin():
    # Exact geometric layout from LaTeX \textsc{Picture}: tight gap + shorter small-caps height
    spans = [
        TextSpan("by P", NormBox(0.1191, 0.4682, 0.1494, 0.4789)),
        TextSpan("ICTURE", NormBox(0.1508, 0.4699, 0.2028, 0.4764)),
        TextSpan("are significant.", NormBox(0.2082, 0.4682, 0.4000, 0.4789)),
    ]
    assert compose_region_text(spans) == "by PICTURE are significant."

    # Line-wrapped \textsc{Picture} with standalone soft-hyphen sentinel
    wrapped_spans = [
        TextSpan("effectiveness of", NormBox(0.5140, 0.5227, 0.8436, 0.5318)),
        TextSpan("P", NormBox(0.8499, 0.5230, 0.8598, 0.5316)),
        TextSpan("IC", NormBox(0.8612, 0.5246, 0.8763, 0.5317)),
        TextSpan("\x02", NormBox(0.8785, 0.5283, 0.8831, 0.5291)),
        TextSpan("TURE", NormBox(0.5145, 0.5408, 0.5559, 0.5478)),
        TextSpan("using LLMs.", NormBox(0.5686, 0.5388, 0.7200, 0.5505)),
    ]
    joined = compose_region_text(wrapped_spans)
    blocks = [
        {"type": "paragraph", "text": "PICTURE outperforms baselines. PICTURE is fast."},
        {"type": "paragraph", "text": joined},
        {"type": "paragraph", "text": "Evaluated on CMU-MOSI."},
    ]
    rejoin_known_upper_wraps(blocks)
    assert blocks[1]["text"] == "effectiveness of PICTURE using LLMs."
    assert blocks[2]["text"] == "Evaluated on CMU-MOSI."


def test_index_references_exits_cleanly_at_appendix_headings():
    blocks = [
        {"id": "p9-b1", "type": "heading", "section": "body", "text": "7 Conclusion"},
        {"id": "p10-b1", "type": "heading", "section": "body", "text": "References"},
        {"id": "p10-b2", "type": "paragraph", "section": "body", "text": "[1] Alex Wilf et al. 2024. Think twice."},
        {"id": "p13-b1", "type": "heading", "section": "body", "text": "A Distinction between Event Hiding and Inhibitory Control"},
        {"id": "p13-b2", "type": "paragraph", "section": "body", "text": "In psychology, inhibitory control refers to..."},
        {"id": "p24-b1", "type": "reference", "section": "references", "text": "Story: {story}"},
    ]
    refs = index_references(blocks)
    assert len(refs) == 1
    assert refs[0]["key"] == "1"
    assert blocks[2]["type"] == "reference"
    assert blocks[2]["section"] == "references"
    assert blocks[4]["type"] == "paragraph"
    assert blocks[4]["section"] == "body"
    assert blocks[5]["type"] == "paragraph"
    assert blocks[5]["section"] == "body"


def test_drop_cap_and_ieee_heading_levels():
    spans = [
        TextSpan("E", NormBox(0.08, 0.660, 0.11, 0.686)),
        TextSpan("Vent", NormBox(0.114, 0.660, 0.150, 0.672)),
        TextSpan("extraction", NormBox(0.156, 0.660, 0.240, 0.672)),
        TextSpan("is", NormBox(0.246, 0.660, 0.265, 0.672)),
        TextSpan("foundational.", NormBox(0.080, 0.676, 0.190, 0.688)),
    ]
    assert compose_region_text(spans) == "Event extraction is foundational."
    assert infer_heading_level("I. INTRODUCTION", "paragraph_title") == 1
    assert infer_heading_level("IX. OPEN CHALLENGES", "paragraph_title") == 1
    assert infer_heading_level("A. Text-based EE", "paragraph_title") == 2
    assert infer_heading_level("2.1.3 Architecture", "paragraph_title") == 3


def test_false_inline_formula_inside_clean_span_and_inner_abstract_title_suppressed(tmp_path: Path):
    assets_dir = tmp_path / "assets"
    assets_dir.mkdir()
    img = Image.new("RGB", (600, 800), (255, 255, 255))

    regions = [
        DetectedRegion("paragraph_title", 0.56, 1, NormBox(0.09, 0.252, 0.15, 0.264)),
        DetectedRegion("abstract", 0.99, 2, NormBox(0.07, 0.252, 0.49, 0.580)),
        # False-positive inline_formula sitting strictly inside a wide clean text span
        DetectedRegion("inline_formula", 0.44, 3, NormBox(0.19, 0.417, 0.23, 0.429)),
    ]
    spans = [
        TextSpan("Abstract", NormBox(0.092, 0.253, 0.148, 0.263)),
        TextSpan("—Large language models", NormBox(0.149, 0.253, 0.480, 0.263)),
        TextSpan("with graph based RAG; and event stores offer memory.", NormBox(0.080, 0.418, 0.485, 0.428)),
    ]
    blocks = build_page_blocks(
        paper_id="p_abs",
        page_idx=0,
        regions=regions,
        spans=spans,
        high_img=img,
        assets_dir=assets_dir,
    )
    assert len(blocks) == 1
    assert blocks[0]["type"] == "abstract"
    assert blocks[0]["text"].startswith("Abstract—Large language models")
    assert "[[INLINE_IMG:" not in blocks[0]["text"]
    assert "graph based RAG; and event stores" in blocks[0]["text"]


def test_structured_toc_and_page1_affiliation_footnote_consolidation(tmp_path: Path):
    assets_dir = tmp_path / "assets"
    assets_dir.mkdir()
    regions = [
        DetectedRegion("paragraph_title", 0.70, 1, NormBox(0.24, 0.60, 0.34, 0.62)),
        DetectedRegion("content", 0.92, 2, NormBox(0.07, 0.63, 0.49, 0.84)),
        DetectedRegion("text", 0.94, 3, NormBox(0.07, 0.85, 0.49, 0.95)),
        DetectedRegion("content", 0.96, 4, NormBox(0.51, 0.25, 0.93, 0.94)),
    ]
    spans = [
        TextSpan("CONTENTS", NormBox(0.245, 0.602, 0.335, 0.618)),
        TextSpan("I", NormBox(0.080, 0.635, 0.090, 0.644)),
        TextSpan("Introduction", NormBox(0.100, 0.635, 0.205, 0.644)),
        TextSpan(". . . . . . .", NormBox(0.220, 0.640, 0.450, 0.643)),
        TextSpan("2", NormBox(0.480, 0.635, 0.488, 0.644)),
        TextSpan("II-A", NormBox(0.104, 0.655, 0.138, 0.664)),
        TextSpan("Text-based EE", NormBox(0.145, 0.655, 0.240, 0.664)),
        TextSpan(". . . . . .", NormBox(0.250, 0.660, 0.450, 0.663)),
        TextSpan("3", NormBox(0.480, 0.655, 0.488, 0.664)),
        TextSpan("II-A1", NormBox(0.129, 0.675, 0.168, 0.684)),
        TextSpan("Trigger Detection", NormBox(0.175, 0.675, 0.310, 0.684)),
        TextSpan(". . . .", NormBox(0.320, 0.680, 0.450, 0.683)),
        TextSpan("3", NormBox(0.480, 0.675, 0.488, 0.684)),
        TextSpan(
            "Alice Lin and Bob Wu are with the National University of Singapore.",
            NormBox(0.075, 0.860, 0.485, 0.900),
        ),
        TextSpan("X", NormBox(0.515, 0.880, 0.528, 0.889)),
        TextSpan("Conclusion", NormBox(0.540, 0.880, 0.635, 0.889)),
        TextSpan(". . . . . .", NormBox(0.650, 0.885, 0.890, 0.888)),
        TextSpan("26", NormBox(0.910, 0.880, 0.925, 0.889)),
        TextSpan("References", NormBox(0.515, 0.900, 0.620, 0.909)),
        TextSpan(". . . . . .", NormBox(0.640, 0.905, 0.890, 0.908)),
        TextSpan("26", NormBox(0.910, 0.900, 0.925, 0.909)),
    ]
    blocks = build_page_blocks(
        paper_id="p_toc",
        page_idx=0,
        regions=regions,
        spans=spans,
        high_img=None,
        assets_dir=assets_dir,
    )
    consolidated = consolidate_toc_blocks(blocks)
    assert [b["type"] for b in consolidated] == ["toc", "footnote"]
    toc_blk = consolidated[0]
    assert toc_blk["toc_title"] == "CONTENTS"
    assert [(e["label"], e["title"], e["page"], e["level"]) for e in toc_blk["toc_entries"]] == [
        ("I", "Introduction", "2", 0),
        ("II-A", "Text-based EE", "3", 1),
        ("II-A1", "Trigger Detection", "3", 2),
        ("X", "Conclusion", "26", 0),
        ("", "References", "26", 0),
    ]


def test_multipanel_figure_merge_bullets_and_callout_header_recovery(tmp_path: Path):
    assets_dir = tmp_path / "assets"
    assets_dir.mkdir()
    img = Image.new("RGB", (600, 800), (255, 255, 255))

    regions = [
        DetectedRegion("image", 0.88, 1, NormBox(0.10, 0.08, 0.46, 0.22)),
        DetectedRegion("image", 0.89, 2, NormBox(0.54, 0.08, 0.90, 0.22)),
        DetectedRegion("figure_title", 0.72, 3, NormBox(0.18, 0.225, 0.38, 0.240)),
        DetectedRegion("figure_title", 0.74, 4, NormBox(0.62, 0.225, 0.82, 0.240)),
        DetectedRegion("figure_title", 0.90, 5, NormBox(0.08, 0.250, 0.44, 0.268)),
        # Callout bullets (header intentionally missed by detector and recovered via callout_boxes)
        DetectedRegion("text", 0.91, 6, NormBox(0.52, 0.79, 0.90, 0.87)),
    ]
    spans = [
        TextSpan("(a) Left Panel", NormBox(0.185, 0.226, 0.375, 0.239)),
        TextSpan("(b) Right Panel", NormBox(0.625, 0.226, 0.815, 0.239)),
        TextSpan("Fig. 3. Unified task overview.", NormBox(0.082, 0.251, 0.435, 0.266)),
        # Unclaimed colored-bar callout title
        TextSpan("Key Difference: Static vs. Dynamic", NormBox(0.54, 0.765, 0.88, 0.780)),
        # Two bullet items inside one text region
        TextSpan("•", NormBox(0.525, 0.795, 0.531, 0.805)),
        TextSpan("First takeaway bullet item here.", NormBox(0.540, 0.795, 0.890, 0.808)),
        TextSpan("•", NormBox(0.525, 0.830, 0.531, 0.840)),
        TextSpan("Second takeaway bullet item here.", NormBox(0.540, 0.830, 0.895, 0.843)),
    ]
    callout_boxes = [NormBox(0.51, 0.755, 0.92, 0.88)]
    blocks = build_page_blocks(
        paper_id="p_multi",
        page_idx=4,
        regions=regions,
        spans=spans,
        high_img=img,
        assets_dir=assets_dir,
        callout_boxes=callout_boxes,
    )
    assets = [b for b in blocks if b["type"] == "asset"]
    assert len(assets) == 1
    assert assets[0]["caption"] == "Fig. 3. Unified task overview."
    assert assets[0]["bbox"][0] <= 105 and assets[0]["bbox"][2] >= 895

    callout_blocks = [b for b in blocks if b.get("callout_group")]
    assert len(callout_blocks) == 3
    assert callout_blocks[0]["callout_role"] == "title"
    assert callout_blocks[0]["text"] == "Key Difference: Static vs. Dynamic"
    assert [b["type"] for b in callout_blocks[1:]] == ["list_item", "list_item"]
    assert [b["text"] for b in callout_blocks[1:]] == [
        "First takeaway bullet item here.",
        "Second takeaway bullet item here.",
    ]


