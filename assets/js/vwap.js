/**
 * VWAP line — price-pane overlay.
 *
 * A session VWAP line coloured by its own slope (a signed-volume profile
 * would duplicate the volume profile the terminal already docks on the price
 * pane, so only the line is drawn):
 *
 *   vwap   = sum(hlc3 × volume) / sum(volume) since the session opened
 *            (a UTC day on intraday bars)
 *   colour = green while vwap is above its value five bars ago, else amber
 *   drawn for the last `period` bars only
 *
 * The original's colours are kept (#42bda8 rising, #ffb950 falling) rather than
 * the skin's up/down, because the line is a VWAP, not a trend call.
 *
 * Not ported: the candle recolouring by the VWAP's direction (it would erase
 * the up/down information the candles already carry) and the signed-volume
 * profile described above.
 */

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

export const VWAP_UP = '#42bda8';
export const VWAP_DOWN = '#ffb950';

/** Session key for the VWAP: the UTC day an intraday bar belongs to. */
export function sessionOf(timeSeconds) {
  return Math.floor(timeSeconds / 86400);
}

/**
 * Week key, anchored to Monday 00:00 UTC. The epoch was a Thursday, so shifting
 * by three days puts a Monday exactly on a week boundary.
 */
export function weekOf(timeSeconds) {
  return Math.floor((timeSeconds + 3 * 86400) / (7 * 86400));
}

/** The anchor a mode uses, or null for "off". */
export const VWAP_MODES = {
  none: null,
  session: sessionOf,
  week: weekOf,
};

/**
 * @param {Array<{time:number, high:number, low:number, close:number, volume:number}>} candles
 * @param {object} [opts]
 * @param {number} [opts.period=250]  how many of the last bars stay drawn
 * @param {'session'|'week'} [opts.anchor='session']  the reset boundary
 * @returns {{points: Array<{time:number, value:number, color:string}>}}
 *   Points carry their own colour so the line can change hue bar to bar.
 */
export function computeVwap({ candles, period = 250, anchor = 'session' } = {}) {
  const n = Array.isArray(candles) ? candles.length : 0;
  const points = [];
  if (!n) return { points };

  const anchorOf = anchor === 'week' ? weekOf : sessionOf;
  const vwap = new Array(n).fill(NaN);
  let session = null;
  let pv = 0;
  let vol = 0;

  for (let i = 0; i < n; i++) {
    const c = candles[i];
    const s = anchorOf(Number(c.time) || 0);
    if (s !== session) {
      session = s;
      pv = 0;
      vol = 0;
    }
    const v = isNum(c.volume) ? c.volume : 0;
    const hlc3 = (c.high + c.low + c.close) / 3;
    if (v > 0) {
      pv += hlc3 * v;
      vol += v;
    }
    if (vol > 0) vwap[i] = pv / vol;
  }

  // Only the tail is drawn, as the indicator plots `na` before that.
  const from = Math.max(0, n - Math.max(1, Math.floor(period) || 250));
  for (let i = from; i < n; i++) {
    if (!isNum(vwap[i])) continue;
    // The indicator's 5-bar slope test; the first 5 drawn bars have no history in
    // the window but do in the series, so use the full array.
    const prev = i >= 5 ? vwap[i - 5] : NaN;
    const rising = isNum(prev) ? vwap[i] > prev : true;
    points.push({ time: candles[i].time, value: vwap[i], color: rising ? VWAP_UP : VWAP_DOWN });
  }
  return { points, series: vwap };
}
