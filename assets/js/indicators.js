/**
 * Indicator engine — the technical indicators shared by every panel.
 *
 * Every function takes plain arrays and returns arrays of the same length,
 * using NaN for "not yet defined", so the series can be handed straight to a
 * chart without index bookkeeping.
 *
 * Conventions:
 *   sma      -> naive mean
 *   ema      -> SMA-seeded exponential mean
 *   rma      -> SMA-seeded Wilder mean
 *   rsi      -> rma of gains / rma of losses
 *   macd     -> [macd, signal, hist] with EMA(close,fast)-EMA(close,slow)
 */

export const TF_SECONDS = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '1h': 3600,
  '4h': 14400,
  '1d': 86400,
  '1w': 604800,
};

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** Simple moving average. First value at index period-1. */
export function sma(values, period) {
  const out = new Array(values.length).fill(NaN);
  if (period <= 0) return out;
  let sum = 0;
  let count = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (isNum(v)) {
      sum += v;
      count++;
    }
    if (i >= period) {
      const old = values[i - period];
      if (isNum(old)) {
        sum -= old;
        count--;
      }
    }
    if (i >= period - 1 && count === period) out[i] = sum / period;
  }
  return out;
}

/**
 * Exponential moving average, seeded with the SMA of the first `period`
 * defined values.
 */
export function ema(values, period) {
  const out = new Array(values.length).fill(NaN);
  if (period <= 0) return out;
  const alpha = 2 / (period + 1);
  let seedSum = 0;
  let seedCount = 0;
  let prev = NaN;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!isNum(v)) continue;
    if (!isNum(prev)) {
      seedSum += v;
      seedCount++;
      if (seedCount === period) {
        prev = seedSum / period;
        out[i] = prev;
      }
    } else {
      prev = alpha * v + (1 - alpha) * prev;
      out[i] = prev;
    }
  }
  return out;
}

/** Wilder's smoothing (RMA), SMA-seeded. */
export function rma(values, period) {
  const out = new Array(values.length).fill(NaN);
  if (period <= 0) return out;
  let seedSum = 0;
  let seedCount = 0;
  let prev = NaN;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!isNum(v)) continue;
    if (!isNum(prev)) {
      seedSum += v;
      seedCount++;
      if (seedCount === period) {
        prev = seedSum / period;
        out[i] = prev;
      }
    } else {
      prev = (prev * (period - 1) + v) / period;
      out[i] = prev;
    }
  }
  return out;
}

/** Relative Strength Index (Wilder). First value at index `period`. */
export function rsi(values, period = 14) {
  const n = values.length;
  const out = new Array(n).fill(NaN);
  if (n <= period || period <= 0) return out;
  const gains = new Array(n).fill(NaN);
  const losses = new Array(n).fill(NaN);
  for (let i = 1; i < n; i++) {
    const d = values[i] - values[i - 1];
    if (!Number.isFinite(d)) continue;
    gains[i] = d > 0 ? d : 0;
    losses[i] = d < 0 ? -d : 0;
  }
  const avgGain = rma(gains.slice(1), period);
  const avgLoss = rma(losses.slice(1), period);
  for (let i = 0; i < avgGain.length; i++) {
    const g = avgGain[i];
    const l = avgLoss[i];
    if (!isNum(g) || !isNum(l)) continue;
    if (l === 0 && g === 0) {
      out[i + 1] = 50; // flat series: neither side in control
      continue;
    }
    const rs = l === 0 ? Infinity : g / l;
    out[i + 1] = l === 0 ? 100 : 100 - 100 / (1 + rs);
  }
  return out;
}

/**
 * MACD. Returns { macd, signal, hist } arrays, where hist = macd - signal.
 */
export function macd(values, fast = 12, slow = 26, signalLength = 9) {
  const fastEma = ema(values, fast);
  const slowEma = ema(values, slow);
  const macdLine = values.map((_, i) =>
    isNum(fastEma[i]) && isNum(slowEma[i]) ? fastEma[i] - slowEma[i] : NaN,
  );
  const signal = ema(macdLine, signalLength);
  const hist = macdLine.map((v, i) =>
    isNum(v) && isNum(signal[i]) ? v - signal[i] : NaN,
  );
  return { macd: macdLine, signal, hist };
}

/**
 * Snapshot of the last closed bar for one timeframe, used by the MTF matrix.
 * Returns null when there is not enough history to compute the values.
 */
export function timeframeSnapshot(candles, { fast = 12, slow = 26, signalLength = 9, rsiLength = 14 } = {}) {
  if (!candles || candles.length < slow + signalLength + 2) return null;
  const closes = candles.map((c) => c.close);
  const m = macd(closes, fast, slow, signalLength);
  const r = rsi(closes, rsiLength);
  const last = closes.length - 1;
  const prev = last - 1;
  const macdNow = m.macd[last];
  const sigNow = m.signal[last];
  const histNow = m.hist[last];
  const histPrev = m.hist[prev];
  if (![macdNow, sigNow, histNow, r[last]].every(isNum)) return null;
  const trend = macdNow > sigNow ? 'bull' : 'bear';
  const momentum = histNow > histPrev ? 'rising' : 'falling';
  const rsiNow = r[last];
  const rsiPrev = r[prev];
  return {
    macd: macdNow,
    signal: sigNow,
    hist: histNow,
    histPrev,
    trend,
    momentum,
    rsi: rsiNow,
    rsiPrev,
    rsiRising: isNum(rsiPrev) ? rsiNow > rsiPrev : null,
    close: closes[last],
    change: closes[last] / closes[prev] - 1,
  };
}

/** Rolling maximum over a window, NaN-aware. */
export function highest(values, period) {
  const out = new Array(values.length).fill(NaN);
  for (let i = 0; i < values.length; i++) {
    if (i < period - 1) continue;
    let m = -Infinity;
    for (let k = i - period + 1; k <= i; k++) {
      const v = values[k];
      if (isNum(v) && v > m) m = v;
    }
    if (m !== -Infinity) out[i] = m;
  }
  return out;
}

/** Rolling minimum over a window, NaN-aware. */
export function lowest(values, period) {
  const out = new Array(values.length).fill(NaN);
  for (let i = 0; i < values.length; i++) {
    if (i < period - 1) continue;
    let m = Infinity;
    for (let k = i - period + 1; k <= i; k++) {
      const v = values[k];
      if (isNum(v) && v < m) m = v;
    }
    if (m !== Infinity) out[i] = m;
  }
  return out;
}

/** True range, then Wilder ATR. */
export function atr(candles, period = 14) {
  const tr = candles.map((c, i) => {
    if (i === 0) return c.high - c.low;
    const prevClose = candles[i - 1].close;
    return Math.max(c.high - c.low, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose));
  });
  return rma(tr, period);
}

/** Format a price with a sensible number of decimals for its magnitude. */
export function formatPrice(v) {
  if (!Number.isFinite(v)) return '—';
  const abs = Math.abs(v);
  let digits = 2;
  if (abs < 0.0001) digits = 8;
  else if (abs < 0.01) digits = 6;
  else if (abs < 1) digits = 5;
  else if (abs < 100) digits = 3;
  else if (abs < 1000) digits = 2;
  else digits = 2;
  return v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function formatPercent(v, withSign = true) {
  if (!Number.isFinite(v)) return '—';
  const s = (v * 100).toFixed(2) + '%';
  return withSign && v > 0 ? '+' + s : s;
}
