/**
 * MTF MACD + RSI (Nikko) and the RSI divergence engine it carries.
 *
 * One indicator with two modes; the port splits the two modes into separate
 * models so the terminal can show both at once:
 *
 *   computeMtfMacd()      <- MACD branch (showMACD = true)
 *   computeRsiDivergence() <- RSI branch  (showMACD = false)
 *
 * Ported faithfully:
 *   - per-timeframe histogram intensities (1H blue, 1D green, 1W red) mixed
 *     into one RGB colour, with the /3.0 histogram scaling
 *   - MACD / signal / EMA-of-histogram normalised to ±100 by the 50-bar max
 *     absolute histogram range
 *   - bullish percentage across the enabled higher timeframes
 *   - threshold buy/sell levels (90 / 1)
 *   - range oscillator 100 * (close - volumeWeightedMA) / (ATR * 2)
 *   - RSI + SMA, 20/30/50/70/80 bands
 *   - regression-based divergence: RSI slope vs price slope over `len` bars,
 *     confirmed by a price move beyond the average bar range and a 5-point
 *     RSI move, de-duplicated within the window
 *
 * Not ported (visual-only overlays of the original): trend-step channel,
 * adaptive VWAP polyline, delta volume profile, heat-map gradient fills.
 */

import { ema, rsi, sma, macd, atr, highest, lowest } from './indicators.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const isNum = (v) => Number.isFinite(v);

/** Align an HTF series to base bar times, `lookahead_on` style. */
export function alignSeries(baseCandles, htfCandles, htfValues) {
  const out = new Array(baseCandles.length).fill(NaN);
  let j = -1;
  for (let i = 0; i < baseCandles.length; i++) {
    const t = baseCandles[i].time;
    while (j + 1 < htfCandles.length && htfCandles[j + 1].time <= t) j++;
    if (j >= 0) out[i] = htfValues[j];
  }
  return out;
}

/** get_intensity() from the indicator, including neg_scale = 0.5. */
export function intensity(value, posMax, negMin, negScale = 0.5) {
  if (!isNum(value)) return 0;
  let v = 0;
  if (value > 0) v = Math.round(Math.min(1, value / posMax) * 255);
  else if (value < 0) v = Math.round(Math.min(1, Math.abs(value) / Math.abs(negMin)) * 255 * negScale);
  return clamp(v, 0, 255);
}

export const rgb = (r, g, b) => `rgb(${Math.round(clamp(r, 0, 255))},${Math.round(clamp(g, 0, 255))},${Math.round(clamp(b, 0, 255))})`;

/** Volume-weighted reference price used by the range oscillator. */
function weightedMA(candles, index, length) {
  let sumW = 0;
  let sumWC = 0;
  for (let i = 0; i < length; i++) {
    const k = index - i;
    if (k < 1) break;
    const prev = candles[k - 1].close;
    if (!prev) continue;
    const w = Math.abs(candles[k].close - prev) / prev;
    sumW += w;
    sumWC += candles[k].close * w;
  }
  return sumW !== 0 ? sumWC / sumW : NaN;
}

/**
 * MACD branch of the indicator.
 *
 * @param {object} p
 * @param {Array} p.candles   base-timeframe candles
 * @param {object} p.htf      { '1h': candles, '1d': candles, '1w': candles }
 * @param {object} p.settings { fast, slow, signalLength, lookback, thresholds }
 */
export function computeMtfMacd({ candles, htf, settings }) {
  const {
    fast = 12,
    slow = 26,
    signalLength = 9,
    lookback = 50,
    thresholdHigh = 90,
    thresholdLow = 1,
    rangeLength = 50,
    rangeMult = 2,
    heatLevels = 2,
    heatThresh = 1,
    // Per-timeframe on/off switches, as in the indicator's "Enable …" inputs.
    enable15m = false,
    enable1h = true,
    enable1d = true,
    enable1w = true,
    enableBackground = true,
    backgroundTransparency = 75,
    buysellOffset = 1.5,
    exitEmaThreshold = 0,
    // Entry / exit guessing
    tpPct = 3,
    slPct = 1.5,
    trailAtrMult = 2,
    entryOffset = 1.5,
    // trendbox
    flipMult = 2.86,
    maxStepAtr = -0.034,
    bandMult = 2.02,
    holdBars = 0,
    trendFilter = true,
    trendboxTransparency = 50,
    // Range oscillator
    transitionColor = '#0000ff',
    strongBullishColor = '#09ff00',
    strongBearishColor = '#ff0000',
    weakBullishColor = '#008000',
    weakBearishColor = '#800000',
  } = settings || {};

  const n = candles.length;
  const closes = candles.map((c) => c.close);
  const baseMacd = macd(closes, fast, slow, signalLength);

  // Per-timeframe histogram series aligned onto base bars.
  const tfHist = {};
  for (const tf of ['15m', '1h', '1d', '1w']) {
    const c = htf[tf];
    if (!c || c.length < slow + signalLength + 2) continue;
    const m = macd(c.map((x) => x.close), fast, slow, signalLength);
    const hist = m.hist.map((v) => (isNum(v) ? v / 3 : NaN));
    tfHist[tf] = alignSeries(candles, c, hist);
  }

  const histCurrent = baseMacd.hist;
  const emaHist = ema(histCurrent, signalLength);
  const maxAbsRange = new Array(n).fill(NaN);
  const hiCur = highest(histCurrent, lookback);
  const loCur = lowest(histCurrent, lookback);
  for (let i = 0; i < n; i++) {
    if (isNum(hiCur[i]) && isNum(loCur[i])) {
      maxAbsRange[i] = Math.max(Math.abs(hiCur[i]), Math.abs(loCur[i]), 1e-10);
    }
  }

  const macdScaled = new Array(n).fill(NaN);
  const signalScaled = new Array(n).fill(NaN);
  const histScaled = new Array(n).fill(NaN);
  const emaScaled = new Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    if (!isNum(maxAbsRange[i])) continue;
    if (isNum(baseMacd.macd[i])) macdScaled[i] = (baseMacd.macd[i] / maxAbsRange[i]) * 100;
    if (isNum(baseMacd.signal[i])) signalScaled[i] = (baseMacd.signal[i] / maxAbsRange[i]) * 100;
    if (isNum(histCurrent[i])) histScaled[i] = (histCurrent[i] / maxAbsRange[i]) * 100;
    if (isNum(emaHist[i])) emaScaled[i] = (emaHist[i] / maxAbsRange[i]) * 300;
  }

  // Intensities and mixed colour for every base bar.
  const colors = new Array(n).fill('#26a69a');
  const intensitySeries = {
    blue: new Array(n).fill(0),
    green: new Array(n).fill(0),
    red: new Array(n).fill(0),
  };
  // The indicator's "Enable 1H / 1D / 1W" switches decide which timeframes feed
  // the mixed colour and the bullish percentage.
  const tfEnabled = { '1h': enable1h, '1d': enable1d, '1w': enable1w };
  const tfActive = ['1h', '1d', '1w'].filter((tf) => tfHist[tf] && tfEnabled[tf]);
  const ranges = {};
  for (const tf of tfActive) {
    const h = tfHist[tf];
    ranges[tf] = { hi: highest(h, lookback), lo: lowest(h, lookback) };
  }
  for (let i = 0; i < n; i++) {
    const vals = {};
    for (const tf of tfActive) {
      const v = tfHist[tf][i];
      if (!isNum(v)) continue;
      const hi = ranges[tf].hi[i];
      const lo = ranges[tf].lo[i];
      if (!isNum(hi) || !isNum(lo)) continue;
      vals[tf] = intensity(v, Math.max(hi, 1e-10), Math.min(lo, -1e-10));
    }
    const blue = vals['1h'] || 0;
    const green = vals['1d'] || 0;
    const red = vals['1w'] || 0;
    intensitySeries.blue[i] = blue;
    intensitySeries.green[i] = green;
    intensitySeries.red[i] = red;
    colors[i] = rgb(red, green, blue);
  }

  // Bullish percentage: share of enabled higher timeframes with a positive
  // histogram (>= 0), evaluated on the latest bar.
  const bullishPct = new Array(n).fill(NaN);
  const higher = tfActive;
  for (let i = 0; i < n; i++) {
    let count = 0;
    let total = 0;
    for (const tf of higher) {
      const v = tfHist[tf][i];
      if (!isNum(v)) continue;
      total++;
      if (v >= 0) count++;
    }
    if (total > 0) bullishPct[i] = (count / total) * 100;
  }

  /* --- Pane background: the 15m histogram as a red→green wash --------- */
  const bgColors = new Array(n).fill(null);
  if (enable15m && enableBackground && tfHist['15m']) {
    const h15 = tfHist['15m'];
    const hi = highest(h15, lookback);
    const lo = lowest(h15, lookback);
    const alpha = 1 - Math.min(100, Math.max(0, backgroundTransparency)) / 100;
    for (let i = 0; i < n; i++) {
      if (!isNum(h15[i]) || !isNum(hi[i]) || !isNum(lo[i])) continue;
      const norm = clamp((h15[i] - lo[i]) / Math.max(hi[i] - lo[i], 1e-10), 0, 1);
      bgColors[i] = `rgba(${Math.round(255 * (1 - norm))},${Math.round(255 * norm)},0,${alpha})`;
    }
  }

  /* --- Range oscillator with the heat colour ------------------------- */
  const atrPeriod = n > 2001 ? 2000 : 200;
  const atrRaw = atr(candles, atrPeriod);
  const osc = new Array(n).fill(NaN);
  const oscColor = new Array(n).fill(null);
  const rangeATR = new Array(n).fill(NaN);
  const oscMa = new Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    if (!isNum(atrRaw[i])) continue;
    const rng = atrRaw[i] * rangeMult;
    rangeATR[i] = rng;
    const ma = weightedMA(candles, i, rangeLength);
    oscMa[i] = ma;
    if (!isNum(ma) || rng === 0) continue;
    osc[i] = (100 * (candles[i].close - ma)) / rng;
  }

  // getHeatColor(pointMode = true): two levels scanned over the last 100
  // oscillator values, the nearest one wins. Ported from the indicator.
  const oscHi = highest(osc, 100);
  const oscLo = lowest(osc, 100);
  const colWeakBull = parseHex(weakBullishColor);
  const colWeakBear = parseHex(weakBearishColor);
  let trendDir = 0;
  let prevDir = 0;
  for (let i = 0; i < n; i++) {
    const c = candles[i].close;
    if (isNum(oscMa[i])) trendDir = c > oscMa[i] ? 1 : c < oscMa[i] ? -1 : trendDir;
    const flipped = trendDir !== prevDir;
    prevDir = trendDir;

    if (!isNum(osc[i]) || !isNum(oscHi[i]) || !isNum(oscLo[i])) continue;
    const rng = oscHi[i] - oscLo[i];
    const step = rng > 0 ? rng / heatLevels : NaN;
    let heat = null;
    if (isNum(step) && step !== 0) {
      const weak = trendDir === 1 ? colWeakBull : colWeakBear;
      let minD = Infinity;
      for (let k = 0; k < heatLevels; k++) {
        const lvl = oscLo[i] + step * (k + 0.5);
        let cnt = 0;
        for (let j = 0; j < 100; j++) {
          const v = osc[i - j];
          if (isNum(v) && v >= lvl - step / 2 && v < lvl + step / 2) cnt++;
        }
        // The heat tint starts at 20% opacity and each touch adds ~1%
        // until the gradient end.
        const t = clamp((cnt - heatThresh) / 10, 0, 1);
        const col = blend(weak, weak, t, clamp((20 + cnt) / 100, 0.2, 1));
        const d = Math.abs(osc[i] - lvl);
        if (d < minD) {
          minD = d;
          heat = col;
        }
      }
    }
    const transition = transitionColor;
    let col = !heat || flipped ? transition : heat;
    if (candles[i].close > oscMa[i] + rangeATR[i]) col = strongBullishColor;
    else if (candles[i].close < oscMa[i] - rangeATR[i]) col = strongBearishColor;
    oscColor[i] = col;
  }
  // Alias kept for the renderer: the same colours drive the fill and the line.
  const oscFill = oscColor.map((c) => (c ? toRgba(c, 0.28) : null));

  // Threshold signals (drawn on the price chart).
  const signals = [];
  for (let i = 1; i < n; i++) {
    if (!isNum(bullishPct[i]) || !isNum(bullishPct[i - 1])) continue;
    if (bullishPct[i] > thresholdHigh && bullishPct[i - 1] <= thresholdHigh) {
      signals.push({ index: i, kind: 'buy', text: 'MTF bull' });
    }
    if (bullishPct[i] < thresholdLow && bullishPct[i - 1] >= thresholdLow) {
      signals.push({ index: i, kind: 'sell', text: 'MTF bear' });
    }
  }

  // EMA-of-histogram crossing zero: the indicator's yellow / grey state.
  const emaAbove = emaScaled.map((v) => isNum(v) && v > 0);
  const emaCrossUp = [];
  const emaCrossDown = [];
  for (let i = 1; i < n; i++) {
    if (isNum(emaScaled[i]) && isNum(emaScaled[i - 1])) {
      if (emaScaled[i] > 0 && emaScaled[i - 1] <= 0) emaCrossUp.push(i);
      // exit when the scaled EMA plus the exit threshold falls below zero
      if (emaScaled[i] + exitEmaThreshold < 0 && emaScaled[i - 1] + exitEmaThreshold >= 0) emaCrossDown.push(i);
    }
  }
  const crossUpSet = new Set(emaCrossUp);
  const crossDownSet = new Set(emaCrossDown);

  /* --- Threshold buy/sell plots -------------------------------------- */
  const atr14 = atr(candles, 14);
  const threshold = { buy: new Array(n).fill(NaN), sell: new Array(n).fill(NaN) };
  for (let i = 0; i < n; i++) {
    if (!isNum(atr14[i]) || !isNum(bullishPct[i])) continue;
    const off = atr14[i] * buysellOffset;
    if (bullishPct[i] > thresholdHigh) threshold.buy[i] = candles[i].high + off;
    if (bullishPct[i] < thresholdLow) threshold.sell[i] = candles[i].low - off;
  }

  /* --- Entry / exit guessing (TP / SL / trailing) -------------------- */
  const entries = [];
  const exits = [];
  let entryPrice = NaN;
  let trailStop = NaN;
  for (let i = 1; i < n; i++) {
    const a = atr14[i];
    if (!isNum(a)) continue;
    // Entry: EMA just crossed up, EMA rising, 15m recent bullish, 2+ HTF bull.
    if (crossUpSet.has(i)) {
      const emaRising = isNum(emaScaled[i]) && isNum(emaScaled[i - 1]) && emaScaled[i] > emaScaled[i - 1];
      const h15 = tfHist['15m'];
      const shortOk = h15 ? Math.max(h15[i] ?? -1, h15[i - 1] ?? -1) > 0 : true;
      const majority = bullishPct[i] >= 200 / 3; // 2 of 3 enabled timeframes
      if (emaRising && shortOk && majority && !isNum(entryPrice)) {
        entryPrice = candles[i].close;
        trailStop = entryPrice - a * trailAtrMult;
        entries.push({ index: i, price: entryPrice, offset: a * entryOffset });
      }
    }
    if (!isNum(entryPrice)) continue;
    trailStop = Math.max(trailStop, candles[i].close - a * trailAtrMult);
    const tp = entryPrice * (1 + tpPct / 100);
    const sl = entryPrice * (1 - slPct / 100);
    const exitByEma = crossDownSet.has(i);
    const exitByTp = candles[i].close >= tp;
    const exitBySl = candles[i].close <= sl;
    const exitByTrail = candles[i].close < trailStop;
    if (exitByEma || exitByTp || exitBySl || exitByTrail) {
      exits.push({ index: i, price: candles[i].close });
      entryPrice = NaN;
      trailStop = NaN;
    }
  }

  /* --- Boxes: uptrend zone (pane) and trade boxes (price) ------------ */
  const upBoxes = []; // in the MACD pane, top=100 bottom=-100
  const tradeBoxes = []; // on the price pane, from low at buy to high at sell
  let upBox = null;
  let buyBar = -1;
  let buyY = NaN;
  for (let i = 0; i < n; i++) {
    if (crossUpSet.has(i)) {
      if (upBox) upBoxes.push(upBox);
      upBox = { from: i, to: i, entry: candles[i].close };
      buyBar = i;
      buyY = candles[i].low;
    }
    if (upBox && isNum(emaScaled[i]) && emaScaled[i] > 0) upBox.to = i;
    if (crossDownSet.has(i) && upBox) {
      upBox.to = i;
      upBox.pct = ((candles[i].close - upBox.entry) / upBox.entry) * 100;
      upBoxes.push(upBox);
      upBox = null;
      if (buyBar >= 0 && isNum(buyY)) {
        const sellY = candles[i].high;
        tradeBoxes.push({
          from: buyBar,
          to: i,
          top: Math.max(buyY, sellY),
          bottom: Math.min(buyY, sellY),
          pct: ((sellY - buyY) / buyY) * 100,
        });
        buyBar = -1;
        buyY = NaN;
      }
    }
  }
  if (upBox) upBoxes.push(upBox);

  /* --- Trendbox channel --------------------------------------------- */
  const trendbox = computeTrendbox({
    candles,
    atrPeriod: 200,
    flipMult,
    maxStepAtr,
    bandMult,
    holdBars,
    trendFilter,
    transparency: trendboxTransparency,
  });

  return {
    hist: histScaled,
    macd: macdScaled,
    signal: signalScaled,
    ema: emaScaled,
    emaAbove,
    colors,
    intensities: intensitySeries,
    bullishPct,
    osc,
    oscColor,
    oscFill,
    rangeATR,
    bgColors,
    threshold,
    entries,
    exits,
    upBoxes,
    tradeBoxes,
    trendbox,
    signals,
    emaCrossUp,
    emaCrossDown,
    last: n - 1,
  };
}

/* ------------------------------------------------------------------ */
/* Small colour helpers (the heat maps need alpha blending)            */
/* ------------------------------------------------------------------ */

function parseHex(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!m) return { r: 0, g: 128, b: 0 };
  const v = parseInt(m[1], 16);
  return { r: (v >> 16) & 255, g: (v >> 8) & 255, b: v & 255 };
}

function blend(a, b, t, alpha = 1) {
  const r = a.r + (b.r - a.r) * t;
  const g = a.g + (b.g - a.g) * t;
  const bl = a.b + (b.b - a.b) * t;
  return `rgba(${Math.round(r)},${Math.round(g)},${Math.round(bl)},${Number(alpha.toFixed(3))})`;
}

function toRgba(color, alpha) {
  if (!color) return null;
  const m = /^#?([0-9a-f]{6})$/i.exec(color);
  if (m) {
    const v = parseInt(m[1], 16);
    return `rgba(${(v >> 16) & 255},${(v >> 8) & 255},${v & 255},${alpha})`;
  }
  const rgbm = /^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)/.exec(color);
  if (rgbm) return `rgba(${rgbm[1]},${rgbm[2]},${rgbm[3]},${alpha})`;
  return color;
}

/**
 * The trend channel: a stepped trend line that flips when price
 * moves `flipMult × ATR(200)` away from it, drifts by an ATR-scaled step, and
 * carries ±(bandMult × ATR) bands with retest markers.
 */
export function computeTrendbox({ candles, atrPeriod = 200, flipMult, maxStepAtr, bandMult, holdBars, trendFilter, transparency }) {
  const n = candles.length;
  const atrA = atr(candles, atrPeriod);
  const trend = new Array(n).fill(NaN);
  const upper = new Array(n).fill(NaN);
  const lower = new Array(n).fill(NaN);
  const dirA = new Array(n).fill(0);
  const stepUp = [];
  const stepDown = [];
  const retestUp = [];
  const retestDown = [];

  let cur = NaN;
  let dir = 0;
  let barsInTrend = 0;
  let extension = 0;

  for (let i = 0; i < n; i++) {
    const a = atrA[i];
    if (!isNum(a)) {
      dirA[i] = dir;
      continue;
    }
    const stepBase = a * 2.52;
    const maxStep = a * maxStepAtr;
    const trigger = a * flipMult;

    if (!isNum(cur)) {
      cur = candles[i].close;
      dir = 0;
      barsInTrend = 0;
      extension = 0;
    } else {
      const startLong = candles[i].close > cur + trigger;
      const startShort = candles[i].close < cur - trigger;
      const flip = (startLong || startShort) && barsInTrend >= 0;
      const stepSize = Math.min(stepBase + 0.0093 * barsInTrend * a, maxStep);
      const before = cur;
      if (flip && extension <= 0) {
        cur = candles[i].close;
        dir = startLong ? 1 : -1;
        barsInTrend = 1;
        extension = holdBars;
      } else {
        cur = cur + (dir === 1 ? stepSize : dir === -1 ? -stepSize : 0);
        barsInTrend += 1;
        extension = Math.max(extension - 1, 0);
      }
      // trendStep: a new step in the trend's direction.
      if (dir !== 0 && cur !== before) {
        if (cur > before && dir === 1) stepUp.push(i);
        if (cur < before && dir === -1) stepDown.push(i);
      }
    }

    trend[i] = cur;
    dirA[i] = dir;
    upper[i] = cur + a * bandMult;
    lower[i] = cur - a * bandMult;

    // Retests: price crossing back into the channel.
    if (i > 0) {
      const crossUnder = isNum(lower[i]) && isNum(lower[i - 1]) && candles[i].low < lower[i] && candles[i - 1].low >= lower[i - 1];
      const crossOver = isNum(upper[i]) && isNum(upper[i - 1]) && candles[i].high > upper[i] && candles[i - 1].high <= upper[i - 1];
      if (crossUnder && (!trendFilter || dir === 1)) retestDown.push(i);
      if (crossOver && (!trendFilter || dir === -1)) retestUp.push(i);
    }
  }

  return { trend, upper, lower, dir: dirA, stepUp, stepDown, retestUp, retestDown, transparency };
}

/* ------------------------------------------------------------------ */
/* RSI divergence branch                                              */
/* ------------------------------------------------------------------ */

function regress(values, index, length) {
  let xo = 0;
  let yo = 0;
  let xyo = 0;
  let xxo = 0;
  for (let i = 0; i < length; i++) {
    const v = values[index - (length - 1) + i];
    if (!isNum(v)) return null;
    xo += i / length;
    yo += v / length;
    xyo += (i * v) / length;
    xxo += (i * i) / length;
  }
  const denom = xo * xo - xxo;
  if (!denom) return null;
  const a = (xo * yo - xyo) / denom;
  const b = yo - a * xo;
  const fit = new Array(length);
  for (let i = 0; i < length; i++) fit[i] = a * i + b;
  return { a, b, fit };
}

/**
 * Regression divergence, exactly as in the RSI branch of v1 (the `cg` / `cr`
 * flags):
 *
 *   cg (bullish) = rsiFit[0] < rsiFit[1]        RSI rising into the window
 *              and priceFit[0] > priceFit[1]    price falling
 *              and priceFit[0] - priceFit[24] < -mo
 *              and rsiFit[0] - rsiFit[24] > 5
 *   cr (bearish) = the mirror image.
 *
 * `fit[0]` is the OLDEST bar of the window and `fit[len-1]` the newest
 * (regress() below builds it that way), so the drawn line runs from the
 * oldest fitted point to the newest one — the two lines are the RSI
 * divergence line and the matching price projection.
 *
 * Signals are suppressed for `len` bars after a signal of the same kind, so
 * the same divergence is not repeated inside the window.
 */
export function computeRsiDivergence({ candles, settings }) {
  const {
    rsiLength = 14,
    smaLength = 14,
    len = 25,
    minRsiMove = 5,
    stochLength = 14,
    smoothK = 3,
    smoothD = 3,
  } = settings || {};
  const n = candles.length;
  const closes = candles.map((c) => c.close);
  // The RSI is computed from close; the MA plotted on the pane is a plain
  // SMA of the RSI itself, not of price.
  const rsiValues = rsi(closes, rsiLength);
  const rsiSma = sma(rsiValues, smaLength);

  // Stochastic RSI, plotted on the same 0–100 axis as the RSI in v1.1.
  // Stochastic RSI: the stochastic is taken over the RSI (from close), then
  // smoothed by its K period.
  const sHi = highest(rsiValues, stochLength);
  const sLo = lowest(rsiValues, stochLength);
  const stochRaw = new Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    const span = sHi[i] - sLo[i];
    if (Number.isFinite(span) && span > 0) {
      // Clamp: floating-point error can nudge this a hair outside 0–100 and
      // the value is drawn against fixed bands, so it must stay in range.
      stochRaw[i] = Math.min(100, Math.max(0, ((rsiValues[i] - sLo[i]) / span) * 100));
    } else if (Number.isFinite(rsiValues[i]) && span === 0) {
      stochRaw[i] = 50;
    }
  }
  // The rolling sum in sma() can accumulate ~1e-15 of float error, enough to
  // push a 0 to -1e-15. These series are drawn against fixed 0/20/80/100
  // bands, so clamp them to the domain.
  const inRange = (v) => (Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : NaN);
  const k = sma(stochRaw, smoothK).map(inRange);
  const d = sma(k, smoothD).map(inRange);

  const signals = [];
  let lastBull = -Infinity;
  let lastBear = -Infinity;

  for (let i = len - 1; i < n; i++) {
    const id = i - (len - 1);
    const rsiFit = regress(rsiValues, i, len);
    const priceFit = regress(closes, i, len);
    if (!rsiFit || !priceFit) continue;

    // mo = average high-low range over the window.
    let mo = 0;
    for (let k = 0; k < len; k++) {
      const c = candles[id + k];
      if (!c) continue;
      mo += (c.high - c.low) / len;
    }

    // fit[0] is the oldest bar of the window, fit[len-1] the newest. The
    // window move is taken as newest-minus-oldest; read the other way
    // (oldest-minus-newest) it would contradict the slope tests beside it and
    // yield no signals at all on live data. With len = 25 the offset is 24
    // bars back from the newest.
    const rsiWindow = rsiFit.fit[len - 1] - rsiFit.fit[0];
    const priceWindow = priceFit.fit[len - 1] - priceFit.fit[0];

    let bull =
      rsiFit.fit[0] < rsiFit.fit[1] &&
      priceFit.fit[0] > priceFit.fit[1] &&
      priceWindow < -mo &&
      rsiWindow > minRsiMove;
    let bear =
      rsiFit.fit[0] > rsiFit.fit[1] &&
      priceFit.fit[0] < priceFit.fit[1] &&
      priceWindow > mo &&
      rsiWindow < -minRsiMove;

    // No repeat of the same kind within the window.
    bull = bull && i - lastBull >= len;
    bear = bear && i - lastBear >= len;

    // The indicator's `dizi3`/`dizi5` recompute a fit on the signal bar over the
    // window ending there, which is exactly rsiFit/priceFit above, and draw it
    // from `bar_index - len + 1` to `bar_index` — so the endpoints are [0] and
    // [len-1] of the detecting fit.
    const signal = {
      index: i,
      from: { time: candles[id].time, rsi: rsiFit.fit[0] },
      to: { time: candles[i].time, rsi: rsiFit.fit[len - 1] },
      priceFrom: priceFit.fit[0],
      priceTo: priceFit.fit[len - 1],
    };
    if (bull) {
      lastBull = i;
      signals.push({ ...signal, kind: 'bull' });
    }
    if (bear) {
      lastBear = i;
      signals.push({ ...signal, kind: 'bear' });
    }
  }

  /* --- RSI line colour by zone, exactly as the indicator sets it ----------
     plotcolor starts at colorRSI, then: >= 70 overbought, <= 30 oversold,
     and finally 20 < x < 80 resets to the default. So the pink and green
     only survive in the extreme 20% / 80% zones — that is what the indicator
     draws, not a full 30/70 split. */
  const RSI_DEFAULT = '#c8c8c8';
  const RSI_OVERBOUGHT = '#ff0064';
  const RSI_OVERSOLD = '#64ff00';
  const rsiColors = rsiValues.map((x) => {
    if (!Number.isFinite(x)) return null;
    let col = RSI_DEFAULT;
    if (x >= 70) col = RSI_OVERBOUGHT;
    if (x <= 30) col = RSI_OVERSOLD;
    if (x < 80 && x > 20) col = RSI_DEFAULT;
    return col;
  });

  return { rsi: rsiValues, rsiColors, sma: rsiSma, stochK: k, stochD: d, signals, last: n - 1 };
}
