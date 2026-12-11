from __future__ import annotations

import math

from lede.services.layout_detector import (
    LAYOUT_LABELS,
    NormBox,
    decode_detections,
    is_page_decoration,
    order_page_blocks,
)


def _idx(label: str) -> int:
    return LAYOUT_LABELS.index(label)


def test_decode_thresholds_nms_and_margin_suppression():
    raw = [
        # Margin header (low conf 0.25 accepted in margin band)
        _idx("header"), 0.25, 40, 10, 400, 50, 0,
        # Overlapping body text wrongly detected on exact header slot -> suppressed
        _idx("text"), 0.55, 42, 11, 398, 49, 1,
        # Valid paragraph (order 2)
        _idx("text"), 0.88, 60, 140, 380, 300, 2,
        # Duplicate same-class overlapping paragraph -> suppressed by IoU > 0.60
        _idx("text"), 0.72, 62, 142, 378, 298, 3,
        # Low-confidence chart panel (0.28 >= 0.22) -> kept
        _idx("chart"), 0.28, 420, 160, 760, 400, 1,
        # Sub-threshold body text (0.31 < 0.40) -> dropped
        _idx("text"), 0.31, 60, 500, 380, 620, 4,
        # NaN row -> skipped safely
        _idx("text"), math.nan, 0, 0, 100, 100, 5,
    ]
    regions = decode_detections(raw, width=800, height=800, panel_confidence=0.22)
    labels = [r.label for r in regions]
    assert labels == ["header", "chart", "text"]


def test_order_page_blocks_enforces_top_to_bottom_in_same_lane():
    items = [
        ("left_bottom", NormBox(0.05, 0.50, 0.46, 0.80)),
        ("left_top", NormBox(0.05, 0.15, 0.46, 0.42)),
        ("right_top", NormBox(0.54, 0.15, 0.95, 0.42)),
    ]
    ordered = order_page_blocks(items, lambda x: x[1])
    names = [name for name, _ in ordered]
    assert names.index("left_top") < names.index("left_bottom")
    assert set(names) == {"left_top", "left_bottom", "right_top"}


def test_is_page_decoration():
    assert is_page_decoration("footer", "ACL 2025", NormBox(0.1, 0.94, 0.4, 0.97))
    assert is_page_decoration("aside_text", "arXiv:2502.00412v1", NormBox(0.01, 0.2, 0.04, 0.7))
    assert is_page_decoration("text", "12", NormBox(0.47, 0.93, 0.53, 0.96))
    assert not is_page_decoration("text", "12", NormBox(0.20, 0.45, 0.26, 0.48))
