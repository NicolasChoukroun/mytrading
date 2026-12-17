#!/usr/bin/env python3
"""
Renders the social share card in assets/img/og-card.jpg (1200x630, 1.91:1).

This is a dev tool, not part of the app build. It is what Facebook, X, Telegram,
LinkedIn, Slack and Discord show when the site is shared, and it is a real file on
the server - not inlined - because a crawler will not follow a data: URL. The meta
tags in index.html point at it:

    https://mytrading.nikkoid.com/assets/img/og-card.jpg

Usage:

    python3 build/social-card.py                 # draws the guide's overview figure
    python3 build/social-card.py shot.png        # uses a real screenshot of the site

A screenshot is the better card when there is a fresh one: it shows the terminal
rather than an illustration of it. Any size works - the top-left corner (top bar and
the price panel) is cropped to the band's shape and scaled to 1200 px wide.

Regenerate after a visual change. Telegram wants 1.91:1 and under 5 MB; X's
summary_large_image wants 2:1 or 1.91:1; Facebook wants at least 600x315.
1200x630 satisfies all three.
"""

import os
import sys
from PIL import Image, ImageDraw, ImageFont

S = 3  # supersample; text is the whole point of the caption band
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
IMG = os.path.join(ROOT, "assets", "img")

W, H = 1200, 630
SHOT_H = 430          # the screenshot band; the caption sits under it


def main():
    if len(sys.argv) > 1:
        src = sys.argv[1]
    else:
        src = os.path.join(IMG, "guide-overview.jpg")
    print(f"source: {src}")

    shot = Image.open(src).convert("RGB")
    # Crop the top-left corner to the band's shape, so the top bar and the price
    # panel survive and nothing is squashed.
    want = W / SHOT_H
    sw, sh = shot.size
    if sw / sh > want:
        crop_h = sh
        crop_w = int(round(sh * want))
    else:
        crop_w = sw
        crop_h = int(round(sw / want))
    shot = shot.crop((0, 0, crop_w, crop_h)).resize((W * S, SHOT_H * S), Image.LANCZOS)

    card = Image.new("RGB", (W * S, H * S), hexcol(BG))
    card.paste(shot, (0, 0))

    # Fade the bottom of the screenshot into the band, so the two do not just abut.
    fade_h = 70
    fade = Image.new("RGB", (W * S, fade_h * S), hexcol(BG))
    mask = Image.new("L", (W * S, fade_h * S))
    md = ImageDraw.Draw(mask)
    for y in range(fade_h * S):
        md.line([(0, y), (W * S, y)], fill=int(235 * (y / (fade_h * S)) ** 1.7))
    card.paste(fade, (0, (SHOT_H - fade_h) * S), mask)

    d = ImageDraw.Draw(card)
    x0 = 60 * S

    # Wordmark, two-tone like the app's My<em>Trading</em>.
    f_mark = font(UI_B, 42)
    y_mark = (SHOT_H + 42) * S
    d.text((x0, y_mark), "My", font=f_mark, fill=hexcol(TEXT))
    w_my = d.textlength("My", font=f_mark)
    d.text((x0 + w_my, y_mark), "Trading", font=f_mark, fill=hexcol(ACCENT))

    d.text((x0, (SHOT_H + 100) * S),
           "Price action, MTF MACD, regime radar and RSI divergence",
           font=font(UI, 19), fill=hexcol(DIM))
    d.text((x0, (SHOT_H + 126) * S), "in one self-hosted terminal.",
           font=font(UI, 19), fill=hexcol(DIM))

    d.text(((W - 60) * S, (SHOT_H + 48) * S), "mytrading.nikkoid.com",
           font=font(UI_B, 16), fill=hexcol(MUTED), anchor="ra")

    out = card.resize((W, H), Image.LANCZOS)
    path = os.path.join(IMG, "og-card.jpg")
    out.save(path, "JPEG", quality=92, optimize=True, progressive=True)
    print(f"og-card.jpg: {os.path.getsize(path) // 1024} KB  {W}x{H}")


BG = "#04091C"
TEXT = "#EAF4FF"
DIM = "#8FA9CC"
MUTED = "#6A87B2"
ACCENT = "#1E9BFF"

UI = "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"
UI_B = "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"


def font(path, size):
    return ImageFont.truetype(path, int(size * S))


def hexcol(h):
    return (int(h[1:3], 16), int(h[3:5], 16), int(h[5:7], 16))


if __name__ == "__main__":
    main()
