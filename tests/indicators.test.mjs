/**
 * Unit tests for the indicator engine and the Nikko indicator modules.
 * Run: node tests/indicators.test.mjs
 */
import assert from 'node:assert/strict';
import { ema, sma, rsi, macd, atr, highest, lowest, timeframeSnapshot } from '../assets/js/indicators.js';
import { computeMtfMacd, computeRsiDivergence, computeTrendbox, alignSeries, intensity, rgb } from '../assets/js/scripts-nikko.js';
import { computeMomentum } from '../assets/js/momentum-nikko.js';
import { computeRegimeRadar } from '../assets/js/regime-radar.js';

let passed = 0;
const test = (name, fn) => {
  try {
    fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    console.error(`FAIL  ${name}\n      ${err.message}`);
    process.exitCode = 1;
  }
};

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

console.log('indicators');

test('sma warms up with NaN then averages', () => {
  const out = sma([1, 2, 3, 4, 5], 3);
  assert.ok(Number.isNaN(out[0]) && Number.isNaN(out[1]));
  near(out[2], 2);
  near(out[4], 4);
});

test('ema is SMA-seeded and equals linear input', () => {
  const values = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const out = ema(values, 3);
  assert.ok(Number.isNaN(out[1]));
  near(out[2], 2);
  near(out[5], 5);
  near(out[9], 9);
});

test('ema period 4 seeds at index 3', () => {
  const out = ema([1, 2, 3, 4, 5, 6], 4);
  assert.ok(Number.isNaN(out[2]));
  near(out[3], 2.5);
  near(out[4], 3.5);
});

test('rsi bounds and direction', () => {
  const up = Array.from({ length: 60 }, (_, i) => 100 + i);
  const down = Array.from({ length: 60 }, (_, i) => 200 - i);
  const flat = Array.from({ length: 60 }, () => 100);
  const rUp = rsi(up, 14);
  const rDown = rsi(down, 14);
  const rFlat = rsi(flat, 14);
  assert.ok(Number.isNaN(rUp[13]));
  assert.ok(Number.isFinite(rUp[14]));
  near(rUp[59], 100, 1e-6);
  near(rDown[59], 0, 1e-6);
  near(rFlat[59], 50, 1e-6);
  for (const v of rUp.slice(14)) assert.ok(v >= 0 && v <= 100);
});

test('macd is zero on a flat series after warmup', () => {
  const flat = Array.from({ length: 120 }, () => 42);
  const m = macd(flat, 12, 26, 9);
  near(m.macd[119], 0, 1e-12);
  near(m.signal[119], 0, 1e-12);
  near(m.hist[119], 0, 1e-12);
});

test('macd histogram equals macd minus signal', () => {
  const values = Array.from({ length: 150 }, (_, i) => 100 + Math.sin(i / 7) * 10 + i * 0.05);
  const m = macd(values, 12, 26, 9);
  for (let i = 60; i < 150; i++) near(m.hist[i], m.macd[i] - m.signal[i], 1e-9);
});

test('atr is positive and defined after warmup', () => {
  const candles = Array.from({ length: 60 }, (_, i) => ({
    time: i * 3600,
    open: 100 + i,
    high: 102 + i,
    low: 99 + i,
    close: 101 + i,
    volume: 10,
  }));
  const a = atr(candles, 14);
  assert.ok(Number.isNaN(a[12]));
  assert.ok(a[20] > 0);
});

test('highest / lowest roll over windows', () => {
  const values = [3, 1, 4, 1, 5, 9, 2, 6];
  const hi = highest(values, 3);
  const lo = lowest(values, 3);
  near(hi[4], 5);
  near(hi[5], 9);
  near(lo[5], 1);
  near(lo[7], 2);
});

test('timeframeSnapshot reports trend and rsi', () => {
  // Accelerating series so MACD actually sits above its signal line.
  const candles = Array.from({ length: 200 }, (_, i) => ({
    time: i * 3600,
    open: 100 * Math.pow(1.012, i),
    high: 101 * Math.pow(1.012, i),
    low: 99 * Math.pow(1.012, i),
    close: 100 * Math.pow(1.012, i),
    volume: 1,
  }));
  const snap = timeframeSnapshot(candles, {});
  assert.equal(snap.trend, 'bull');
  assert.ok(snap.rsi > 50);
});

console.log('nikko port');

test('alignSeries carries the HTF value forward', () => {
  const base = [0, 1, 2, 3, 4, 5].map((t) => ({ time: t * 10 }));
  const htf = [0, 1, 2].map((t) => ({ time: t * 20 }));
  const out = alignSeries(base, htf, [10, 20, 30]);
  assert.deepEqual(out, [10, 10, 20, 20, 30, 30]);
});

test('intensity matches the /255 and neg_scale 0.5 rules', () => {
  assert.equal(intensity(2, 4, -4), 128);
  assert.equal(intensity(-2, 4, -4), 64);
  assert.equal(intensity(0, 4, -4), 0);
  assert.equal(intensity(9, 4, -4), 255);
});

test('rgb clamps channels', () => {
  assert.equal(rgb(300, -5, 12.6), 'rgb(255,0,13)');
});

function synthCandles(n = 320) {
  const out = [];
  let price = 100;
  for (let i = 0; i < n; i++) {
    const wave = Math.sin(i / 11) * 2.2 + Math.sin(i / 4.3) * 0.7;
    const drift = (i < n / 2 ? 0.09 : -0.04);
    const open = price;
    price = Math.max(1, price + drift + wave * 0.22);
    out.push({
      time: 1700000000 + i * 14400,
      open,
      high: Math.max(open, price) + 0.4,
      low: Math.min(open, price) - 0.4,
      close: price,
      volume: 100 + (i % 17) * 9,
    });
  }
  return out;
}

test('computeMtfMacd produces aligned, finite series', () => {
  const candles = synthCandles(320);
  const htf = { '1h': synthCandles(320), '1d': synthCandles(320), '1w': synthCandles(320) };
  const model = computeMtfMacd({ candles, htf, settings: { fast: 12, slow: 26, signalLength: 9, lookback: 50 } });
  assert.equal(model.hist.length, candles.length);
  assert.equal(model.macd.length, candles.length);
  assert.equal(model.colors.length, candles.length);
  assert.ok(Number.isFinite(model.hist[319]));
  assert.ok(Number.isFinite(model.ema[319]));
  assert.ok(Number.isFinite(model.osc[319]));
  assert.ok(model.bullishPct[319] >= 0 && model.bullishPct[319] <= 100);
  assert.match(model.colors[319], /^rgb\(\d{1,3},\d{1,3},\d{1,3}\)$/);
  // histScaled is normalised to ±100 by the 50-bar max absolute histogram
  assert.ok(Math.abs(model.hist[319]) <= 100.001);
});

test('computeMtfMacd survives missing higher timeframes', () => {
  const candles = synthCandles(200);
  const model = computeMtfMacd({ candles, htf: {}, settings: {} });
  assert.equal(model.hist.length, 200);
  assert.equal(model.signals.length, 0);
});

test('computeMtfMacd ports the boxes, thresholds and trendbox', () => {
  const candles = synthCandles(320);
  const htf = { '1h': synthCandles(320), '1d': synthCandles(320), '1w': synthCandles(320) };
  const model = computeMtfMacd({ candles, htf, settings: { lookback: 50, thresholdHigh: 90, thresholdLow: 1 } });

  // Threshold plots sit beyond the bar, at high + ATR×offset / low − ATR×offset.
  for (let i = 0; i < candles.length; i++) {
    if (Number.isFinite(model.threshold.buy[i])) assert.ok(model.threshold.buy[i] > candles[i].high);
    if (Number.isFinite(model.threshold.sell[i])) assert.ok(model.threshold.sell[i] < candles[i].low);
    if (Number.isFinite(model.threshold.buy[i])) assert.ok(model.bullishPct[i] > 90);
    if (Number.isFinite(model.threshold.sell[i])) assert.ok(model.bullishPct[i] < 1);
  }

  // Every trade box spans the right bars and carries a signed percentage.
  for (const b of model.tradeBoxes) {
    assert.ok(b.to > b.from && b.top > b.bottom);
    assert.ok(Number.isFinite(b.pct));
  }
  // Uptrend boxes open on an EMA cross up and close on a cross down.
  for (const b of model.upBoxes) {
    assert.ok(model.emaCrossUp.includes(b.from));
    assert.ok(b.to >= b.from);
  }

  // Trend channel: upper > trend > lower once ATR(200) is warm.
  const tb = model.trendbox;
  const i = 319;
  assert.ok(Number.isFinite(tb.trend[i]) && Number.isFinite(tb.upper[i]) && Number.isFinite(tb.lower[i]));
  assert.ok(tb.upper[i] > tb.trend[i] && tb.trend[i] > tb.lower[i]);
  assert.ok([-1, 0, 1].includes(tb.dir[i]));

  // The 15m background only exists when that timeframe is switched on.
  assert.ok(model.bgColors.every((c) => c === null));
  const withBg = computeMtfMacd({
    candles,
    htf: { ...htf, '15m': synthCandles(320) },
    settings: { enable15m: true, enableBackground: true },
  });
  assert.ok(withBg.bgColors.filter(Boolean).length > 100, 'background wash should be drawn with 15m enabled');
});

test('trendbox retest markers respect the trend filter', () => {
  const candles = synthCandles(320);
  const a = computeTrendbox({ candles, flipMult: 2.86, maxStepAtr: -0.034, bandMult: 2.02, holdBars: 0, trendFilter: false });
  const b = computeTrendbox({ candles, flipMult: 2.86, maxStepAtr: -0.034, bandMult: 2.02, holdBars: 0, trendFilter: true });
  assert.ok(a.retestDown.length >= b.retestDown.length);
  assert.ok(a.retestUp.length >= b.retestUp.length);
});

test('computeRsiDivergence returns valid rsi and slope-consistent signals', () => {
  const candles = synthCandles(320);
  const out = computeRsiDivergence({ candles, settings: { rsiLength: 14, smaLength: 14, len: 25 } });
  assert.equal(out.rsi.length, candles.length);
  assert.equal(out.sma.length, candles.length);
  for (const v of out.rsi.slice(20)) assert.ok(v >= 0 && v <= 100);
  for (const s of out.signals) {
    assert.ok(['bull', 'bear'].includes(s.kind));
    if (s.kind === 'bull') {
      // RSI rising across the window while price falls
      assert.ok(s.to.rsi > s.from.rsi, 'bull divergence must have rising RSI');
      assert.ok(s.priceTo < s.priceFrom, 'bull divergence must have falling price');
    } else {
      assert.ok(s.to.rsi < s.from.rsi, 'bear divergence must have falling RSI');
      assert.ok(s.priceTo > s.priceFrom, 'bear divergence must have rising price');
    }
    assert.ok(s.index >= 24 && s.index < candles.length);
    // The drawn line runs from the window's oldest bar to the signal bar —
    // from the window's oldest bar to the signal bar (len bars).
    assert.ok(s.from.time < s.to.time, 'a divergence line runs left to right');
  }
  // No repeat of the same kind inside the window. (A bull and a bear may
  // still sit next to each other.)
  for (let k = 1; k < out.signals.length; k++) {
    const prev = out.signals[k - 1];
    const cur = out.signals[k];
    if (prev.kind === cur.kind) assert.ok(cur.index - prev.index >= 25, 'same-kind signals must be a window apart');
  }
  // The synthetic series has plenty of swings; the detector should not be mute.
  assert.ok(out.signals.length > 0, 'expected at least one divergence on a wavy series');
});

test('computeRsiDivergence also returns stochastic RSI on a 0-100 scale', () => {
  const candles = synthCandles(320);
  const out = computeRsiDivergence({ candles, settings: { stochLength: 14, smoothK: 3, smoothD: 3 } });
  assert.equal(out.stochK.length, candles.length);
  assert.equal(out.stochD.length, candles.length);
  const k = out.stochK.filter(Number.isFinite);
  const d = out.stochD.filter(Number.isFinite);
  assert.ok(k.length > 250 && d.length > 250);
  for (const v of k) assert.ok(v >= 0 && v <= 100, `stochK out of range: ${v}`);
  for (const v of d) assert.ok(v >= 0 && v <= 100, `stochD out of range: ${v}`);
});

test('divergence de-duplicates within its window', () => {
  const candles = synthCandles(320);
  const out = computeRsiDivergence({ candles, settings: { len: 25 } });
  const bulls = out.signals.filter((s) => s.kind === 'bull').map((s) => s.index);
  const bears = out.signals.filter((s) => s.kind === 'bear').map((s) => s.index);
  for (const list of [bulls, bears]) {
    for (let i = 1; i < list.length; i++) assert.ok(list[i] - list[i - 1] > 25);
  }
});

console.log('momentum port');

test('computeMomentum builds hybrid series and normalised stoch RSI', () => {
  const candles = synthCandles(320);
  const m = computeMomentum({ candles, settings: {} });
  assert.equal(m.kHybrid.length, candles.length);
  assert.equal(m.dHybrid.length, candles.length);
  assert.ok(Number.isFinite(m.kHybrid[319]));
  assert.ok(Number.isFinite(m.dHybrid[319]));
  assert.match(m.heatColors[319], /^rgb\(\d{1,3},\d{1,3},0\)$/);
  for (const v of m.k2.slice(60)) {
    if (Number.isFinite(v)) assert.ok(v >= -1.001 && v <= 1.001, `k2 out of range: ${v}`);
  }
});

test('range box has top > mid > bottom and sits inside price range', () => {
  const candles = synthCandles(320);
  const m = computeMomentum({ candles, settings: { boxLength: 50, boxMult: 2 } });
  const { box } = m;
  if (box.start >= 0) {
    assert.equal(box.top.length, box.mid.length);
    assert.equal(box.top.length, box.bottom.length);
    for (let i = 0; i < box.top.length; i++) {
      assert.ok(box.top[i].value > box.mid[i].value);
      assert.ok(box.mid[i].value > box.bottom[i].value);
      assert.equal(box.top[i].time, box.bottom[i].time);
    }
  }
});

test('momentum labels follow the buy/sell conditions', () => {
  const candles = synthCandles(320);
  const m = computeMomentum({ candles, settings: { buyThreshold: -1, sellProfit: 3 } });
  const buys = m.signals.filter((s) => s.kind === 'buy');
  assert.ok(buys.length > 0, 'expected buy signals on a wavy series');
  // Buy: kHybrid <= -1, or the measured drawdown is at least half the take
  // profit target (percentDifference / 2).
  for (const b of buys) {
    assert.ok(m.kHybrid[b.index] <= -1 || b.pct <= -1.5, `buy at ${b.index}: k ${m.kHybrid[b.index]} pct ${b.pct}`);
  }
  // Sell: percentageDifference >= percentDifference.
  for (const s of m.signals.filter((x) => x.kind === 'sell')) {
    assert.ok(s.pct >= 3, `sell pct ${s.pct}`);
  }
});

test('momentum stochastic-RSI carries its sign for per-side drawing', () => {
  const candles = synthCandles(320);
  const m = computeMomentum({ candles });
  assert.equal(m.k2Above.length, candles.length);
  for (let i = 0; i < candles.length; i++) {
    if (!Number.isFinite(m.k2[i])) continue;
    assert.equal(m.k2Above[i], m.k2[i] >= 0);
    assert.ok(m.k2[i] >= -1.0001 && m.k2[i] <= 1.0001);
  }
});

test('EMAs are ordered by period on an uptrend', () => {
  const candles = Array.from({ length: 300 }, (_, i) => ({
    time: i * 3600,
    open: 100 + i,
    high: 101 + i,
    low: 99 + i,
    close: 100 + i,
    volume: 1,
  }));
  const m = computeMomentum({ candles, settings: {} });
  const last = candles.length - 1;
  assert.ok(m.emas.e20[last] > m.emas.e50[last]);
  assert.ok(m.emas.e50[last] > m.emas.e100[last]);
  assert.ok(m.emas.e100[last] > m.emas.e200[last]);
});

console.log('regime radar');

test('computeRegimeRadar warms up and keeps every 0–100 series in range', () => {
  const candles = synthCandles(400);
  const m = computeRegimeRadar({ candles, settings: {} });
  assert.equal(m.adx.length, candles.length);
  assert.equal(m.diPlus.length, candles.length);
  assert.equal(m.diMinus.length, candles.length);
  assert.equal(m.chop.length, candles.length);
  assert.equal(m.er.length, candles.length);
  assert.ok(Number.isNaN(m.adx[10]), 'ADX must warm up');
  assert.ok(Number.isFinite(m.adx[60]), 'ADX finite after warm-up');
  assert.ok(Number.isFinite(m.diPlus[30]) && Number.isFinite(m.diMinus[30]));
  for (const key of ['adx', 'diPlus', 'diMinus', 'chop', 'er']) {
    for (const v of m[key]) {
      if (Number.isFinite(v)) assert.ok(v >= -1e-6 && v <= 100.001, `${key} out of range: ${v}`);
    }
  }
});

test('ADX reacts to a clear trend and DMI picks its side', () => {
  const up = Array.from({ length: 120 }, (_, i) => ({
    time: i * 3600,
    open: 100 + i,
    high: 101 + i,
    low: 99.5 + i,
    close: 100.5 + i,
    volume: 1,
  }));
  const m = computeRegimeRadar({ candles: up, settings: {} });
  const last = up.length - 1;
  assert.ok(m.diPlus[last] > m.diMinus[last], `+DI ${m.diPlus[last]} should lead -DI ${m.diMinus[last]}`);
  assert.ok(m.adx[last] > 40, `ADX ${m.adx[last]} should be strong on a straight trend`);
  assert.ok(m.er[last] > 95, `efficiency ${m.er[last]} should be near 100 on a straight trend`);
  assert.ok(m.squeezeOn[last] === false, 'a straight trend is not a squeeze');
});

test('squeeze dots mark compression and releases are signed transitions', () => {
  const candles = synthCandles(500);
  const m = computeRegimeRadar({ candles, settings: {} });
  assert.equal(m.squeezeOn.length, candles.length);
  assert.equal(m.squeezeFire.length, candles.length);
  assert.ok(m.squeezeOn.some(Boolean), 'wavy series should squeeze at least once');
  for (let i = 0; i < m.squeezeFire.length; i++) {
    const f = m.squeezeFire[i];
    if (f) {
      assert.ok(f === 'up' || f === 'down');
      assert.ok(m.squeezeOn[i - 1] === true && m.squeezeOn[i] === false, `release at ${i} is not a transition`);
    }
  }
});

test('regime runs partition the classified bars and respect the thresholds', () => {
  const candles = synthCandles(500);
  const m = computeRegimeRadar({ candles, settings: { adxThreshold: 25, chopLevel: 61.8 } });
  let covered = 0;
  for (let r = 0; r < m.runs.length; r++) {
    const run = m.runs[r];
    assert.ok(run.to >= run.from);
    assert.ok(['trendUp', 'trendDown', 'chop', 'squeeze'].includes(run.kind));
    covered += run.to - run.from + 1;
    if (r > 0) assert.equal(m.runs[r - 1].to + 1, run.from, 'runs are contiguous');
    for (let i = run.from; i <= run.to; i++) assert.equal(m.regime[i], run.kind);
  }
  assert.equal(covered, m.regime.filter(Boolean).length);
  const last = m.last;
  if (m.regime[last] === 'squeeze') assert.equal(m.squeezeOn[last], true);
  if (m.regime[last] === 'trendUp') {
    assert.ok(m.adx[last] >= 25 && m.diPlus[last] > m.diMinus[last]);
  }
});

test('computeRegimeRadar tolerates empty and short inputs', () => {
  const empty = computeRegimeRadar({ candles: [], settings: {} });
  assert.equal(empty.adx.length, 0);
  assert.equal(empty.runs.length, 0);
  const short = computeRegimeRadar({ candles: synthCandles(5), settings: {} });
  assert.equal(short.adx.length, 5);
  assert.equal(short.regime.filter(Boolean).length, 0);
});

console.log(`\n${passed} passed${process.exitCode ? ' — with failures' : ''}`);
