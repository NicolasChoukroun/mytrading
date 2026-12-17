/**
 * Unit tests for the SuperTrend indicator and its run builder.
 *
 * The indicator's behaviour that matters on a chart, and that a careless port
 * breaks silently:
 *   - the stop ratchets toward price and never gives ground inside a trend
 *   - a flip is the only thing that changes `dir`, and the line breaks there
 *   - the long stop sits below the source, the short stop above it
 *   - "Take Wicks" actually changes the stop
 *
 * Run: node tests/supertrend.test.mjs
 */
import { computeSupertrend, stopRuns } from '../assets/js/supertrend.js';

let failures = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
};
const isNum = (v) => Number.isFinite(v);

/* A deterministic oscillating series: down, up, down, with real wicks. */
function makeCandles(n) {
  const out = [];
  let prev = 100;
  for (let i = 0; i < n; i++) {
    const close = 100 + 18 * Math.sin(i / 8) + 0.10 * i;
    const open = prev;
    const high = Math.max(open, close) + 0.6 + ((i * 7) % 5) * 0.08;
    const low = Math.min(open, close) - 0.6 - ((i * 5) % 4) * 0.08;
    out.push({ time: 1700000000 + i * 3600, open, high, low, close, volume: 1 });
    prev = close;
  }
  return out;
}

const candles = makeCandles(400);
const model = computeSupertrend({ candles, atrPeriod: 22, mult: 3 });

/* ── shape and warm-up ─────────────────────────────────────────── */

check('every series is bar-length', [model.long, model.short, model.line, model.dir, model.ohlc4].every((a) => a.length === candles.length));
check('ATR warm-up leaves the first bars undefined', model.line.slice(0, 21).every((v) => Number.isNaN(v)));
check('a stop exists once ATR is defined', isNum(model.line[21]), `line[21] = ${model.line[21]}`);
check('direction is always +1 or -1', model.dir.every((d) => d === 1 || d === -1));
check('the series starts long, like `var int dir = 1`', model.dir[0] === 1);

/* ── the trailing ratchet ──────────────────────────────────────── */

let ratchetUp = 0;
let ratchetDown = 0;
let gaveGroundUp = 0;
let gaveGroundDown = 0;
for (let i = 1; i < candles.length; i++) {
  if (!isNum(model.line[i]) || !isNum(model.line[i - 1]) || model.dir[i] !== model.dir[i - 1]) continue;
  if (model.dir[i] === 1) {
    ratchetUp++;
    if (model.long[i] < model.long[i - 1] - 1e-9) gaveGroundUp++;
  } else {
    ratchetDown++;
    if (model.short[i] > model.short[i - 1] + 1e-9) gaveGroundDown++;
  }
}
check('the long stop never falls inside a long stretch', ratchetUp > 40 && gaveGroundUp === 0, `${ratchetUp} comparisons, ${gaveGroundUp} regressions`);
check('the short stop never rises inside a short stretch', ratchetDown > 40 && gaveGroundDown === 0, `${ratchetDown} comparisons, ${gaveGroundDown} regressions`);

/* ── stops sit on the right side of the source ─────────────────── */

/* Only the *active* stop is on the safe side. Both stops are recalculated
   every bar, so the inactive one can end up on the far side of price while
   it waits for a flip — it is neither drawn nor filled there. */
const src = candles.map((c) => (c.high + c.low) / 2);
const activeLongWrong = model.long.filter((v, i) => isNum(v) && model.dir[i] === 1 && model.long[i] >= src[i]).length;
const activeShortWrong = model.short.filter((v, i) => isNum(v) && model.dir[i] === -1 && model.short[i] <= src[i]).length;
check('the active long stop is always below hl2', activeLongWrong === 0, `${activeLongWrong} bars above`);
check('the active short stop is always above hl2', activeShortWrong === 0, `${activeShortWrong} bars below`);

let wrongLine = 0;
for (let i = 0; i < candles.length; i++) {
  if (!isNum(model.line[i])) continue;
  const want = model.dir[i] === 1 ? model.long[i] : model.short[i];
  if (model.line[i] !== want) wrongLine++;
}
check('the plotted line is the stop of the active side', wrongLine === 0, `${wrongLine} wrong bars`);

/* ── flips ─────────────────────────────────────────────────────── */

check('the series flips both ways in the sample', model.buys.length > 2 && model.sells.length > 2, `${model.buys.length} buys, ${model.sells.length} sells`);
check('every buy turns the direction long', model.buys.every((b) => model.dir[b.index] === 1 && model.dir[b.index - 1] === -1));
check('every sell turns the direction short', model.sells.every((s) => model.dir[s.index] === -1 && model.dir[s.index - 1] === 1));
check('flips alternate buy / sell', (() => {
  const all = [...model.buys.map((b) => ['b', b.index]), ...model.sells.map((s) => ['s', s.index])].sort((a, b) => a[1] - b[1]);
  return all.every((v, i) => i === 0 || v[0] !== all[i - 1][0]);
})());
check('a buy is labelled at the long stop', model.buys.every((b) => b.stop === model.long[b.index]));
check('a sell is labelled at the short stop', model.sells.every((s) => s.stop === model.short[s.index]));

/* ── linebr runs ───────────────────────────────────────────────── */

const runs = stopRuns(candles, model);
check('the line breaks into runs', runs.length > 4, `${runs.length} runs`);
check('a run never mixes sides', runs.every((r) => r.points.length > 1 && r.points.every((p, i) => i === 0 || p.time > r.points[i - 1].time)));
check('adjacent runs always differ in side', runs.every((r, i) => i === 0 || r.dir !== runs[i - 1].dir));
const plotted = model.line.filter(isNum).length;
const inRuns = runs.reduce((n, r) => n + r.points.length, 0);
check('runs carry every plotted bar except isolated ones', inRuns <= plotted && plotted - inRuns < runs.length + 2, `${plotted} plotted, ${inRuns} in runs`);
check('no run jumps across a flip', (() => {
  for (const r of runs) {
    for (let i = 1; i < r.points.length; i++) {
      const gap = r.points[i].time - r.points[i - 1].time;
      if (gap !== 3600) return false; // a skipped bar would bridge a flip
    }
  }
  return true;
})());

/* ── inputs ────────────────────────────────────────────────────── */

/* Wicks only decide whether the ratchet condition uses high/low or close, so
   it moves the stop on a handful of bars rather than everywhere. */
const noWicks = computeSupertrend({ candles, atrPeriod: 22, mult: 3, wicks: false });
const differing = model.line.filter((v, i) => isNum(v) && isNum(noWicks.line[i]) && v !== noWicks.line[i]).length;
check('"Take Wicks" changes the stop', differing > 0, `${differing} bars differ`);

const wider = computeSupertrend({ candles, atrPeriod: 22, mult: 6 });
const avgLong = (m) => {
  const v = m.long.filter(isNum);
  return v.reduce((a, b) => a + b, 0) / v.length;
};
const avgShort = (m) => {
  const v = m.short.filter(isNum);
  return v.reduce((a, b) => a + b, 0) / v.length;
};
check('a bigger multiplier pushes the long stop lower', avgLong(wider) < avgLong(model), `${avgLong(wider).toFixed(2)} vs ${avgLong(model).toFixed(2)}`);
check('a bigger multiplier pushes the short stop higher', avgShort(wider) > avgShort(model), `${avgShort(wider).toFixed(2)} vs ${avgShort(model).toFixed(2)}`);

const shortPeriod = computeSupertrend({ candles, atrPeriod: 5, mult: 3 });
check('a shorter ATR period defines the stop sooner', isNum(shortPeriod.line[4]) && Number.isNaN(shortPeriod.line[3]));

/* A flat bar (open == close == low == high) holds the stop (the doji branch). */
const flat = makeCandles(120);
flat[70] = { ...flat[70], open: flat[70].close, close: flat[70].close, high: flat[70].close, low: flat[70].close };
const flatModel = computeSupertrend({ candles: flat, atrPeriod: 14, mult: 3 });
check('a doji bar holds the previous stops', flatModel.long[70] === flatModel.long[69] && flatModel.short[70] === flatModel.short[69]);

/* ── degenerate input ──────────────────────────────────────────── */

const empty = computeSupertrend({ candles: [], atrPeriod: 22, mult: 3 });
check('an empty series does not throw', empty.line.length === 0 && empty.buys.length === 0);
check('stopRuns tolerates a missing model', stopRuns(candles, null).length === 0);

console.log(`\n${failures ? `FAILURES: ${failures}` : 'supertrend tests passed'}`);
process.exit(failures ? 1 : 0);
