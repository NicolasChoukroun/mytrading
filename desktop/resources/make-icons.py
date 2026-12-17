#!/usr/bin/env python3
"""Draw the desktop icon set from the app's own mark.

The MyTrading mark (favicon, top bar, chart watermark) is a 32-unit square: a
#08142F rounded tile with three rising bars (#1E9BFF, #1E9BFF, #5FC4FF) and a
light #EAF4FF trend line above them. This script redraws it at 1024 px,
supersampled, and writes the sizes the installers want:

  icon.png        1024x1024 - electron-builder derives the .icns from this
  icon-512.png    512x512   - Linux menu entries, and the README logo
  icon.ico        Windows, every size from 16 to 256
  icon.icns       macOS, if Pillow on this machine can write one

Run: python3 desktop/resources/make-icons.py
"""
from pathlib import Path

from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
UNIT = 32                 # favicon coordinate space
SS = 4                    # supersample factor
TILE = (8, 20, 47, 255)   # #08142F
BAR = (30, 155, 255, 255)   # #1E9BFF
BAR_HI = (95, 196, 255, 255)  # #5FC4FF
LINE = (234, 244, 255, 255)   # #EAF4FF


def mark(size):
    big = size * SS
    k = big / UNIT
    img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((0, 0, big - 1, big - 1), radius=7 * k, fill=TILE)
    for x, y, h, col in ((6, 19, 7, BAR), (13.5, 15, 11, BAR), (21, 10, 16, BAR_HI)):
        d.rounded_rectangle((x * k, y * k, (x + 5) * k, (y + h) * k), radius=1.2 * k, fill=col)
    pts = [(6, 13.5), (13.5, 9.5), (18, 11), (26, 4.5)]
    w = round(1.8 * k)
    d.line([(x * k, y * k) for x, y in pts], fill=LINE, width=w, joint="curve")
    r = w / 2  # round caps, like the SVG's stroke-linecap="round"
    for x, y in (pts[0], pts[-1]):
        d.ellipse((x * k - r, y * k - r, x * k + r, y * k + r), fill=LINE)
    return img.resize((size, size), Image.LANCZOS)


def main():
    master = mark(1024)
    master.save(HERE / "icon.png")
    mark(512).save(HERE / "icon-512.png")

    ico_sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
    master.save(HERE / "icon.ico", sizes=ico_sizes)

    try:
        master.save(HERE / "icon.icns")
        print("wrote icon.icns")
    except (ValueError, OSError) as err:
        # electron-builder converts icon.png itself when no .icns is present.
        print(f"icns skipped ({err}) - electron-builder will derive it from icon.png")

    for name in ("icon.png", "icon-512.png", "icon.ico"):
        path = HERE / name
        print(f"{name}: {path.stat().st_size} bytes")


if __name__ == "__main__":
    main()
