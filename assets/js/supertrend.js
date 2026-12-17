/**
 * SuperTrend — overlay on the price pane.
 *
 * The indicator is a trailing ATR stop that ratchets toward price and flips
 * side when price closes through the previous bar's opposite stop:
 *
 *   atr       = mult * ATR(length)
 *   longStop  = src - atr, ratcheted up while lowPrice[1] > longStopPrev
 *   shortStop = src + atr, ratcheted down while highPrice[1] < shortStopPrev
 *   dir       = 1, flipped to -1 when lowPrice < longStopPrev and back when
 *               highPrice > shortStopPrev
 *
 * Ported faithfully:
 *   - the doji hold (`open == close == low == high` keeps the previous stop)
 *   - the previous stop seeds the ratchet, so the first bars behave as expected
 *   - `Take Wicks into Account`: wicks on means high/low, off means close
 *   - `src` defaults to hl2; the whole stop is undefined until ATR is defined
 *   - buy on a flip to long, sell on a flip to short, at the stop level
 *
 * Not just a line: the fills between ohlc4 and the active stop, the gaps in
 * the line at each flip, and the label placement are reproduced by the caller
 * (app.js), because the chart library has no plot/fill model.
 *
 * The returned `line[]` is what is drawn: the long stop while dir=1 and the
 * short stop while dir=−1, NaN where nothing should be drawn. Keep that NaN —
 * it is what breaks the line at a flip instead of bridging it.
 */

import { atr } from './indicators.js';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * @param {object} p
 * @param {Array<{time:number, open:number, high:number, low:number, close:number}>} p.candles
 * @param {number} [p.atrPeriod=22]  the indicator's `ATR Period`
 * @param {number} [p.mult=3]        the indicator's `ATR Multiplier`
 * @param {boolean} [p.wicks=true]   the indicator's `Take Wicks into Account`
 * @param {'hl2'|'close'} [p.source='hl2']
 */
export function computeSupertrend({ candles, atrPeriod = 22, mult = 3, wicks = true, source = 'hl2' }) {
  const n = Array.isArray(candles) ? candles.length : 0;
  const period = Math.max(1, Math.floor(atrPeriod) || 22);
  const k = Number.isFinite(mult) ? mult : 3;
  const atrA = n ? atr(candles, period) : [];

  const long = new Array(n).fill(NaN);
  const short = new Array(n).fill(NaN);
  const line = new Array(n).fill(NaN);
  const dirA = new Array(n).fill(1);
  const ohlc4 = new Array(n).fill(NaN);
  const buys = [];
  const sells = [];

  // Every series starts long.
  let dir = 1;
  let prevLong = NaN;
  let prevShort = NaN;
  let prevLowPrice = NaN;
  let prevHighPrice = NaN;

  for (let i = 0; i < n; i++) {
    const c = candles[i];
    const src = source === 'close' ? c.close : (c.high + c.low) / 2;
    const a = isNum(atrA[i]) ? k * atrA[i] : NaN;

    const highPrice = wicks ? c.high : c.close;
    const lowPrice = wicks ? c.low : c.close;
    // A one-price bar has no wick to ratchet against, so the stop holds.
    const doji = c.open === c.close && c.open === c.low && c.open === c.high;

    let longStop = src - a;
    const longStopPrev = isNum(prevLong) ? prevLong : longStop;
    if (longStop > 0) {
      if (doji) longStop = longStopPrev;
      else longStop = prevLowPrice > longStopPrev ? Math.max(longStop, longStopPrev) : longStop;
    } else {
      longStop = longStopPrev;
    }

    let shortStop = src + a;
    const shortStopPrev = isNum(prevShort) ? prevShort : shortStop;
    if (shortStop > 0) {
      if (doji) shortStop = shortStopPrev;
      else shortStop = prevHighPrice < shortStopPrev ? Math.min(shortStop, shortStopPrev) : shortStop;
    } else {
      shortStop = shortStopPrev;
    }

    // The flip test uses the *previous* stops, before this bar's ratchet.
    const flipUp = dir === -1 && highPrice > shortStopPrev;
    const flipDown = dir === 1 && lowPrice < longStopPrev;
    dir = flipUp ? 1 : flipDown ? -1 : dir;

    const wasLong = i > 0 ? dirA[i - 1] === 1 : dir === 1;
    dirA[i] = dir;
    long[i] = longStop;
    short[i] = shortStop;
    line[i] = dir === 1 ? longStop : shortStop;
    ohlc4[i] = (c.open + c.high + c.low + c.close) / 4;

    if (isNum(line[i])) {
      if (dir === 1 && !wasLong) buys.push({ index: i, stop: longStop, price: longStop });
      if (dir === -1 && wasLong) sells.push({ index: i, stop: shortStop, price: shortStop });
    }

    prevLong = longStop;
    prevShort = shortStop;
    prevLowPrice = lowPrice;
    prevHighPrice = highPrice;
  }

  return { long, short, dir: dirA, line, ohlc4, buys, sells, atrPeriod: period, mult: k, wicks, source };
}

/**
 * The plotted stretch as contiguous runs, broken at every undefined value.
 * Each run is `{ dir, points: [{ time, value }] }`, and a run never spans a
 * direction change, so the two colours never join up.
 */
export function stopRuns(candles, model) {
  const runs = [];
  if (!model || !Array.isArray(model.line)) return runs;
  let run = null;
  for (let i = 0; i < candles.length; i++) {
    const v = model.line[i];
    const dir = model.dir[i];
    if (!isNum(v)) {
      run = null;
      continue;
    }
    if (!run || run.dir !== dir) {
      run = { dir, points: [] };
      runs.push(run);
    }
    run.points.push({ time: candles[i].time, value: v });
  }
  // A one-point run is just a dot (there is no line to draw between two bars,
  // and the flip dot marker already marks that bar).
  return runs.filter((r) => r.points.length > 1);
}
