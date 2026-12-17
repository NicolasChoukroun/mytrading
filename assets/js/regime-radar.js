/**
 * Regime Radar — the panel 3 engine.
 *
 * Four classic, complementary measurements share one 0–100 axis so a single
 * glance answers "is there a trend, which way, and is volatility about to
 * expand?":
 *
 *   ADX + DMI       Wilder's Directional Movement Index. ADX is trend
 *                   strength regardless of direction (above ~25 is a real
 *                   trend); +DI / −DI say which side is in control.
 *   Choppiness     100 × log10(ΣTR / (highest high − lowest low)) / log10(n).
 *                   Above 61.8 the market is chopping, below 38.2 trending.
 *   Efficiency      Kaufman's Efficiency Ratio: |net change| / Σ|bar change|
 *                   × 100. 100 is a straight line, 0 pure noise.
 *   TTM Squeeze     Bollinger Bands (20, 2σ) inside Keltner Channels
 *                   (20, 1.5 × SMA(TR)). A squeeze means compressed
 *                   volatility; its release is the breakout, signed by the
 *                   squeeze momentum (a linear-regression value).
 *
 * On top of the raw lines the engine classifies every bar into one of four
 * regimes — trendUp, trendDown, chop or squeeze — which the renderer paints
 * as a background wash and names in the panel-header badge.
 *
 * Everything here is pure: plain arrays in, plain arrays out, NaN where a
 * value is not yet defined.
 */

import { sma, rma, highest, lowest } from './indicators.js';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const lengthOf = (v, fallback) => Math.max(2, Math.floor(Number(v) || fallback));

/** True range; the first bar's value is simply high − low. */
function trueRangeSeries(candles) {
  const n = candles.length;
  const tr = new Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    const c = candles[i];
    if (i === 0) {
      tr[i] = c.high - c.low;
      continue;
    }
    const pc = candles[i - 1].close;
    tr[i] = Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
  }
  return tr;
}

/** Population standard deviation over a rolling window. */
function rollingStdev(values, period) {
  const n = values.length;
  const out = new Array(n).fill(NaN);
  for (let i = period - 1; i < n; i++) {
    let sum = 0;
    let sumSq = 0;
    let ok = true;
    for (let j = i - period + 1; j <= i; j++) {
      const v = values[j];
      if (!isNum(v)) {
        ok = false;
        break;
      }
      sum += v;
      sumSq += v * v;
    }
    if (!ok) continue;
    const mean = sum / period;
    out[i] = Math.sqrt(Math.max(0, sumSq / period - mean * mean));
  }
  return out;
}

/** Rolling sum, NaN-safe. */
function rollingSum(values, period) {
  const n = values.length;
  const out = new Array(n).fill(NaN);
  for (let i = period - 1; i < n; i++) {
    let sum = 0;
    let ok = true;
    for (let j = i - period + 1; j <= i; j++) {
      const v = values[j];
      if (!isNum(v)) {
        ok = false;
        break;
      }
      sum += v;
    }
    if (ok) out[i] = sum;
  }
  return out;
}

/**
 * Least-squares linear regression evaluated at the newest bar of each window.
 */
function linregLatest(values, period) {
  const n = values.length;
  const out = new Array(n).fill(NaN);
  const xMean = (period - 1) / 2;
  let xVar = 0;
  for (let k = 0; k < period; k++) xVar += (k - xMean) * (k - xMean);
  if (xVar === 0) return out;
  for (let i = period - 1; i < n; i++) {
    let sumY = 0;
    let sumXY = 0;
    let ok = true;
    for (let k = 0; k < period; k++) {
      const v = values[i - period + 1 + k];
      if (!isNum(v)) {
        ok = false;
        break;
      }
      sumY += v;
      sumXY += (k - xMean) * v;
    }
    if (!ok) continue;
    const slope = sumXY / xVar;
    out[i] = sumY / period + slope * (period - 1 - xMean);
  }
  return out;
}

/** Wilder's ADX / DMI (DI length, ADX smoothing). */
function computeDmi(candles, tr, diLength, adxSmoothing) {
  const n = candles.length;
  const plusDM = new Array(n).fill(NaN);
  const minusDM = new Array(n).fill(NaN);
  for (let i = 1; i < n; i++) {
    const up = candles[i].high - candles[i - 1].high;
    const down = candles[i - 1].low - candles[i].low;
    plusDM[i] = up > down && up > 0 ? up : 0;
    minusDM[i] = down > up && down > 0 ? down : 0;
  }
  const trRma = rma(tr, diLength);
  const plusRma = rma(plusDM, diLength);
  const minusRma = rma(minusDM, diLength);
  const diPlus = new Array(n).fill(NaN);
  const diMinus = new Array(n).fill(NaN);
  const dx = new Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    if (!isNum(trRma[i]) || trRma[i] <= 0 || !isNum(plusRma[i]) || !isNum(minusRma[i])) continue;
    const p = (100 * plusRma[i]) / trRma[i];
    const m = (100 * minusRma[i]) / trRma[i];
    diPlus[i] = p;
    diMinus[i] = m;
    dx[i] = p + m > 0 ? (100 * Math.abs(p - m)) / (p + m) : 0;
  }
  const adx = rma(dx, adxSmoothing);
  return { adx, diPlus, diMinus };
}

/**
 * @param {object} p
 * @param {Array<{time:number, open:number, high:number, low:number, close:number, volume:number}>} p.candles
 * @param {object} [p.settings]
 */
export function computeRegimeRadar({ candles, settings }) {
  const n = Array.isArray(candles) ? candles.length : 0;
  const s = settings || {};
  const adxLen = lengthOf(s.adxLen, 14);
  const chopLen = lengthOf(s.chopLen, 14);
  const erLen = lengthOf(s.erLen, 14);
  const adxThreshold = Number.isFinite(Number(s.adxThreshold)) ? Number(s.adxThreshold) : 25;
  const chopLevel = Number.isFinite(Number(s.chopLevel)) ? Number(s.chopLevel) : 61.8;
  const sqzBbLen = lengthOf(s.sqzBbLen, 20);
  const sqzBbMult = Number.isFinite(Number(s.sqzBbMult)) ? Number(s.sqzBbMult) : 2;
  const sqzKcLen = lengthOf(s.sqzKcLen, 20);
  const sqzKcMult = Number.isFinite(Number(s.sqzKcMult)) ? Number(s.sqzKcMult) : 1.5;

  const empty = {
    adx: [],
    diPlus: [],
    diMinus: [],
    chop: [],
    er: [],
    squeezeOn: [],
    squeezeFire: [],
    squeezeMomentum: [],
    regime: [],
    runs: [],
    last: -1,
  };
  if (!n) return empty;

  const highs = candles.map((c) => c.high);
  const lows = candles.map((c) => c.low);
  const closes = candles.map((c) => c.close);
  const tr = trueRangeSeries(candles);

  /* ── ADX / DMI ─────────────────────────────────────────────── */
  const { adx, diPlus, diMinus } = computeDmi(candles, tr, adxLen, adxLen);

  /* ── Choppiness Index ──────────────────────────────────────── */
  const chop = new Array(n).fill(NaN);
  if (chopLen > 1) {
    const trSum = rollingSum(tr, chopLen);
    const hh = highest(highs, chopLen);
    const ll = lowest(lows, chopLen);
    const denom = Math.log10(chopLen);
    for (let i = 0; i < n; i++) {
      const span = hh[i] - ll[i];
      if (!isNum(trSum[i]) || !isNum(span) || span <= 0 || trSum[i] <= 0) continue;
      chop[i] = clamp((100 * Math.log10(trSum[i] / span)) / denom, 0, 100);
    }
  }

  /* ── Kaufman Efficiency Ratio ──────────────────────────────── */
  const er = new Array(n).fill(NaN);
  for (let i = erLen; i < n; i++) {
    let path = 0;
    for (let j = i - erLen + 1; j <= i; j++) {
      const d = closes[j] - closes[j - 1];
      if (!isNum(d)) {
        path = NaN;
        break;
      }
      path += Math.abs(d);
    }
    if (!isNum(path)) continue;
    const net = Math.abs(closes[i] - closes[i - erLen]);
    er[i] = path > 0 ? clamp((100 * net) / path, 0, 100) : 0;
  }

  /* ── TTM Squeeze (Bollinger inside Keltner) ────────────────── */
  const bbBasis = sma(closes, sqzBbLen);
  const bbStd = rollingStdev(closes, sqzBbLen);
  const kcBasis = sma(closes, sqzKcLen);
  const trAvg = sma(tr, sqzKcLen);
  const squeezeOn = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    if (!isNum(bbBasis[i]) || !isNum(bbStd[i]) || !isNum(kcBasis[i]) || !isNum(trAvg[i])) continue;
    const bbUpper = bbBasis[i] + sqzBbMult * bbStd[i];
    const bbLower = bbBasis[i] - sqzBbMult * bbStd[i];
    const kcUpper = kcBasis[i] + sqzKcMult * trAvg[i];
    const kcLower = kcBasis[i] - sqzKcMult * trAvg[i];
    squeezeOn[i] = bbUpper < kcUpper && bbLower > kcLower;
  }

  // Squeeze momentum: linear regression of price minus the
  // average of (highest high, lowest low) and the Keltner basis. Its sign
  // colours the release dot.
  const hhKc = highest(highs, sqzKcLen);
  const llKc = lowest(lows, sqzKcLen);
  const detrend = new Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    if (!isNum(hhKc[i]) || !isNum(llKc[i]) || !isNum(kcBasis[i])) continue;
    const mid = (hhKc[i] + llKc[i]) / 2;
    detrend[i] = closes[i] - (mid + kcBasis[i]) / 2;
  }
  const squeezeMomentum = linregLatest(detrend, sqzKcLen);

  const squeezeFire = new Array(n).fill(null);
  for (let i = 1; i < n; i++) {
    if (!squeezeOn[i - 1] || squeezeOn[i]) continue;
    if (isNum(squeezeMomentum[i])) squeezeFire[i] = squeezeMomentum[i] >= 0 ? 'up' : 'down';
    else squeezeFire[i] = closes[i] >= closes[i - 1] ? 'up' : 'down';
  }

  /* ── Regime classification & runs ──────────────────────────── */
  const regime = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    if (!isNum(adx[i]) || !isNum(diPlus[i]) || !isNum(diMinus[i])) continue;
    if (squeezeOn[i]) {
      regime[i] = 'squeeze';
    } else if (adx[i] >= adxThreshold && (!isNum(chop[i]) || chop[i] < chopLevel) && diPlus[i] !== diMinus[i]) {
      regime[i] = diPlus[i] > diMinus[i] ? 'trendUp' : 'trendDown';
    } else {
      regime[i] = 'chop';
    }
  }
  const runs = [];
  let runStart = 0;
  for (let i = 1; i <= n; i++) {
    if (i === n || regime[i] !== regime[runStart]) {
      if (regime[runStart]) runs.push({ kind: regime[runStart], from: runStart, to: i - 1 });
      runStart = i;
    }
  }

  return {
    adx,
    diPlus,
    diMinus,
    chop,
    er,
    squeezeOn,
    squeezeFire,
    squeezeMomentum,
    regime,
    runs,
    last: n - 1,
  };
}
