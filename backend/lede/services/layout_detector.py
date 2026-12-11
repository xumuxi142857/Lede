from __future__ import annotations

import math
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Sequence

import numpy as np
from PIL import Image

from .model_manager import DEFAULT_MODEL_SPEC

INPUT_SIZE = 800

LAYOUT_LABELS: tuple[str, ...] = (
    "abstract",
    "algorithm",
    "aside_text",
    "chart",
    "content",
    "display_formula",
    "doc_title",
    "figure_title",
    "footer",
    "footer_image",
    "footnote",
    "formula_number",
    "header",
    "header_image",
    "image",
    "inline_formula",
    "number",
    "paragraph_title",
    "reference",
    "reference_content",
    "seal",
    "table",
    "text",
    "vertical_text",
    "vision_footnote",
)

DECORATION_LABELS = frozenset(
    {"header", "header_image", "footer", "footer_image", "number"}
)
PANEL_LABELS = frozenset({"chart", "image"})
CAPTION_LABELS = frozenset({"figure_title", "footnote", "vision_footnote"})
BLOCK_ASSET_LABELS = frozenset(
    {"algorithm", "chart", "image", "table", "display_formula"}
)
INK_ASSET_LABELS = frozenset({"algorithm", "table", "display_formula", "inline_formula"})


@dataclass(frozen=True)
class NormBox:
    """Normalized bounding box with top-left origin in [0.0, 1.0]."""

    x1: float
    y1: float
    x2: float
    y2: float

    @property
    def width(self) -> float:
        return max(0.0, self.x2 - self.x1)

    @property
    def height(self) -> float:
        return max(0.0, self.y2 - self.y1)

    @property
    def area(self) -> float:
        return self.width * self.height

    def to_1000(self) -> list[int]:
        return [
            int(round(self.x1 * 1000)),
            int(round(self.y1 * 1000)),
            int(round(self.x2 * 1000)),
            int(round(self.y2 * 1000)),
        ]


@dataclass(frozen=True)
class DetectedRegion:
    label: str
    confidence: float
    order: float
    box: NormBox


def box_intersection(a: NormBox, b: NormBox) -> float:
    ix = max(0.0, min(a.x2, b.x2) - max(a.x1, b.x1))
    iy = max(0.0, min(a.y2, b.y2) - max(a.y1, b.y1))
    return ix * iy


def box_iou(a: NormBox, b: NormBox) -> float:
    inter = box_intersection(a, b)
    if inter <= 0.0:
        return 0.0
    union = a.area + b.area - inter
    return inter / union if union > 0.0 else 0.0


def in_margin_band(box: NormBox) -> bool:
    return box.y2 <= 0.11 or box.y1 >= 0.93


def is_page_decoration(label: str, text: str, box: NormBox) -> bool:
    if label in DECORATION_LABELS or label == "aside_text":
        return True
    if label not in ("", "text"):
        return False
    stripped = text.strip()
    if not stripped:
        return False
    if (box.y1 < 0.095 or box.y2 > 0.905) and box.width < 0.18 and box.height < 0.045:
        import re

        if re.match(
            r"^(?:page\s+)?[-–—]?\s*(?:\d{1,5}|[ivxlcdm]{1,8})\s*[-–—]?$",
            stripped,
            re.IGNORECASE,
        ):
            return True
    return False


def decode_detections(
    raw_flat: Sequence[float] | np.ndarray,
    *,
    width: int = INPUT_SIZE,
    height: int = INPUT_SIZE,
    panel_confidence: float = 0.22,
    min_confidence: float = 0.40,
    margin_confidence: float = 0.20,
) -> list[DetectedRegion]:
    """Decode PP-DocLayoutV3 7-column output rows [cls, score, x1, y1, x2, y2, order]."""
    arr = np.asarray(raw_flat, dtype=np.float64).ravel()
    count = arr.size // 7
    candidates: list[DetectedRegion] = []
    for i in range(count):
        base = i * 7
        cls_f, conf, rx1, ry1, rx2, ry2, order = arr[base : base + 7]
        if not all(math.isfinite(float(v)) for v in (cls_f, conf, rx1, ry1, rx2, ry2, order)):
            continue
        cls_idx = int(cls_f)
        if cls_idx < 0 or cls_idx >= len(LAYOUT_LABELS) or cls_f != cls_idx:
            continue
        label = LAYOUT_LABELS[cls_idx]
        x1 = max(0.0, min(1.0, float(rx1) / width))
        y1 = max(0.0, min(1.0, float(ry1) / height))
        x2 = max(0.0, min(1.0, float(rx2) / width))
        y2 = max(0.0, min(1.0, float(ry2) / height))
        box = NormBox(x1, y1, x2, y2)
        if box.width <= 0.0 or box.height <= 0.0:
            continue
        if label in PANEL_LABELS or label in CAPTION_LABELS:
            threshold = panel_confidence
        elif label in DECORATION_LABELS and in_margin_band(box):
            threshold = margin_confidence
        else:
            threshold = min_confidence
        if float(conf) < threshold:
            continue
        candidates.append(DetectedRegion(label=label, confidence=float(conf), order=float(order), box=box))

    margin_decor = [r for r in candidates if r.label in DECORATION_LABELS and in_margin_band(r.box)]
    kept: list[DetectedRegion] = []
    for item in sorted(candidates, key=lambda r: r.confidence, reverse=True):
        if (
            item.label not in DECORATION_LABELS
            and in_margin_band(item.box)
            and any(box_iou(item.box, d.box) > 0.80 for d in margin_decor)
        ):
            continue
        suppressed = False
        for existing in kept:
            limit = 0.60 if existing.label == item.label else 0.98
            if box_iou(existing.box, item.box) > limit:
                suppressed = True
                break
        if not suppressed:
            kept.append(item)

    kept.sort(key=lambda r: (r.order, r.box.y1, r.box.x1))
    return kept


def order_page_blocks(items: Sequence, get_box) -> list:
    """Keep predicted cross-column order while enforcing top-to-bottom flow inside shared horizontal lanes."""
    n = len(items)
    if n <= 1:
        return list(items)
    boxes = [get_box(it) for it in items]
    outgoing: list[list[int]] = [[] for _ in range(n)]
    indegree = [0] * n
    for i in range(n):
        a = boxes[i]
        for j in range(n):
            if i == j:
                continue
            b = boxes[j]
            min_w = min(a.width, b.width)
            if min_w <= 0:
                continue
            overlap_x = max(0.0, min(a.x2, b.x2) - max(a.x1, b.x1))
            if overlap_x / min_w >= 0.60 and a.y2 <= b.y1 + 0.004:
                outgoing[i].append(j)
                indegree[j] += 1

    ordered: list = []
    used = [False] * n
    while len(ordered) < n:
        pick = -1
        for i in range(n):
            if not used[i] and indegree[i] == 0:
                pick = i
                break
        if pick < 0:
            # Guard against geometric cycles on overlapping detections.
            return list(items)
        used[pick] = True
        ordered.append(items[pick])
        for nxt in outgoing[pick]:
            indegree[nxt] -= 1
    return ordered


def preprocess_page_image(image: Image.Image) -> np.ndarray:
    rgb = image.convert("RGB")
    if rgb.size != (INPUT_SIZE, INPUT_SIZE):
        rgb = rgb.resize((INPUT_SIZE, INPUT_SIZE), Image.Resampling.BILINEAR)
    arr = np.asarray(rgb, dtype=np.float32) / 255.0
    chw = np.transpose(arr, (2, 0, 1))
    return np.expand_dims(chw, axis=0)


class LayoutDetector:
    """Lazily initialized reusable ONNX Runtime session for PP-DocLayoutV3."""

    def __init__(self, output_name: str = DEFAULT_MODEL_SPEC.output_name) -> None:
        self._output_name = output_name
        self._lock = threading.Lock()
        self._model_path: Path | None = None
        self._session = None

    def _get_session(self, model_path: Path):
        with self._lock:
            if self._session is not None and self._model_path == model_path:
                return self._session
            import onnxruntime as ort

            available = ort.get_available_providers()
            preferred = [
                p
                for p in ("CUDAExecutionProvider", "DmlExecutionProvider", "CoreMLExecutionProvider")
                if p in available
            ]
            providers = [*preferred, "CPUExecutionProvider"]
            opts = ort.SessionOptions()
            opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
            self._session = ort.InferenceSession(str(model_path), sess_options=opts, providers=providers)
            self._model_path = model_path
            return self._session

    def detect(
        self,
        image: Image.Image,
        model_path: Path,
        *,
        panel_confidence: float = 0.22,
    ) -> list[DetectedRegion]:
        session = self._get_session(model_path)
        tensor = preprocess_page_image(image)
        shape = np.array([[INPUT_SIZE, INPUT_SIZE]], dtype=np.float32)
        scale = np.array([[1.0, 1.0]], dtype=np.float32)
        outputs = session.run(
            [self._output_name],
            {"image": tensor, "im_shape": shape, "scale_factor": scale},
        )
        return decode_detections(
            outputs[0],
            width=INPUT_SIZE,
            height=INPUT_SIZE,
            panel_confidence=panel_confidence,
        )
