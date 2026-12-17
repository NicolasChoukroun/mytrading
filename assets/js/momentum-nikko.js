/**
 * Port of "Momentum Volume Box Range Buy/Sell signals (Nikko) v1.0".
 *
 * Chain of the original:
 *   Vortex(14) -> stochastic of the VI difference -> %K / %D
 *   RSI(12)/100 and RSI(60)/500 as exponential weightings
 *   MACD(4, 28, 12) line-minus-signal as trend sign
 *   hybrid K = K * exp(RSI_long) * sign(MACD trend)
 *   heatmap from VI-difference * RSI, overridden by |hybrid| > 0.8
 *   stochastic RSI re-normalised to [-1, 1] for the area plots
 *   range box: volume-weighted MA +/- ATR(mult), active while price is
 *   compressed inside the band
 *   buy on a downward hybrid cross / deep overshoot, sell after +N% from the
 *   last buy
 *
 * The volume-profile and CHN-RMA blocks of the original are not ported: both
 * are separate overlays that need intra-bar data (request.security_lower_tf)
 * and neither appears in the four-panel layout.
 */

import { ema, sma, rsi, macd, atr, highest, lowest } from './indicators.js';

const isNum = (v) => Number.isFinite(v);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function rollingSum(values, period) {
  const out = new Array(values.length).fill(NaN);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (isNum(v)) sum += v;
    if (i >= period) {
      const old = values[i - period];
      if (isNum(old)) sum -= old;
    }
    if (i >= period - 1) out[i] = sum;
  }
  return out;
}

/** Volume-weighted reference price (same helper as the MACD indicator). */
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

const heatRgb = (r, g, b) => `rgb(${Math.round(clamp(r, 0, 255))},${Math.round(clamp(g, 0, 255))},${Math.round(clamp(b, 0, 255))})`;

/**
 * @param {object} p
 * @param {Array} p.candles
 * @param {object} p.settings
 */
export function computeMomentum({ candles, settings }) {
  const {
    vortexLength = 14,
    stochLength = 14,
    smoothK = 3,
    smoothD = 3,
    momRsiLength = 12,
    momMacdFast = 4,
    momMacdSlow = 28,
    momMacdSignal = 12,
    rsiShortSmooth = 100,
    rsiLongSmooth = 500,
    stochRsiLength = 14,
    stochSmoothK = 3,
    stochSmoothD = 3,
    boxLength = 50,
    boxMult = 2,
    boxAtrPeriod = 1000,
    buyThreshold = -1,
    sellProfit = 3,
  } = settings || {};

  const n = candles.length;
  const closes = candles.map((c) => c.close);
  const highs = candles.map((c) => c.high);
  const lows = candles.map((c) => c.low);

  /* --- Vortex --------------------------------------------------- */
  const tr = new Array(n).fill(NaN);
  const vmPlus = new Array(n).fill(NaN);
  const vmMinus = new Array(n).fill(NaN);
  for (let i = 1; i < n; i++) {
    tr[i] = Math.max(highs[i] - lows[i], Math.abs(highs[i] - closes[i - 1]), Math.abs(lows[i] - closes[i - 1]));
    vmPlus[i] = Math.abs(highs[i] - lows[i - 1]);
    vmMinus[i] = Math.abs(lows[i] - highs[i - 1]);
  }
  const sumTR = rollingSum(tr, vortexLength);
  const sumVP = rollingSum(vmPlus, vortexLength);
  const sumVN = rollingSum(vmMinus, vortexLength);
  const viDiff = new Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    if (isNum(sumTR[i]) && sumTR[i] > 0 && isNum(sumVP[i]) && isNum(sumVN[i])) {
      viDiff[i] = sumVP[i] / sumTR[i] - sumVN[i] / sumTR[i];
    }
  }

  /* --- Stochastic of the VI difference -------------------------- */
  const viHi = highest(viDiff, stochLength);
  const viLo = lowest(viDiff, stochLength);
  const stochRaw = new Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    const span = viHi[i] - viLo[i];
    if (isNum(span) && span > 0) stochRaw[i] = (viDiff[i] - viLo[i]) / span;
  }
  const k = sma(stochRaw, smoothK);
  const d = sma(k, smoothD);

  /* --- RSI / MACD weightings ------------------------------------ */
  const rsiShort = rsi(closes, momRsiLength).map((v) => (isNum(v) ? v / rsiShortSmooth : NaN));
  const rsiLongPeriod = Math.max(momRsiLength * 5, momRsiLength);
  const rsiLong = rsi(closes, rsiLongPeriod).map((v) => (isNum(v) ? v / rsiLongSmooth : NaN));
  const momMacd = macd(closes, momMacdFast, momMacdSlow, momMacdSignal);
  const macdTrend = new Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    if (isNum(momMacd.macd[i]) && isNum(momMacd.signal[i])) macdTrend[i] = momMacd.macd[i] - momMacd.signal[i];
  }

  const kHybrid = new Array(n).fill(NaN);
  const dHybrid = new Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    if (!isNum(k[i]) || !isNum(d[i]) || !isNum(rsiShort[i]) || !isNum(rsiLong[i]) || !isNum(macdTrend[i])) continue;
    const sign = macdTrend[i] >= 0 ? 1 : -1;
    kHybrid[i] = k[i] * Math.exp(rsiLong[i]) * sign;
    dHybrid[i] = d[i] * Math.exp(rsiShort[i]) * sign;
  }

  /* --- Heatmap colours ------------------------------------------ */
  const heatColors = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    if (!isNum(viDiff[i]) || !isNum(rsiShort[i]) || !isNum(kHybrid[i])) continue;
    const raw = viDiff[i] * rsiShort[i];
    const norm = clamp((raw + 1) / 2, 0, 1);
    let r = Math.round(255 * (1 - norm));
    let g = Math.round(255 * norm);
    if (kHybrid[i] >= 0.8) {
      r = Math.round(200 + kHybrid[i] * 5);
      g = 0;
    } else if (kHybrid[i] <= -0.8) {
      r = 0;
      g = Math.round(200 + kHybrid[i] * 5);
    }
    heatColors[i] = heatRgb(r, g, 0);
  }

  /* --- Stochastic RSI, normalised to [-1, 1] -------------------- */
  const rsiForStoch = rsi(closes, stochRsiLength);
  const sHi = highest(rsiForStoch, stochRsiLength);
  const sLo = lowest(rsiForStoch, stochRsiLength);
  const rawStoch = new Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    const span = sHi[i] - sLo[i];
    if (isNum(span) && span > 0) rawStoch[i] = (rsiForStoch[i] - sLo[i]) / span;
  }
  const k2 = sma(rawStoch, stochSmoothK);
  const d2 = sma(k2, stochSmoothD);
  const k2n = k2.map((v) => (isNum(v) ? (2 * v) / 100 - 1 : NaN));
  const d2n = d2.map((v) => (isNum(v) ? (2 * v) / 100 - 1 : NaN));

  /* --- Range box ------------------------------------------------- */
  // The band is ATR(1000) × mult over ~5000 bars. We load 600, and
  // an ATR(1000) there would leave a single defined value and therefore never
  // a box, so the period is capped at half the loaded window: ATR levels are
  // close across these periods, which keeps the compression filter meaningful.
  const atrPeriod = Math.min(boxAtrPeriod, Math.max(20, Math.floor(n / 2)));
  const atrBand = atr(candles, atrPeriod).map((v) => (isNum(v) ? v * boxMult : NaN));
  const boxMa = new Array(n).fill(NaN);
  const inRange = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    const ma = weightedMA(candles, i, boxLength);
    boxMa[i] = ma;
    if (!isNum(ma) || !isNum(atrBand[i])) continue;
    let maxDist = 0;
    let ok = true;
    for (let j = 0; j < boxLength; j++) {
      const kIdx = i - j;
      if (kIdx < 0) {
        ok = false;
        break;
      }
      maxDist = Math.max(maxDist, Math.abs(closes[kIdx] - ma));
    }
    inRange[i] = ok && maxDist <= atrBand[i];
  }

  // Last contiguous stretch of range: that is the box worth drawing.
  let boxStart = -1;
  let boxEnd = -1;
  for (let i = n - 1; i >= 0; i--) {
    if (inRange[i]) {
      if (boxEnd === -1) boxEnd = i;
      boxStart = i;
    } else if (boxEnd !== -1) break;
  }
  const box = { start: boxStart, end: boxEnd, top: [], mid: [], bottom: [], broken: null };
  if (boxStart >= 0) {
    for (let i = boxStart; i <= boxEnd; i++) {
      const ma = boxMa[i];
      const band = atrBand[i];
      if (!isNum(ma) || !isNum(band)) continue;
      box.top.push({ time: candles[i].time, value: ma + band });
      box.mid.push({ time: candles[i].time, value: ma });
      box.bottom.push({ time: candles[i].time, value: ma - band });
      const top = ma + band;
      const bottom = ma - band;
      if (closes[i] > top) box.broken = 'up';
      else if (closes[i] < bottom) box.broken = 'down';
    }
  }

  /* --- EMAs ------------------------------------------------------ */
  const emas = {
    e20: ema(closes, 20),
    e50: ema(closes, 50),
    e100: ema(closes, 100),
    e200: ema(closes, 200),
  };

  /* --- Signals --------------------------------------------------- */
  const crossesUp = [];
  const crossesDown = [];
  for (let i = 1; i < n; i++) {
    if (!isNum(kHybrid[i]) || !isNum(dHybrid[i]) || !isNum(kHybrid[i - 1]) || !isNum(dHybrid[i - 1])) continue;
    if (kHybrid[i] > dHybrid[i] && kHybrid[i - 1] <= dHybrid[i - 1]) crossesUp.push(i);
    if (kHybrid[i] < dHybrid[i] && kHybrid[i - 1] >= dHybrid[i - 1]) crossesDown.push(i);
  }

  /**
   * Buy / sell labels, from the indicator's own rules:
   *
   *   if crossDown            lastBuyPrice := open
   *   if crossUp              percentageDifference := (close - lastBuyPrice) / lastBuyPrice * 100
   *   buy label               kHybrid <= -1  or  percentageDifference <= -percentDifference/2
   *   sell label              percentageDifference >= percentDifference
   *
   * The label conditions are evaluated on every bar, so a sustained move
   * would stack one label per bar. Only the bar where each condition turns
   * true is labelled here — same information, without the wall of labels.
   */
  const signals = [];
  const upSet = new Set(crossesUp);
  const downSet = new Set(crossesDown);
  let lastBuyPrice = NaN;
  let pctDiff = 0;
  let wasBuy = false;
  let wasSell = false;
  for (let i = 1; i < n; i++) {
    if (!isNum(kHybrid[i])) continue;
    if (downSet.has(i)) lastBuyPrice = candles[i].open;
    if (upSet.has(i) && isNum(lastBuyPrice) && lastBuyPrice > 0) {
      pctDiff = ((candles[i].close - lastBuyPrice) / lastBuyPrice) * 100;
    }
    const buy = kHybrid[i] <= buyThreshold || pctDiff <= -sellProfit / 2;
    const sell = pctDiff >= sellProfit;
    if (buy && !wasBuy) {
      signals.push({ index: i, kind: 'buy', text: 'Buy', price: candles[i].open, pct: pctDiff });
    }
    if (sell && !wasSell) {
      signals.push({ index: i, kind: 'sell', text: `Sell +${pctDiff.toFixed(2)}%`, price: candles[i].close, pct: pctDiff });
    }
    wasBuy = buy;
    wasSell = sell;
  }

  return {
    kHybrid,
    dHybrid,
    k2: k2n,
    d2: d2n,
    // The indicator draws the stochastic-RSI areas only on the side of zero the
    // %K is on, so the renderer needs the sign of every bar.
    k2Above: k2n.map((v) => isNum(v) && v >= 0),
    heatColors,
    viDiff,
    crossesUp,
    crossesDown,
    box,
    emas,
    signals,
    last: n - 1,
  };
}
