/**
 * Volume profile, docked to the right edge of the price pane.
 *
 * The profile is a horizontal histogram: each price row's bar grows leftward
 * from the right edge of the pane, so the busiest prices read at a glance
 * against the current one. It follows the visible range — pan or zoom and the
 * profile rebuilds from the bars on screen, the way a "visible range volume
 * profile" does — rather than a fixed window the reader has to think about.
 *
 * Two layers:
 *   buildProfile()   pure maths over plain candles, unit-testable in Node
 *   createVolumeProfile()  a series primitive that resolves bars to pixels at
 *                          paint time, like divergence-overlay.js
 *
 * The rows are split into buy (close ≥ open) and sell volume so the bar keeps
 * the chart's green/red language, the value area (default 70%) is drawn
 * brighter than its tail, and the point of control gets a line across the pane.
 */

const NUM = Number.isFinite;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

const rgba = (hex, alpha) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (m) {
    const n = parseInt(m[1], 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
  }
  const rgb = /^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)/.exec(String(hex || ''));
  if (rgb) return `rgba(${rgb[1]},${rgb[2]},${rgb[3]},${alpha})`;
  return `rgba(30,155,255,${alpha})`;
};

/**
 * Bucket the volume of bars `from`…`to` into `rows` equal price rows.
 *
 * Each bar's volume is split: 60% spread evenly across the price range the bar
 * covers (its wicks carry business too), 40% placed on its close, so a close
 * that prints repeatedly shows up as a shelf. A zero-range bar puts it all on
 * the close. Volume is also split buy/sell by the bar's direction.
 *
 * The value area grows out from the point of control, each step taking the
 * larger of the two untouched neighbours, until `valueArea`% of the volume is
 * inside — the standard expansion, not a fixed band.
 *
 * @returns {null|{bins:Array, max:number, total:number, poc:number,
 *   valueLo:number, valueHi:number, low:number, high:number, rows:number}}
 */
export function buildProfile(candles, { from = 0, to = candles.length - 1, rows = 48, valueArea = 70 } = {}) {
  const n = Array.isArray(candles) ? candles.length : 0;
  if (!n) return null;
  const a = clamp(Math.floor(from), 0, n - 1);
  const b = clamp(Math.ceil(to), 0, n - 1);
  if (b < a) return null;

  let low = Infinity;
  let high = -Infinity;
  let total = 0;
  for (let i = a; i <= b; i++) {
    const c = candles[i];
    if (!c || !NUM(c.low) || !NUM(c.high)) continue;
    if (c.low < low) low = c.low;
    if (c.high > high) high = c.high;
    if (NUM(c.volume)) total += c.volume;
  }
  if (!NUM(low) || !NUM(high) || !(total > 0)) return null;

  const count = clamp(Math.round(rows) || 48, 8, 200);
  const span = high - low;
  // A dead-flat window has no rows to speak of; hand back one full bar.
  if (!(span > 0)) {
    return { bins: [{ low, high, total, buy: total, sell: 0, inValueArea: true }], max: total, total, poc: 0, valueLo: low, valueHi: high, low, high, rows: 1 };
  }

  const step = span / count;
  const bins = Array.from({ length: count }, (_, k) => ({
    low: low + k * step,
    high: low + (k + 1) * step,
    total: 0,
    buy: 0,
    sell: 0,
    inValueArea: false,
  }));

  const indexOf = (price) => clamp(Math.floor((price - low) / step), 0, count - 1);

  for (let i = a; i <= b; i++) {
    const c = candles[i];
    if (!c || !NUM(c.volume) || c.volume <= 0) continue;
    if (!NUM(c.high) || !NUM(c.low) || !NUM(c.close) || !NUM(c.open)) continue;
    const buy = c.close >= c.open ? c.volume : 0;
    const sell = c.volume - buy;
    const first = indexOf(c.low);
    const last = indexOf(c.high);
    const touched = last - first + 1;
    // 40% at the close, 60% spread over the bar's range.
    const closeShare = c.volume * 0.4;
    const rangeShare = (c.volume - closeShare) / touched;
    for (let k = first; k <= last; k++) {
      bins[k].total += rangeShare;
      bins[k].buy += touched > 0 ? buy * (rangeShare / c.volume) : 0;
      bins[k].sell += touched > 0 ? sell * (rangeShare / c.volume) : 0;
    }
    const kc = indexOf(c.close);
    bins[kc].total += closeShare;
    bins[kc].buy += buy * (closeShare / c.volume);
    bins[kc].sell += sell * (closeShare / c.volume);
  }

  // The shares above are sums of products, so round the drift away.
  for (const bin of bins) {
    bin.buy = Math.min(bin.buy, bin.total);
    bin.sell = bin.total - bin.buy;
  }

  let max = 0;
  let poc = 0;
  let bucketed = 0;
  for (let k = 0; k < bins.length; k++) {
    bucketed += bins[k].total;
    if (bins[k].total > max) {
      max = bins[k].total;
      poc = k;
    }
  }

  // Value area: expand from the POC toward whichever neighbour holds more.
  const target = bucketed * (clamp(NUM(valueArea) ? valueArea : 70, 10, 99.9) / 100);
  let lo = poc;
  let hi = poc;
  let acc = bins[poc].total;
  while (acc < target && (lo > 0 || hi < bins.length - 1)) {
    const below = lo > 0 ? bins[lo - 1].total : -1;
    const above = hi < bins.length - 1 ? bins[hi + 1].total : -1;
    if (below < 0 && above < 0) break;
    if (below >= above && below >= 0) {
      lo--;
      acc += bins[lo].total;
    } else {
      hi++;
      acc += bins[hi].total;
    }
  }
  for (let k = lo; k <= hi; k++) bins[k].inValueArea = true;

  return {
    bins,
    max,
    total: bucketed,
    poc,
    valueLo: bins[lo].low,
    valueHi: bins[hi].high,
    low,
    high,
    rows: bins.length,
  };
}

/**
 * @param {object} p
 * @param {object} p.chart                     the chart library instance
 * @param {object} p.series                    series whose price scale maps value -> y
 * @param {() => Array} p.getCandles           the bars currently drawn
 * @param {() => object} p.getSettings         state.settings
 * @param {() => object} p.getColors           { up, down, accent }
 * @param {() => number} p.getScale            interface scale
 */
export function createVolumeProfile({ chart, series, getCandles, getSettings, getColors, getScale }) {
  let attached = false;
  let visible = true;
  let cache = { key: '', profile: null };

  const settings = () => (getSettings ? getSettings() : {}) || {};
  const colours = () => (getColors ? getColors() : {}) || {};

  function profileFor(from, to, rows, valueArea) {
    const candles = getCandles ? getCandles() : [];
    if (!candles || !candles.length) return null;
    const a = clamp(Math.floor(from), 0, candles.length - 1);
    const b = clamp(Math.ceil(to), 0, candles.length - 1);
    const last = candles[b];
    // Cheap freshness key: a live tick changes the last bar's close/volume.
    const key = `${a}|${b}|${rows}|${valueArea}|${last ? `${last.close}|${last.high}|${last.low}|${last.volume}` : ''}`;
    if (cache.key !== key) {
      cache = { key, profile: buildProfile(candles, { from: a, to: b, rows, valueArea }) };
    }
    return cache.profile;
  }

  const paneView = {
    update() {},
    renderer() {
      return {
        draw: (target) => {
          if (!visible) return;
          const s = settings();
          if (!s.enableVolumeProfile) return;

          target.useBitmapCoordinateSpace((scope) => {
            const ctx = scope.context;
            const hx = scope.horizontalPixelRatio;
            const vy = scope.verticalPixelRatio;
            const w = scope.mediaSize.width;
            const h = scope.mediaSize.height;
            const scale = typeof getScale === 'function' ? getScale() : 1;
            if (!(w > 0) || !(h > 0)) return;

            let range = null;
            try {
              range = chart.timeScale().getVisibleLogicalRange();
            } catch {
              range = null;
            }
            const candles = getCandles ? getCandles() : [];
            if (!candles || !candles.length) return;
            const from = range && NUM(range.from) ? range.from : candles.length - 120;
            const to = range && NUM(range.to) ? range.to : candles.length - 1;

            const rows = clamp(Math.round(s.vpRows) || 48, 8, 200);
            const profile = profileFor(from, to, rows, s.vpValueArea);
            if (!profile || !profile.bins.length) return;

            const widthCss = clamp(NUM(s.vpWidth) ? s.vpWidth : 110, 40, 420);
            const profileW = Math.min(widthCss * scale, w * 0.42);
            if (profileW < 8) return;

            const colors = colours();
            const up = colors.up || '#3DDC97';
            const down = colors.down || '#FF6B7A';
            const accent = colors.accent || '#1E9BFF';
            const split = s.vpSplit !== false;

            const xRight = w * hx;
            const gap = Math.max(1, 0.8 * vy);

            for (const bin of profile.bins) {
              if (!(bin.total > 0)) continue;
              const yTop = series.priceToCoordinate(bin.high);
              const yBot = series.priceToCoordinate(bin.low);
              if (!NUM(yTop) || !NUM(yBot)) continue;
              const top = Math.min(yTop, yBot) * vy;
              const height = Math.max(1, Math.abs(yBot - yTop) * vy - gap);
              if (top + height < 0 || top > h * vy) continue;

              // Value area brighter than the tail, the tail still legible.
              const alpha = bin.inValueArea ? 0.42 : 0.22;
              const full = (bin.total / profile.max) * profileW * hx;

              if (split) {
                const sellLen = (bin.sell / profile.max) * profileW * hx;
                const buyLen = full - sellLen;
                if (buyLen > 0.5) {
                  ctx.fillStyle = rgba(up, alpha);
                  ctx.fillRect(xRight - buyLen, top, buyLen, height);
                }
                if (sellLen > 0.5) {
                  ctx.fillStyle = rgba(down, alpha);
                  ctx.fillRect(xRight - sellLen - Math.max(0, buyLen), top, sellLen, height);
                }
              } else {
                ctx.fillStyle = rgba(accent, alpha);
                ctx.fillRect(xRight - full, top, full, height);
              }
            }

            // Point of control: a bright cap on the busiest row, and a faint
            // dashed price line across the pane so the shelf lines up with the
            // candles.
            if (s.vpPoc !== false) {
              const poc = profile.bins[profile.poc];
              const yTop = series.priceToCoordinate(poc.high);
              const yBot = series.priceToCoordinate(poc.low);
              if (NUM(yTop) && NUM(yBot)) {
                const y = ((yTop + yBot) / 2) * vy;
                ctx.save();
                ctx.setLineDash([3 * hx, 5 * hx]);
                ctx.strokeStyle = rgba(accent, 0.3);
                ctx.lineWidth = Math.max(1, hx);
                ctx.beginPath();
                ctx.moveTo(0, y);
                ctx.lineTo(xRight, y);
                ctx.stroke();
                ctx.restore();

                const cap = Math.max(2, 2 * vy);
                ctx.fillStyle = rgba(accent, 0.95);
                ctx.fillRect(xRight - profileW * hx, y - cap / 2, profileW * hx, cap);
              }
            }
          });
        },
      };
    },
  };

  const primitive = {
    attached(param) {
      attached = true;
      void param;
    },
    detached() {
      attached = false;
    },
    updateAllViews() {},
    paneViews() {
      return [paneView];
    },
  };

  const canAttach = () => typeof series.attachPrimitive === 'function';

  function sync() {
    const want = visible && settings().enableVolumeProfile !== false;
    if (canAttach() && want && !attached) series.attachPrimitive(primitive);
    if (canAttach() && !want && attached) series.detachPrimitive(primitive);
  }

  function repaint() {
    if (!canAttach()) return;
    try {
      // Nudging the time scale makes the pane views repaint with the new
      // options; there is no per-primitive invalidate in v4.
      chart.timeScale().applyOptions({});
    } catch {
      /* the next chart frame paints anyway */
    }
  }

  return {
    setVisible(next) {
      visible = Boolean(next);
      sync();
      repaint();
    },
    setSettings() {
      sync();
      repaint();
    },
    isAttached: () => attached,
    /** Test seam: the profile the current settings would draw. */
    buildFor(from, to) {
      const s = settings();
      return profileFor(from, to, clamp(Math.round(s.vpRows) || 48, 8, 200), s.vpValueArea);
    },
  };
}
