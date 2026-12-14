"""Generate multi-resolution Lede desktop icons matching the frontend favicon."""
from __future__ import annotations

import argparse
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

BG_COLOR = (47, 93, 80, 255)  # #2F5D50
FG_COLOR = (250, 249, 245, 255)  # #FAF9F5
SIZES = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]

FONT_CANDIDATES = (
    "/System/Library/Fonts/Supplemental/Georgia Bold.ttf",
    r"C:\Windows\Fonts\georgiab.ttf",
    r"C:\Windows\Fonts\georgia.ttf",
    r"C:\Windows\Fonts\timesbd.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf",
)


def _load_font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for candidate in FONT_CANDIDATES:
        if Path(candidate).is_file():
            try:
                return ImageFont.truetype(candidate, size=size)
            except OSError:
                continue
    return ImageFont.load_default(size=size)


def render_icon(output_path: Path) -> None:
    canvas = 1024
    radius = 248
    img = Image.new("RGBA", (canvas, canvas), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    draw.rounded_rectangle((16, 16, canvas - 16, canvas - 16), radius=radius, fill=BG_COLOR)

    font = _load_font(660)
    bbox = draw.textbbox((0, 0), "L", font=font)
    glyph_w = bbox[2] - bbox[0]
    glyph_h = bbox[3] - bbox[1]
    x = (canvas - glyph_w) / 2 - bbox[0] + 10
    y = (canvas - glyph_h) / 2 - bbox[1] - 12
    draw.text((x, y), "L", font=font, fill=FG_COLOR)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    if output_path.suffix == ".icns":
        # Keep the mark inside the standard inset of macOS Dock icons.
        dock = Image.new("RGBA", img.size)
        dock.alpha_composite(img.resize((848, 848), Image.Resampling.LANCZOS), (88, 88))
        dock.save(output_path, format="ICNS")
    else:
        img.save(output_path, format="ICO", sizes=SIZES)


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate Lede .ico application icon.")
    parser.add_argument(
        "--output",
        type=Path,
        default=Path(__file__).resolve().parent / "lede.ico",
        help="Destination .ico file path.",
    )
    args = parser.parse_args()
    render_icon(args.output)
    print(f"Generated icon: {args.output}")


if __name__ == "__main__":
    main()
