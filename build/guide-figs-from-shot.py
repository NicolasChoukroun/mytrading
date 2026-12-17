#!/usr/bin/env python3
"""
Builds the guide's two "real" figures from a screenshot of the terminal.

    python3 build/guide-figs-from-shot.py path/to/screenshot.png

Writes assets/img/guide-overview.jpg (the whole page, 1400 px wide) and
assets/img/guide-price.jpg (the price panel with the numbered badges).

Why this exists: the guide used to illustrate its own UI with drawings
(build/guide-images.py), which is what the sandbox could do with no browser.
A drawing drifts - an illustration still described a layout the app no longer
had. These two figures are crops of the actual terminal
instead, so they cannot describe a layout the app does not have.

The screenshot must be the app at rest: after a symbol and timeframe are
loaded, with whatever overlays the figure should show already on. Capture at
high DPI (a 4K display is ideal) - the crops are scaled down, never up.
"""

import os
import sys
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
IMG = os.path.join(ROOT, "assets", "img")

FONT_B = "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"
ACCENT = (30, 155, 255)
INK = (255, 255, 255)

# Where the price panel sits in a 3840x1973 capture of the default layout.
# If the layout changes, these are the numbers to re-measure: the panel header
# starts under the top bar, and the right edge is where the watchlist begins.
PRICE_CROP = (1300, 58, 3400, 845)

# Badge positions, in the 1200 px-wide crop, keyed to the numbered list in the
# guide's "price panel" section: 1 SuperTrend, 2 VWAP, 3 volume profile,
# 5 EMAs, 6 divergence. 4 (threshold dot rails) and 7 (your own drawings) are
# only badged when the screenshot actually shows them.
BADGES = {
    1: (372, 145),
    2: (640, 262),
    3: (1078, 132),
    5: (455, 146),
    6: (205, 190),
}


def badge(draw, x, y, n, r=13, px=2):
    draw.ellipse([x - r, y - r, x + r, y + r], fill=ACCENT, outline=(255, 255, 255), width=px)
    f = ImageFont.truetype(FONT_B, int(r * 1.25))
    draw.text((x, y + 1), str(n), font=f, fill=INK, anchor="mm")


def main():
    if len(sys.argv) < 2:
        raise SystemExit("usage: python3 build/guide-figs-from-shot.py <screenshot.png>")
    im = Image.open(sys.argv[1]).convert("RGB")

    # The workspace: the whole page, status bar included, as it is on screen.
    ov = im.resize((1400, round(1400 * im.size[1] / im.size[0])), Image.LANCZOS)
    ov.save(os.path.join(IMG, "guide-overview.jpg"), "JPEG", quality=88, optimize=True, progressive=True)

    # The price panel, with the numbered badges.
    crop = im.crop(PRICE_CROP)
    crop = crop.resize((1200, round(1200 * crop.size[1] / crop.size[0])), Image.LANCZOS)
    d = ImageDraw.Draw(crop)
    for n, (x, y) in BADGES.items():
        badge(d, x, y, n)
    crop.save(os.path.join(IMG, "guide-price.jpg"), "JPEG", quality=88, optimize=True, progressive=True)

    print(f"guide-overview.jpg {ov.size}   guide-price.jpg {crop.size}")


if __name__ == "__main__":
    main()
