#!/usr/bin/env python3
"""
Renders the drawn figures for the in-app Guide (assets/img/guide-*.jpg).

**guide-overview.jpg and guide-price.jpg are no longer drawn here.** Since
2026-11-28 those two are real crops of the terminal (Nicol's 4K screenshot),
made by build/guide-figs-from-shot.py, because a picture of the actual
interface teaches better than an illustration of it - and the illustration had
drifted from the real thing. fig_overview() and fig_price() are kept for
reference but are
NOT called by __main__, so running this script leaves those two files alone.

This is a dev tool, not part of the app build. The sandbox has no browser, so
the remaining figures are drawn with PIL using the app's own palette
(assets/css/skins.css), the same candle data generator the boot harness uses,
and the same SuperTrend / volume-profile maths as assets/js/supertrend.js and
assets/js/volume-profile.js. They are illustrations of the real UI at 2x, not
pixel captures — regenerate after a visual change:

    python3 build/guide-images.py

Layout, colours and copy here should mirror index.html; the figures are sized
so they read at the ~720 px the guide renders them at.
"""

import math
import os
from PIL import Image, ImageDraw, ImageFont

S = 2  # supersample
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "assets", "img")

# ── Palette (Nikkoid Blue, assets/css/skins.css) ───────────────────────────
BG = "#04091C"
DEEP = "#020610"
ELEV = "#08142F"
ELEV2 = "#0C1C42"
TEXT = "#EAF4FF"
DIM = "#8FA9CC"
MUTED = "#6A87B2"
ACCENT = "#1E9BFF"
UP = "#3DDC97"
DOWN = "#FF6B7A"
ST_UP = "#00c853"
ST_DOWN = "#ff3b30"
VWAP_UP = "#42bda8"
VWAP_DOWN = "#ffb950"
LINE = "#1E3A63"

UI = "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"
UI_B = "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"
MONO = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"
MONO_B = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf"


def font(path, px):
    return ImageFont.truetype(path, int(px * S))


def mix(fg, bg, a):
    """Composite fg over bg at alpha a (both hex)."""
    f = tuple(int(fg[i:i + 2], 16) for i in (1, 3, 5))
    b = tuple(int(bg[i:i + 2], 16) for i in (1, 3, 5))
    return tuple(int(b[i] + (f[i] - b[i]) * a) for i in range(3))


def px(v):
    return int(round(v * S))


def rgba(hexcol, a):
    """A real alpha fill — `mix()` pre-composites, which would paint over the
    candles instead of tinting them."""
    return (int(hexcol[1:3], 16), int(hexcol[3:5], 16), int(hexcol[5:7], 16), int(round(a * 255)))


class Canvas:
    def __init__(self, w, h, bg=BG):
        self.w, self.h = w, h
        self.img = Image.new("RGB", (px(w), px(h)), bg)
        self.d = ImageDraw.Draw(self.img, "RGBA")

    def rect(self, x, y, w, h, fill=None, outline=None, width=1, r=0):
        box = [px(x), px(y), px(x + w), px(y + h)]
        if r:
            self.d.rounded_rectangle(box, radius=px(r), fill=fill, outline=outline, width=max(1, px(width)))
        else:
            self.d.rectangle(box, fill=fill, outline=outline, width=max(1, px(width)))

    def line(self, pts, fill, width=1):
        self.d.line([(px(a), px(b)) for a, b in pts], fill=fill, width=max(1, px(width)), joint="curve")

    def text(self, xy, s, f, fill=TEXT, anchor="la"):
        self.d.text((px(xy[0]), px(xy[1])), s, font=f, fill=fill, anchor=anchor)

    def save(self, name, quality=88):
        out = self.img.resize((self.w, self.h), Image.LANCZOS)
        path = os.path.join(OUT, name)
        out.save(path, "JPEG", quality=quality, optimize=True, progressive=True)
        print(f"{name}: {os.path.getsize(path) // 1024} KB  {self.w}x{self.h}")


# ── Data: same shape as the boot harness ───────────────────────────────────

def candles(n=300, start=40200.0, tf=14400):
    """Regime-switching walk: long swings with real 4h bodies, so the rendered
    chart reads like a market rather than a sine wave."""
    out = []
    p = start
    t0 = 1763000000
    for i in range(n):
        slow = 260 * math.sin(i / 34) + 140 * math.sin(i / 11)
        drift = (slow - p + start) * 0.06
        body = 55 * math.sin(i / 2.7) + 34 * math.cos(i / 5.1) + 26 * math.sin(i / 1.3)
        open_ = p
        close = open_ + drift + body
        wick = 18 + 26 * abs(math.sin(i / 3.7)) + 12 * abs(math.cos(i / 1.9))
        high = max(open_, close) + wick
        low = min(open_, close) - wick * 0.9
        vol = 90 + int(70 * abs(math.sin(i / 5))) + (i * 37) % 50
        out.append({"t": t0 + i * tf, "o": open_, "h": high, "l": low, "c": close, "v": vol})
        p = close
    return out


def rma(vals, period):
    out = [None] * len(vals)
    acc = None
    for i, v in enumerate(vals):
        if v is None:
            continue
        if acc is None:
            acc = v
        else:
            acc = acc + (v - acc) / period
        out[i] = acc
    return out


def atr(rows, period):
    tr = []
    for i, c in enumerate(rows):
        if i == 0:
            tr.append(c["h"] - c["l"])
        else:
            pc = rows[i - 1]["c"]
            tr.append(max(c["h"] - c["l"], abs(c["h"] - pc), abs(c["l"] - pc)))
    return rma(tr, period)


def supertrend(rows, period=22, mult=3):
    atr_a = atr(rows, period)
    long_s, short_s, dirs = [], [], []
    d = 1
    pl = ps = None
    plow = phigh = None
    buys, sells = [], []
    for i, c in enumerate(rows):
        src = (c["h"] + c["l"]) / 2
        a = mult * atr_a[i] if atr_a[i] is not None else None
        high_p, low_p = c["h"], c["l"]
        doji = c["o"] == c["c"] == c["l"] == c["h"]
        ls = src - a if a is not None else None
        lsp = pl if pl is not None else ls
        if ls is not None and ls > 0:
            ls = lsp if doji else (max(ls, lsp) if (plow is not None and plow > lsp) else ls)
        else:
            ls = lsp
        ss = src + a if a is not None else None
        ssp = ps if ps is not None else ss
        if ss is not None and ss > 0:
            ss = ssp if doji else (min(ss, ssp) if (phigh is not None and phigh < ssp) else ss)
        else:
            ss = ssp
        was = d
        if d == -1 and high_p > (ssp if ssp is not None else -1e18):
            d = 1
        elif d == 1 and low_p < (lsp if lsp is not None else 1e18):
            d = -1
        long_s.append(ls)
        short_s.append(ss)
        dirs.append(d)
        line = ls if d == 1 else ss
        if line is not None and i > 0:
            if d == 1 and was == -1:
                buys.append((i, ls))
            if d == -1 and was == 1:
                sells.append((i, ss))
        pl, ps = ls, ss
        plow, phigh = low_p, high_p
    return {"long": long_s, "short": short_s, "dir": dirs, "buys": buys, "sells": sells}


def profile(rows, a, b, nrows=40):
    lo = min(r["l"] for r in rows[a:b + 1])
    hi = max(r["h"] for r in rows[a:b + 1])
    step = (hi - lo) / nrows
    bins = [{"lo": lo + k * step, "hi": lo + (k + 1) * step, "buy": 0.0, "sell": 0.0} for k in range(nrows)]

    def idx(p):
        return max(0, min(nrows - 1, int((p - lo) / step)))

    for r in rows[a:b + 1]:
        first, last = idx(r["l"]), idx(r["h"])
        spread = r["v"] * 0.6 / (last - first + 1)
        buy_v = r["v"] if r["c"] >= r["o"] else 0.0
        for k in range(first, last + 1):
            bins[k]["buy"] += buy_v * 0.6 / (last - first + 1)
            bins[k]["sell"] += (r["v"] - buy_v) * 0.6 / (last - first + 1)
        kb = idx(r["c"])
        bins[kb]["buy"] += buy_v * 0.4
        bins[kb]["sell"] += (r["v"] - buy_v) * 0.4
    totals = [b["buy"] + b["sell"] for b in bins]
    mx = max(totals)
    poc = totals.index(mx)
    target = sum(totals) * 0.7
    lo_i = hi_i = poc
    acc = totals[poc]
    while acc < target and (lo_i > 0 or hi_i < nrows - 1):
        below = totals[lo_i - 1] if lo_i > 0 else -1
        above = totals[hi_i + 1] if hi_i < nrows - 1 else -1
        if below >= above:
            lo_i -= 1
            acc += totals[lo_i]
        else:
            hi_i += 1
            acc += totals[hi_i]
    for k, b in enumerate(bins):
        b["va"] = lo_i <= k <= hi_i
        b["total"] = totals[k]
    return {"bins": bins, "max": mx, "poc": poc, "lo": lo, "hi": hi}


# ── Chart primitives ───────────────────────────────────────────────────────

def price_map(lo, hi, top, height):
    def y(p):
        return top + (hi - p) / (hi - lo) * height
    return y


def draw_candles(cv, rows, a, b, x0, plot_w, lo, hi, top, height, digits=0):
    y = price_map(lo, hi, top, height)
    n = b - a + 1
    slot = plot_w / n
    body = max(1.2, slot * 0.62)
    for k, r in enumerate(rows[a:b + 1]):
        cx = x0 + (k + 0.5) * slot
        up = r["c"] >= r["o"]
        col = UP if up else DOWN
        cv.line([(cx, y(r["h"])), (cx, y(r["l"]))], col, 1)
        y0, y1 = y(max(r["o"], r["c"])), y(min(r["o"], r["c"]))
        cv.rect(cx - body / 2, y0, body, max(1.2, y1 - y0), fill=col)
    return slot, y


def grid(cv, x0, top, w, h, rows_n=4, cols_n=6):
    for i in range(1, rows_n):
        yy = top + h * i / rows_n
        cv.line([(x0, yy), (x0 + w, yy)], mix(LINE, BG, 0.45), 1)
    for i in range(cols_n):
        xx = x0 + w * (i + 0.5) / cols_n
        cv.line([(xx, top), (xx, top + h)], mix(LINE, BG, 0.35), 1)


def pill(cv, x, y, text, f, fg, bg, pad=6, r=3):
    tw = cv.d.textlength(text, font=f) / S
    cv.rect(x, y, tw + pad * 2, f.size / S * 1.25, fill=bg, r=r)
    cv.text((x + pad, y + f.size / S * 0.12), text, f, fg)
    return tw + pad * 2


def buy_sell_marker(cv, cx, cy, kind, label, f, box=None, hide_right=None):
    col = ST_UP if kind == "buy" else ST_DOWN
    top = bottom = right = None
    if box:
        top, bottom, right = box
        cx = max(12, min(right - 12, cx))
    # the label is skipped where the volume profile sits, like a real chart
    if hide_right is not None and cx > hide_right:
        label = ""
    cv.d.ellipse([px(cx - 3), px(cy - 3), px(cx + 3), px(cy + 3)], fill=col)
    if not label:
        return
    up = kind == "buy"
    ty = cy + 7 if up else cy - 7 - f.size / S
    if box:
        ty = max(top + 1, min(bottom - f.size / S - 1, ty))
    cv.text((cx, ty), label, f, col, anchor="ma")


def vwap_series(rows):
    """Cumulative VWAP over the whole window, for the illustration."""
    pv = vol = 0.0
    out = []
    for r in rows:
        hlc = (r["h"] + r["l"] + r["c"]) / 3
        pv += hlc * r["v"]
        vol += r["v"]
        out.append(pv / vol if vol else None)
    return out


def sma(vals, period):
    out = [None] * len(vals)
    for i in range(len(vals)):
        if i + 1 < period:
            continue
        window = vals[i - period + 1 : i + 1]
        out[i] = sum(window) / len(window)
    return out


def threshold_rails(rows):
    """Buy / sell rails from a centred momentum score, so the illustration
    shows the same clustered runs the MTF MACD panel produces."""
    closes = [r["c"] for r in rows]
    base = sma(closes, 20)
    score = [None if base[i] is None else closes[i] - base[i] for i in range(len(rows))]
    vals = [v for v in score if v is not None]
    spread = (sum(v * v for v in vals) / len(vals)) ** 0.5 or 1.0
    buys = [i for i, v in enumerate(score) if v is not None and v > 0.7 * spread]
    sells = [i for i, v in enumerate(score) if v is not None and v < -0.7 * spread]
    return buys, sells


def draw_rails(cv, rows, a, b, slot, top, height, x_offset=0):
    buys, sells = threshold_rails(rows)
    tan = lambda i: (90 + (i * 7) % 60, 70 + (i * 11) % 50, 20 + (i * 5) % 25)
    for i in buys:
        if a <= i <= b:
            x = x_offset + (i - a + 0.5) * slot
            cv.d.ellipse([px(x - 3), px(top + 6), px(x + 3), px(top + 12)], fill=tan(i))
    for i in sells:
        if a <= i <= b:
            # second rail, just below the buys, so both stay at the top
            x = x_offset + (i - a + 0.5) * slot
            cv.d.ellipse([px(x - 3), px(top + 16), px(x + 3), px(top + 22)], fill=tan(i))


def draw_vwap(cv, rows, a, b, slot, y):
    vals = vwap_series(rows)
    for i in range(max(a, 5), b + 1):
        v0, v1 = vals[i - 1], vals[i]
        if v0 is None or v1 is None:
            continue
        prev5 = vals[i - 5] if i >= 5 else None
        col = VWAP_UP if prev5 is None or v1 > prev5 else VWAP_DOWN
        cv.line([((i - 1 - a + 0.5) * slot, y(v0)), ((i - a + 0.5) * slot, y(v1))], col, 1.8)


def chevron(cv, x, y, direction, col, size=5, width=1.4):
    if direction == "down":
        pts = [(x - size, y - size / 2), (x, y + size / 2), (x + size, y - size / 2)]
    elif direction == "right":
        pts = [(x - size / 2, y - size), (x + size / 2, y), (x - size / 2, y + size)]
    else:
        pts = [(x - size, y + size / 2), (x, y - size / 2), (x + size, y + size / 2)]
    cv.line(pts, col, width)


def callout(cv, n, x, y, f):
    cv.d.ellipse([px(x), px(y), px(x + 17), px(y + 17)], fill=ACCENT)
    cv.text((x + 8.5, y + 8.5), str(n), f, "#04122B", anchor="mm")


def st_runs(rows, st, a, b):
    runs = []
    cur = None
    for i in range(a, b + 1):
        d = st["dir"][i]
        v = st["long"][i] if d == 1 else st["short"][i]
        if v is None:
            cur = None
            continue
        if not cur or cur[0] != d:
            cur = [d, []]
            runs.append(cur)
        cur[1].append((i, v))
    return [r for r in runs if len(r[1]) > 1]


def draw_supertrend(cv, rows, st, a, b, slot, y, labels=True, label_font_px=8.5):
    """Fill between ohlc4 and the stop, then the line, then the flip labels —
    the same three layers the price pane paints, in a readable order."""
    runs = st_runs(rows, st, a, b)
    for d, pts in runs:
        col = ST_UP if d == 1 else ST_DOWN
        # from the stop to the side price is trading on: highs in a downtrend,
        # lows in an uptrend — the same fill the app paints
        poly = [((p[0] - a + 0.5) * slot, y(rows[p[0]]["l"] if d == 1 else rows[p[0]]["h"])) for p in pts]
        poly += [((p[0] - a + 0.5) * slot, y(p[1])) for p in reversed(pts)]
        cv.d.polygon([(px(xx), px(yy)) for xx, yy in poly], fill=rgba(col, 0.2))
    return runs


def draw_st_lines(cv, runs, a, slot, y):
    for d, pts in runs:
        cv.line([((p[0] - a + 0.5) * slot, y(p[1])) for p in pts], ST_UP if d == 1 else ST_DOWN, 1.6)


# ── Figure 1: the whole terminal ───────────────────────────────────────────

def fig_overview():
    cv = Canvas(1200, 760)
    all_rows = candles(n=320)
    a, b = 60, 189
    rows = all_rows
    n = len(rows)
    lo = min(r["l"] for r in rows[a:b + 1]) - 40
    hi = max(r["h"] for r in rows[a:b + 1]) + 40
    st = supertrend(rows)

    # top bar
    cv.rect(0, 0, 1200, 36, fill=DEEP)
    cv.line([(0, 36), (1200, 36)], LINE, 1)
    # The MyTrading mark: three rising bars on a rounded tile.
    cv.rect(10, 8, 20, 20, fill=ELEV, r=5)
    cv.rect(13.75, 19.9, 3.1, 4.4, fill=ACCENT, r=1)
    cv.rect(18.4, 17.4, 3.1, 6.9, fill=ACCENT, r=1)
    cv.rect(23.1, 14.3, 3.1, 10.0, fill="#5FC4FF", r=1)
    cv.text((36, 12), "My", font(UI_B, 13), TEXT)
    cv.text((36 + cv.d.textlength("My", font=font(UI_B, 13)) / S, 12), "Trading", font(UI_B, 13), MUTED)
    cv.d.ellipse([px(148), px(15), px(154), px(21)], fill=UP)
    cv.text((160, 12), "BTC/USDT", font(UI_B, 13), TEXT)
    pill(cv, 230, 11, "OKX", font(MONO, 8.5), MUTED, ELEV)
    x = 272
    for i, tf in enumerate(["1m", "5m", "15m", "1h", "4h", "1d", "1w"]):
        active = tf == "4h"
        w = 24
        cv.rect(x, 8, w, 20, fill=ACCENT if active else ELEV, r=3)
        cv.text((x + w / 2, 18), tf, font(UI_B, 9.5), "#FFFFFF" if active else DIM, anchor="mm")
        x += w + 2
    cv.text((790, 12), "32,809.24", font(MONO_B, 13), TEXT)
    cv.text((878, 13), "+0.42%", font(MONO, 10), UP)
    cv.rect(1010, 8, 34, 20, fill=ELEV, r=3)
    cv.text((1027, 18), "100%", font(MONO, 8.5), DIM, anchor="mm")
    pill(cv, 1052, 10, "Nikkoid Blue", font(UI, 9.5), DIM, ELEV)
    # candles-only (crossed eye), guide and settings
    cv.rect(1108, 8, 26, 20, fill=ELEV, r=3)
    cv.d.ellipse([px(1116), px(14), px(1126), px(22)], outline=DIM, width=1)
    cv.line([(1114, 22), (1128, 12)], DIM, 1)
    cv.rect(1138, 8, 26, 20, fill=ELEV, r=3)
    cv.text((1151, 18), "G", font(UI_B, 9), DIM, anchor="mm")
    cv.rect(1168, 8, 26, 20, fill=ELEV, r=3)
    cv.text((1181, 18), "?", font(UI_B, 9), DIM, anchor="mm")

    # workspace split
    rail_x = 880
    cv.rect(0, 36, rail_x, 700, fill=BG)
    cv.rect(rail_x, 36, 320, 700, fill=DEEP)
    cv.line([(rail_x, 36), (rail_x, 736)], LINE, 1)

    # pane 1 head + chart
    cv.rect(0, 36, rail_x, 34, fill=ELEV)
    cv.rect(8, 44, 13, 13, fill=ELEV2, r=2)
    cv.text((14.5, 50.5), "1", font(MONO_B, 8), MUTED, anchor="mm")
    cv.text((28, 43), "BTC/USDT · 4h", font(UI_B, 11), TEXT)
    cv.text((132, 44), "BINANCE spot", font(MONO, 8), MUTED)
    cv.text((300, 44), "O 32,690.04   H 32,830.68   L 32,788.30   C 32,809.24   Vol 123.00", font(MONO, 8.5), MUTED)

    chart_top, chart_h = 70, 392
    plot_w = rail_x - 62
    slot = plot_w / (b - a + 1)
    y = price_map(lo, hi, chart_top, chart_h)
    grid(cv, 0, chart_top, plot_w, chart_h)
    runs = draw_supertrend(cv, rows, st, a, b, slot, y)
    draw_candles(cv, rows, a, b, 0, plot_w, lo, hi, chart_top, chart_h)
    draw_st_lines(cv, runs, a, slot, y)
    draw_vwap(cv, rows, a, b, slot, y)
    draw_rails(cv, rows, a, b, slot, chart_top, chart_h)

    # volume profile docked right
    prof = profile(rows, a, b, 40)
    width = 96
    ph = prof["hi"] - prof["lo"]
    for bnb in prof["bins"]:
        y0 = y(min(prof["hi"], bnb["hi"]))
        y1 = y(max(prof["lo"], bnb["lo"]))
        alpha = 0.42 if bnb["va"] else 0.2
        full = bnb["total"] / prof["max"] * width
        sell = bnb["sell"] / prof["max"] * width
        buy = full - sell
        if buy > 0:
            cv.rect(rail_x - 62 - buy, y0, buy, max(0.8, y1 - y0 - 0.6), fill=rgba(UP, alpha))
        if sell > 0:
            cv.rect(rail_x - 62 - buy - sell, y0, sell, max(0.8, y1 - y0 - 0.6), fill=rgba(DOWN, alpha))
    poc = prof["bins"][prof["poc"]]
    py = y((poc["lo"] + poc["hi"]) / 2)
    cv.d.line([(px(0), px(py)), px(rail_x - 62), px(py)], fill=rgba(ACCENT, 0.35), width=1)
    cv.rect(rail_x - 62 - width, py - 1, width, 2, fill=ACCENT)

    # buy / sell labels (blinking: draw the bright phase)
    fsmall = font(MONO_B, 8)
    for idx, val in st["buys"][-6:]:
        buy_sell_marker(cv, (idx - a + 0.5) * slot, y(val), "buy", "Buy", fsmall, (chart_top, chart_top + chart_h, plot_w), hide_right=plot_w - 96)
    for idx, val in st["sells"][-6:]:
        buy_sell_marker(cv, (idx - a + 0.5) * slot, y(val), "sell", "Sell", fsmall, (chart_top, chart_top + chart_h, plot_w), hide_right=plot_w - 96)

    # price axis
    cv.line([(rail_x - 62, chart_top), (rail_x - 62, chart_top + chart_h)], LINE, 1)
    for k in range(6):
        val = hi - (hi - lo) * k / 5
        yy = chart_top + chart_h * k / 5
        cv.text((rail_x - 56, yy - 5), f"{val:,.0f}", font(MONO, 8), MUTED)

    # drawing rail, icons drawn as vectors (glyphs are font-dependent)
    cv.rect(6, 78, 44, 168, fill=mix(ELEV, BG, 0.85), outline=LINE, r=5)
    for i in range(6):
        bx, by = 10 + (i % 2) * 20, 84 + (i // 2) * 30
        if i == 0:
            cv.rect(bx - 2, by - 2, 18, 18, fill=ACCENT, r=3)
        ink = "#FFFFFF" if i == 0 else DIM
        cxx, cyy = bx + 7, by + 7
        if i == 0:      # cursor
            cv.line([(cxx - 4, cyy - 6), (cxx + 5, cyy), (cxx - 1, cyy + 1), (cxx + 1, cyy + 6)], ink, 1.2)
        elif i == 1:    # trend line
            cv.line([(cxx - 5, cyy + 5), (cxx + 5, cyy - 5)], ink, 1.2)
        elif i == 2:    # horizontal
            cv.line([(cxx - 6, cyy), (cxx + 6, cyy)], ink, 1.2)
        elif i == 3:    # vertical
            cv.line([(cxx, cyy - 6), (cxx, cyy + 6)], ink, 1.2)
        elif i == 4:    # rectangle
            cv.rect(cxx - 5, cyy - 4, 10, 8, outline=ink, width=1)
        else:           # measure
            cv.line([(cxx - 5, cyy + 4), (cxx + 5, cyy - 4)], ink, 1.2)
            cv.line([(cxx - 5, cyy + 1), (cxx - 5, cyy + 4)], ink, 1)
            cv.line([(cxx + 5, cyy - 4), (cxx + 5, cyy - 1)], ink, 1)

    # panes 2-4
    # multi-timeframe matrix strip above pane 2
    cv.rect(0, 466, rail_x, 24, fill=DEEP)
    cells = [("15m", "▲", UP), ("1h", "▲", UP), ("4h", "▼", DOWN), ("1d", "▲", UP), ("1w", "▼", DOWN)]
    for i, (tf, arrow, col) in enumerate(cells):
        cw = rail_x / len(cells)
        cv.line([(i * cw, 466), (i * cw, 490)], LINE, 1)
        cv.text((i * cw + 12, 472), tf, font(MONO_B, 7.5), MUTED)
        cv.text((i * cw + 38, 471), arrow, font(UI, 8), col)
        cv.text((i * cw + 52, 472), str(28 + i * 11), font(MONO, 7.5), DIM)

    labels = ["2  MTF MACD + RSI   Nikko", "3  Regime radar   Quant", "4  RSI divergence   Nikko v1.1"]
    top = 490
    for k, lab in enumerate(labels):
        h = 76
        cv.rect(0, top, rail_x, 26, fill=mix(ELEV, BG, 0.6))
        cv.rect(8, top + 7, 12, 12, fill=ELEV2, r=2)
        cv.text((14, top + 13), str(k + 2), font(MONO_B, 7.5), MUTED, anchor="mm")
        cv.text((26, top + 6), lab, font(UI_B, 10), TEXT)
        cv.rect(0, top + 26, rail_x, h, fill=BG)
        zero = top + 26 + h / 2
        cv.line([(0, zero), (rail_x, zero)], mix(LINE, BG, 0.5), 1)
        if k == 0:
            # histogram with a signal line, as panel 2 draws it
            bw = 6
            for i in range(0, int(rail_x), bw):
                v = math.sin(i / 31) * 0.55 + math.sin(i / 9) * 0.2
                col = mix(UP if v >= 0 else DOWN, BG, 0.55)
                cv.rect(i + 1, zero - max(0, v) * h * 0.4, bw - 2, abs(v) * h * 0.4, fill=col)
            pts = [(i, zero - (math.sin(i / 31) * 0.3) * h * 0.4) for i in range(0, rail_x, 5)]
            cv.line(pts, ACCENT, 1.1)
        elif k == 1:
            pts = [(i, zero - (math.sin(i / 27) * 0.5 + math.sin(i / 8) * 0.12) * h * 0.4) for i in range(0, rail_x, 4)]
            cv.line(pts, "#00d26a", 1.2)
            pts2 = [(i, zero - (math.cos(i / 33) * 0.35) * h * 0.4) for i in range(0, rail_x, 4)]
            cv.line(pts2, "#ffa500", 1.1)
        else:
            fillpts = [(i, zero - (math.sin(i / 29) * 0.45) * h * 0.4) for i in range(0, rail_x, 4)]
            poly = [(0, zero)] + fillpts + [(rail_x, zero)]
            cv.d.polygon([(px(a_), px(b_)) for a_, b_ in poly], fill=rgba("#2196f3", 0.1))
            cv.line(fillpts, "#a78bfa", 1.2)
            cv.rect(0, zero - h * 0.22, rail_x, h * 0.44, outline=None, fill=rgba("#f7a600", 0.05))
        cv.rect(rail_x - 34, top + 3, 26, 20, fill=ELEV, r=3)
        cv.text((rail_x - 21, top + 13), "⌄", font(UI, 9), DIM, anchor="mm")
        top += 26 + h + 2

    # watchlist
    cv.text((rail_x + 12, 46), "Watchlist", font(UI_B, 11), TEXT)
    cv.text((rail_x + 74, 47), "29", font(UI, 9), MUTED)
    for i, g in enumerate(["+", "✎", "⟳"]):
        cv.rect(rail_x + 250 + i * 20, 42, 17, 17, fill=ELEV, outline=LINE, r=3)
        cv.text((rail_x + 258.5 + i * 20, 50.5), g, font(UI, 8), DIM, anchor="mm")
    cv.text((rail_x + 12, 72), "Symbol", font(UI, 8), MUTED)
    cv.text((rail_x + 214, 72), "Last", font(UI, 8), MUTED)
    cv.text((rail_x + 262, 72), "Chg%", font(UI, 8), MUTED)
    cv.line([(rail_x, 84), (1200, 84)], LINE, 1)

    # The same tickers the app ships with: spot gold and the FX majors directly,
    # and the ETFs the free Twelve Data plan serves for the indices, silver,
    # Brent and the dollar index (see CATALOG in assets/js/app.js).
    wl = [("Markets", None), ("VIXY", "22.29"), ("TSLA", "384.68"), ("NVDA", "155.38"), ("GOLD", "3,528.26"),
          ("SLV", "36.84"), ("BNO", "57.75"), ("EUR/USD", "1.0942"), ("UUP", "29.63"),
          ("DIA", "499.74"), ("Crypto", None), ("BTC/USDT", "32,809.24"), ("ETH/USDT", "3,120.44"),
          ("SOL/USDT", "138.20"), ("HYPE/USDT", "28.40"), ("PEPE/USDT", "0.0000068"), ("MINA/USDT", "0.162")]
    yy = 94
    for sym, val in wl:
        if val is None:
            cv.text((rail_x + 12, yy), sym, font(UI_B, 8.5), MUTED)
            cv.line([(rail_x + 12 + len(sym) * 5.6, yy + 9), (1190, yy + 9)], mix(LINE, BG, 0.6), 1)
            yy += 22
            continue
        active = sym == "BTC/USDT"
        if active:
            cv.rect(rail_x, yy - 4, 320, 20, fill=ELEV2)
            cv.rect(rail_x, yy - 4, 2, 20, fill=ACCENT)
        cv.text((rail_x + 20, yy), "☆", font(UI, 8), mix(MUTED, DEEP, 0.7))
        cv.d.ellipse([px(rail_x + 12), px(yy + 3), px(rail_x + 16), px(yy + 7)],
                     fill={"BTC/USDT": "#f7931a", "ETH/USDT": "#8f9fd6", "SOL/USDT": "#22c1a3"}.get(sym, "#4c8dff"))
        cv.text((rail_x + 22, yy), sym, font(UI_B, 9), TEXT if active else DIM)
        cv.text((rail_x + 248, yy), val, font(MONO, 8.5), DIM, anchor="ra")
        cv.text((rail_x + 300, yy), "—", font(MONO, 8.5), MUTED, anchor="ra")
        yy += 20

    # status bar
    cv.rect(0, 736, 1200, 24, fill=DEEP)
    cv.line([(0, 736), (1200, 736)], LINE, 1)
    cv.d.ellipse([px(10), px(745), px(15), px(750)], fill=UP)
    cv.text((19, 741), "live", font(MONO, 8), MUTED)
    cv.text((62, 741), "107.5 tick/s · 0 ms lag", font(MONO, 8), MUTED)
    cv.text((206, 741), "Binance · spot", font(MONO, 8), MUTED)
    cv.text((300, 741), "21:04:12 GMT+1", font(MONO, 8), MUTED)
    cv.text((1140, 741), "/ search   ? shortcuts", font(MONO, 8), MUTED, anchor="ra")

    cv.save("guide-overview.jpg")


# ── Figure 2: the price pane close-up ──────────────────────────────────────

def fig_price():
    cv = Canvas(980, 540)
    rows = candles(n=105)
    a, b = 0, len(rows) - 1
    lo = min(r["l"] for r in rows) - 30
    hi = max(r["h"] for r in rows) + 30
    st = supertrend(rows)

    cv.rect(0, 0, 980, 540, fill=BG)
    cv.rect(0, 0, 980, 36, fill=ELEV)
    cv.text((14, 11), "1", font(MONO_B, 9), MUTED)
    cv.text((30, 10), "BTC/USDT · 4h", font(UI_B, 12), TEXT)
    cv.text((146, 11), "BINANCE spot", font(MONO, 8.5), MUTED)
    cv.text((330, 11), "O 32,690.04   H 32,830.68   L 32,788.30   C 32,809.24", font(MONO, 8.5), DIM)

    top, h = 36, 470
    plot_w = 860
    slot = plot_w / (b - a + 1)
    y = price_map(lo, hi, top, h)
    grid(cv, 0, top, plot_w, h, 5, 7)
    runs = draw_supertrend(cv, rows, st, a, b, slot, y)
    draw_candles(cv, rows, a, b, 0, plot_w, lo, hi, top, h)
    draw_st_lines(cv, runs, a, slot, y)
    draw_vwap(cv, rows, a, b, slot, y)
    draw_rails(cv, rows, a, b, slot, top, h)

    prof = profile(rows, 0, len(rows) - 1, 44)
    width = 120
    for bnb in prof["bins"]:
        y0 = y(min(prof["hi"], bnb["hi"]))
        y1 = y(max(prof["lo"], bnb["lo"]))
        alpha = 0.42 if bnb["va"] else 0.2
        full = bnb["total"] / prof["max"] * width
        sell = bnb["sell"] / prof["max"] * width
        buy = full - sell
        if buy > 0:
            cv.rect(plot_w - buy, y0, buy, max(0.8, y1 - y0 - 0.7), fill=rgba(UP, alpha))
        if sell > 0:
            cv.rect(plot_w - buy - sell, y0, sell, max(0.8, y1 - y0 - 0.7), fill=rgba(DOWN, alpha))
    poc = prof["bins"][prof["poc"]]
    py = y((poc["lo"] + poc["hi"]) / 2)
    cv.d.line([(px(0), px(py)), px(plot_w), px(py)], fill=rgba(ACCENT, 0.35), width=1)
    cv.rect(plot_w - width, py - 1.2, width, 2.4, fill=ACCENT)

    fsmall = font(MONO_B, 8.5)
    for idx, val in st["buys"]:
        buy_sell_marker(cv, (idx - a + 0.5) * slot, y(val), "buy", "Buy", fsmall, (top, top + h, plot_w), hide_right=plot_w - 130)
    for idx, val in st["sells"]:
        buy_sell_marker(cv, (idx - a + 0.5) * slot, y(val), "sell", "Sell", fsmall, (top, top + h, plot_w), hide_right=plot_w - 130)

    # axis
    cv.line([(plot_w, top), (plot_w, top + h)], LINE, 1)
    for k in range(6):
        val = hi - (hi - lo) * k / 5
        yy = top + h * k / 5
        cv.text((plot_w + 8, yy - 5), f"{val:,.0f}", font(MONO, 8.5), MUTED)

    # callouts
    fnum = font(UI_B, 10)
    callout(cv, 1, 126, 48, fnum)   # the stop line and its flip label
    callout(cv, 2, 268, 452, fnum)  # Buy marker on the stop
    callout(cv, 3, 812, 40, fnum)   # the docked profile
    callout(cv, 4, 748, 128, fnum)  # POC line
    callout(cv, 5, 246, 196, fnum)  # VWAP line
    callout(cv, 6, 40, 44, fnum)    # the two threshold rails at the top

    cv.save("guide-price.jpg")


# ── Figure 3: Settings, with the new groups ────────────────────────────────

def fig_settings():
    cv = Canvas(760, 850)
    cv.rect(0, 0, 760, 850, fill=mix(DEEP, BG, 0.35))
    cv.rect(70, 20, 620, 810, fill=BG, outline=LINE, r=6)
    cv.rect(70, 20, 620, 46, fill=ELEV)
    cv.text((92, 34), "Settings", font(UI_B, 14), TEXT)
    cv.line([(659, 39), (665, 45)], DIM, 1.2)
    cv.line([(665, 39), (659, 45)], DIM, 1.2)

    f_leg = font(UI_B, 10)
    f_lab = font(UI, 9.5)

    def fieldset(x, y, w, h, title):
        cv.rect(x, y, w, h, fill=mix(ELEV, BG, 0.25), outline=mix(LINE, BG, 0.8), r=4)
        tw = cv.d.textlength(title, font=f_leg) / S
        cv.rect(x + 12, y - 7, tw + 10, 15, fill=BG)
        cv.text((x + 17, y - 7), title, f_leg, DIM)

    def box(x, y, on=True):
        cv.rect(x, y, 13, 13, fill=ACCENT if on else ELEV, outline=ACCENT if on else LINE, r=2)
        if on:
            cv.line([(x + 2.8, y + 6.6), (x + 5.4, y + 9.6), (x + 10.2, y + 3.4)], "#FFFFFF", 1.4)

    def check(x, y, label, on=True):
        box(x, y, on)
        cv.text((x + 19, y), label, f_lab, DIM if on else MUTED)
        return cv.d.textlength(label, font=f_lab) / S + 19

    def radio(x, y, label, on=False):
        cv.d.ellipse([px(x), px(y), px(x + 13), px(y + 13)], fill=ELEV, outline=ACCENT if on else LINE, width=max(1, px(1)))
        if on:
            cv.d.ellipse([px(x + 4), px(y + 4), px(x + 9), px(y + 9)], fill=ACCENT)
        cv.text((x + 19, y), label, f_lab, TEXT if on else DIM)
        return cv.d.textlength(label, font=f_lab) / S + 19

    def number(x, y, label, value, w=84):
        cv.text((x, y), label, f_lab, MUTED)
        cv.rect(x, y + 15, w, 22, fill=ELEV, outline=LINE, r=3)
        cv.text((x + 8, y + 21), value, font(MONO, 9.5), TEXT)

    def check_row(x, y, items, col_w, gap=18):
        cx = x
        for label in items:
            w = cv.d.textlength(label, font=f_lab) / S + 19
            if cx != x and cx + w > x + col_w:
                cx = x + col_w + gap
            check(cx, y, label)
            cx += w + 18
        return cx

    # Supertrend
    fieldset(90, 82, 580, 132, "Supertrend — price pane")
    check_row(104, 100, ["Draw supertrend"], 560)
    number(104, 122, "ATR period", "22")
    number(204, 122, "ATR multiplier", "3")
    check_row(104, 172, ["Take wicks into account", "Show Buy/Sell labels"], 560)
    check_row(104, 192, ["Highlight state (fill)", "Blink Buy/Sell labels"], 560)

    # VWAP radio
    fieldset(90, 236, 580, 104, "VWAP — price pane")
    rx = 104
    for label, on in [("None", False), ("VWAP 1 · session", True), ("VWAP 2 · weekly", False)]:
        rx += radio(rx, 254, label, on) + 18
    number(104, 288, "Bars drawn", "250", 90)

    # Volume profile
    fieldset(90, 362, 580, 116, "Volume profile — docked right")
    check_row(104, 380, ["Draw volume profile"], 560)
    check_row(104, 400, ["Split buy / sell colours", "Point-of-control line"], 560)
    number(104, 426, "Rows", "48")
    number(204, 426, "Width (px)", "110")
    number(304, 426, "Value area %", "70")

    # Regime radar (panel 3) — engine
    fieldset(90, 500, 580, 152, "Regime radar — engine")
    number(104, 516, "ADX / DMI length", "14")
    number(214, 516, "Choppiness length", "14")
    number(324, 516, "Efficiency length", "14")
    number(434, 516, "ADX trend threshold", "25")
    number(104, 560, "Choppiness ceiling", "61.8")
    number(214, 560, "Squeeze BB length", "20")
    number(324, 560, "Squeeze BB width (σ)", "2")
    number(434, 560, "Squeeze KC length", "20")
    number(104, 604, "Squeeze KC width (TR×)", "1.5")

    # Regime radar (panel 3) — display
    fieldset(90, 682, 580, 84, "Regime radar — display")
    check_row(104, 698, ["Regime background wash", "Draw ADX", "Draw +DI / −DI ribbon"], 560)
    check_row(104, 722, ["Draw choppiness index", "Draw efficiency ratio", "Draw squeeze dots"], 560)

    cv.rect(90, 780, 580, 10, fill=mix(ELEV, BG, 0.4))
    for dx in (-6, 0, 6):
        cv.d.ellipse([px(376 + dx - 1.5), px(782), px(376 + dx + 1.5), px(785)], fill=MUTED)
    cv.rect(520, 790, 66, 24, fill=ELEV, outline=LINE, r=4)
    cv.text((553, 797), "Cancel", font(UI, 10), DIM, anchor="ma")
    cv.rect(594, 790, 66, 24, fill="#0B72CC", r=4)
    cv.text((627, 797), "Save", font(UI_B, 10), "#FFFFFF", anchor="ma")
    cv.save("guide-settings.jpg")


# ── Figure 5: a phone ─────────────────────────────────────────────────────

def fig_mobile():
    cv = Canvas(360, 620)
    cv.rect(0, 0, 360, 620, fill=DEEP)
    cv.rect(0, 0, 360, 86, fill=DEEP)
    cv.d.ellipse([px(10), px(9), px(16), px(15)], fill=UP)
    cv.text((21, 6), "BTC/USDT", font(UI_B, 11), TEXT)
    pill(cv, 92, 6, "OKX", font(MONO, 7), MUTED, ELEV)
    x = 8
    for tf in ["1m", "5m", "15m", "1h", "4h", "1d", "1w"]:
        active = tf == "4h"
        cv.rect(x, 26, 34, 20, fill=ACCENT if active else ELEV, r=3)
        cv.text((x + 17, 36), tf, font(UI_B, 8.5), "#FFFFFF" if active else DIM, anchor="mm")
        x += 36
    cv.rect(8, 52, 78, 18, fill=ELEV, r=3)
    cv.text((47, 61), "100%", font(MONO, 8), DIM, anchor="mm")
    pill(cv, 92, 53, "Nikkoid Blue", font(UI, 8), DIM, ELEV)
    pill(cv, 190, 53, "Binance", font(UI, 8), DIM, ELEV)

    rows = candles(n=90)
    lo, hi = min(r["l"] for r in rows) - 20, max(r["h"] for r in rows) + 20
    st = supertrend(rows)
    top, h, w = 96, 210, 350
    cv.rect(0, 86, 360, 24, fill=ELEV)
    cv.text((8, 91), "BTC/USDT · 4h", font(UI_B, 9), TEXT)
    grid(cv, 0, top, w, h, 4, 5)
    slot, y = draw_candles(cv, rows, 0, len(rows) - 1, 0, w, lo, hi, top, h)
    cur = None
    runs = []
    for i in range(len(rows)):
        v = st["long"][i] if st["dir"][i] == 1 else st["short"][i]
        if v is None:
            cur = None
            continue
        if not cur or cur[0] != st["dir"][i]:
            cur = [st["dir"][i], []]
            runs.append(cur)
        cur[1].append((i, v))
    for d, pts in runs:
        if len(pts) > 1:
            cv.line([((p[0] + 0.5) * slot, y(p[1])) for p in pts], ST_UP if d == 1 else ST_DOWN, 1.4)
    prof = profile(rows, 0, len(rows) - 1, 30)
    width = 42
    for bnb in prof["bins"]:
        y0 = y(min(prof["hi"], bnb["hi"]))
        y1 = y(max(prof["lo"], bnb["lo"]))
        full = bnb["total"] / prof["max"] * width
        sell = bnb["sell"] / prof["max"] * width
        cv.rect(w - full, y0, full - sell, max(0.6, y1 - y0 - 0.5), fill=rgba(UP, 0.42 if bnb["va"] else 0.2))
        cv.rect(w - sell, y0, sell, max(0.6, y1 - y0 - 0.5), fill=rgba(DOWN, 0.42 if bnb["va"] else 0.2))

    yy = top + h + 2
    cv.rect(0, yy, 360, 30, fill=mix(ELEV, BG, 0.6))
    cv.text((8, yy + 8), "2  MTF MACD + RSI", font(UI_B, 9), TEXT)
    cv.rect(330, yy + 4, 22, 22, fill=ELEV, outline=LINE, r=3)
    chevron(cv, 341, yy + 13, "down", DIM)
    yy += 32
    for k, lab in enumerate(["3  Regime radar", "4  RSI divergence"]):
        cv.rect(0, yy, 360, 26, fill=mix(ELEV, BG, 0.45))
        cv.text((8, yy + 6), lab, font(UI_B, 9), DIM)
        cv.rect(330, yy + 2, 22, 22, fill=ELEV, outline=LINE, r=3)
        chevron(cv, 341, yy + 13, "right", DIM)
        yy += 28
    cv.rect(0, 520, 360, 100, fill=DEEP)
    cv.line([(0, 520), (360, 520)], LINE, 1)
    cv.text((10, 530), "Watchlist", font(UI_B, 10), TEXT)
    for i, s in enumerate(["BTC/USDT", "ETH/USDT", "SOL/USDT"]):
        cv.text((16, 552 + i * 20), s, font(UI_B, 9), DIM)
        cv.text((340, 552 + i * 20), "—", font(MONO, 9), MUTED, anchor="ra")
    cv.save("guide-mobile.jpg")


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    # fig_overview() and fig_price() are deliberately not called: those two
    # figures are real screenshots now (build/guide-figs-from-shot.py), and
    # redrawing them here would quietly put the old illustrations back.
    print("note: guide-overview.jpg and guide-price.jpg come from "
          "build/guide-figs-from-shot.py and are not redrawn here")
    fig_settings()
    fig_mobile()
