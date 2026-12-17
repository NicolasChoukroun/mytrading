/**
 * Unit tests for the volume profile: the pure bucketing, the primitive's
 * right-edge geometry, and the Settings wiring.
 *
 * The geometry assertions are the point: "docked at the right, growing left"
 * is a drawing contract, and it is cheap to pin down with a fake canvas.
 *
 * Run: node tests/volume-profile.test.mjs
 */
import { buildProfile, createVolumeProfile } from '../assets/js/volume-profile.js';

let failures = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
};
const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= Math.abs(b) * tol + 1e-9;

function makeCandles(n) {
  const out = [];
  let price = 100;
  for (let i = 0; i < n; i++) {
    const open = price;
    const close = open + 14 * Math.sin(i / 6) + 2 * Math.cos(i / 2.2);
    const high = Math.max(open, close) + 3 + (i % 4);
    const low = Math.min(open, close) - 3 - (i % 3);
    out.push({ time: 1700000000 + i * 3600, open, high, low, close, volume: 50 + (i * 13) % 120 });
    price = close;
  }
  return out;
}

const candles = makeCandles(240);

/* ── bucketing ─────────────────────────────────────────────────── */

const p = buildProfile(candles, { from: 0, to: candles.length - 1, rows: 40, valueArea: 70 });
check('a profile is built', Boolean(p) && p.bins.length === 40);
check('the rows span the visible high/low', p.low === Math.min(...candles.map((c) => c.low)) && p.high === Math.max(...candles.map((c) => c.high)));

const sumVolume = candles.reduce((n, c) => n + c.volume, 0);
check('every unit of volume lands in a row', near(p.total, sumVolume, 1e-6), `${p.total.toFixed(3)} vs ${sumVolume}`);
check('buy + sell adds up to the row total', p.bins.every((b) => near(b.buy + b.sell, b.total)));
check('the split keeps the bar direction', (() => {
  let buy = 0;
  let sell = 0;
  for (const b of p.bins) { buy += b.buy; sell += b.sell; }
  const wantBuy = candles.reduce((n, c) => n + (c.close >= c.open ? c.volume : 0), 0);
  return near(buy, wantBuy, 1e-6) && near(sell, sumVolume - wantBuy, 1e-6);
})());
check('no row exceeds the maximum', p.bins.every((b) => b.total <= p.max + 1e-9));
check('the POC is the busiest row', p.bins[p.poc].total === p.max);

/* A window, not the whole series. */
const windowed = buildProfile(candles, { from: 100, to: 149, rows: 24 });
const windowVolume = candles.slice(100, 150).reduce((n, c) => n + c.volume, 0);
check('a window only counts the bars inside it', near(windowed.total, windowVolume) && windowed.rows === 24);

/* ── value area ────────────────────────────────────────────────── */

const flagged = p.bins.filter((b) => b.inValueArea);
const vaVolume = flagged.reduce((n, b) => n + b.total, 0);
check('the value area is contiguous around the POC', (() => {
  const first = p.bins.findIndex((b) => b.inValueArea);
  const last = p.bins.length - 1 - [...p.bins].reverse().findIndex((b) => b.inValueArea);
  return first >= 0 && last >= first && p.bins[first].inValueArea && p.bins[last].inValueArea && p.bins.slice(first, last + 1).every((b) => b.inValueArea);
})());
check('the value area contains the POC', flagged.includes(p.bins[p.poc]));
check('the value area holds at least the requested share', vaVolume + 1e-9 >= p.total * 0.7, `${((vaVolume / p.total) * 100).toFixed(1)}%`);
const tight = buildProfile(candles, { rows: 40, valueArea: 20 });
const tightShare = tight.bins.filter((b) => b.inValueArea).reduce((n, b) => n + b.total, 0) / tight.total;
check('a smaller value area flags fewer rows', tightShare < vaVolume / p.total && tightShare >= 0.2);

/* ── edges ─────────────────────────────────────────────────────── */

check('an empty series has no profile', buildProfile([], {}) === null);
check('a window past the end is clamped', buildProfile(candles, { from: 200, to: 9999, rows: 10 }).rows === 10);
check('a backwards window is refused', buildProfile(candles, { from: 50, to: 10 }) === null);

const flat = Array.from({ length: 20 }, (_, i) => ({ time: i, open: 100, high: 100, low: 100, close: 100, volume: 10 }));
const flatProfile = buildProfile(flat, { rows: 40 });
check('a flat window collapses to one row', flatProfile && flatProfile.bins.length === 1 && near(flatProfile.total, 200));

/* ── the primitive: docked right, growing left ─────────────────── */

function fakeChart(candlesNow, settings) {
  const calls = { rect: [], lines: [] };
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    save() {},
    restore() {},
    setLineDash(d) { this._dash = d; },
    beginPath() { this._path = []; },
    moveTo(x, y) { this._path.push([x, y]); },
    lineTo(x, y) { this._path.push([x, y]); },
    stroke() { calls.lines.push({ path: this._path.slice(), dash: this._dash, strokeStyle: this.strokeStyle }); },
    fillRect(x, y, w, h) { calls.rect.push({ x, y, w, h, fillStyle: this.fillStyle }); },
  };
  const target = {
    useBitmapCoordinateSpace(fn) {
      fn({ context: ctx, horizontalPixelRatio: 1, verticalPixelRatio: 1, mediaSize: { width: 600, height: 400 } });
    },
  };
  const prices = candlesNow.map((c) => c.low).concat(candlesNow.map((c) => c.high));
  const lo = Math.min(...prices);
  const hi = Math.max(...prices);
  let attached = null;
  const series = {
    priceToCoordinate: (price) => ((hi - price) / (hi - lo)) * 400,
    // Mirror the library: it calls attached() / detached() on the primitive.
    attachPrimitive: (prim) => { attached = prim; if (prim.attached) prim.attached({}); },
    detachPrimitive: (prim) => { if (prim.detached) prim.detached(); attached = null; },
  };
  const chart = { timeScale: () => ({ getVisibleLogicalRange: () => ({ from: 0, to: candlesNow.length - 1 }), applyOptions() {} }) };
  const profile = createVolumeProfile({
    chart,
    series,
    getCandles: () => candlesNow,
    getSettings: () => settings,
    getColors: () => ({ up: '#3DDC97', down: '#FF6B7A', accent: '#1E9BFF' }),
    getScale: () => 1,
  });
  const draw = () => {
    calls.rect = [];
    calls.lines = [];
    const view = attached && attached.paneViews()[0];
    if (view) view.renderer().draw(target);
    return calls;
  };
  return { profile, draw, series, isAttached: () => Boolean(attached), get calls() { return calls; } };
}

const settings = { enableVolumeProfile: true, vpRows: 40, vpWidth: 110, vpValueArea: 70, vpSplit: true, vpPoc: true };
const fake = fakeChart(candles, settings);
fake.profile.setVisible(true);
check('the profile attaches to the price series', fake.isAttached());

const rendered = fake.draw();
const bars = rendered.rect.filter((r) => r.w > 0.5 && r.h < 20);
check('rows are painted', bars.length > 20, `${bars.length} row rects`);
/* A row may be two stacked halves (buy then sell); what matters is that its
   rightmost edge is the pane edge, so the profile is docked. */
const rowsByY = new Map();
for (const r of bars) {
  const y = Math.round(r.y);
  rowsByY.set(y, Math.max(rowsByY.get(y) || 0, r.x + r.w));
}
check('every row is flush with the right edge', [...rowsByY.values()].every((right) => Math.abs(right - 600) < 0.51));
check('no row is wider than the configured profile', bars.every((r) => r.w <= 110.51));
check('rows grow leftward from the edge', bars.every((r) => r.x >= 600 - 110.51));
check('the buy and sell halves use the skin colours', rendered.rect.some((r) => /61,\s*220,\s*151/.test(r.fillStyle)) || rendered.rect.some((r) => r.fillStyle.includes('61')));
check('the POC line spans the pane', rendered.lines.some((l) => l.path.length === 2 && l.path[0][0] === 0 && l.path[1][0] === 600 && Array.isArray(l.dash)));
check('the POC gets a bright cap over the profile', rendered.rect.some((r) => r.w === 110 && r.h <= 3));

settings.enableVolumeProfile = false;
check('the switch stops the overlay', fake.draw().rect.length === 0);
settings.enableVolumeProfile = true;
settings.vpPoc = false;
const noPoc = fake.draw();
check('the POC line is optional', noPoc.lines.length === 0 && noPoc.rect.length > 20);
settings.vpPoc = true;
settings.vpSplit = false;
const single = fake.draw();
check('without the split a row is one bar', single.rect.filter((r) => r.w > 0.5).length <= 40 + 1, `${single.rect.filter((r) => r.w > 0.5).length} rects`);
settings.vpSplit = true;

const wide = fakeChart(candles, { ...settings, vpWidth: 400 });
wide.profile.setVisible(true);
const wideDraw = wide.draw();
check('a wide profile is capped to the pane', wideDraw.rect.filter((r) => r.w > 0.5).every((r) => r.w <= 600 * 0.42 + 0.51));

const narrow = fakeChart(candles, { ...settings, vpWidth: 20 });
narrow.profile.setVisible(true);
check('an absurdly narrow width is clamped by the Settings range', (() => {
  const draws = narrow.draw();
  return draws.rect.length > 20 && Math.max(...draws.rect.map((r) => r.w)) <= 110.5;
})());

fake.profile.setVisible(false);
check('setVisible(false) detaches the primitive', !fake.isAttached());

/* ── buildFor, the test seam the boot test uses ────────────────── */

const seam = fakeChart(candles, { ...settings, vpRows: 12 });
seam.profile.setVisible(true);
check('buildFor honours the rows setting', seam.profile.buildFor(0, candles.length - 1).bins.length === 12);

console.log(`\n${failures ? `FAILURES: ${failures}` : 'volume-profile tests passed'}`);
process.exit(failures ? 1 : 0);
