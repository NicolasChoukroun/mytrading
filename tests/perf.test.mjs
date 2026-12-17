/**
 * Long-session behaviour.
 *
 * The terminal is meant to stay open for days, so what matters is not one
 * frame's cost but what it does every second for hours. These checks pin the
 * three properties that keep that flat:
 *
 *   1. the default rail covers the whole tracked list (and a saved rail gains
 *      the missing rows once);
 *   2. a live tick repaints the forming bar in place — no `setData` of the
 *      whole history on every tick;
 *   3. while the page is hidden nothing is painted at all, and showing it
 *      again catches up in one full rebuild.
 *
 * Run: node tests/perf.test.mjs  (needs live venue data for the boot)
 */
import { installStubs, waitForApp } from './dom-stub.mjs';

const { q, seriesList, sockets } = installStubs();

/* A rail saved before the 2026-11-28 default list: two rows, one of them an
   index name. It must come back with all 29 tracked symbols, each once. */
const OLD_RAIL = [
  { symbol: 'BTC/USDT', kind: 'crypto' },
  { symbol: 'SPX', kind: 'stock', td: 'SPX' },
];
localStorage.setItem('nv.state.v3', JSON.stringify({ watchlist: OLD_RAIL }));

await import('../assets/js/app.js');

const nv = await waitForApp();
const failures = [];
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures.push(name);
};

/* ── 1. The rail tracks the whole list ───────────────────────────── */

const TRACKED = [
  'VIXY', 'TSLA', 'SPY', 'UUP', 'DIA', 'BNO', 'USO', 'SLV', 'GOLD', 'EUR/USD',
  'BTC/USDT', 'ETH/USDT', 'SOL/USDT', 'HYPE/USDT', 'PEPE/USDT', 'MINA/USDT', 'PUMP/USDT',
  'UNI/USDT', 'SUI/USDT', 'CFX/USDT', 'ASTER/USDT', 'DOGE/USDT', 'INJ/USDT', 'AAVE/USDT',
  'FLOKI/USDT', 'RUNE/USDT', 'RENDER/USDT', 'BONK/USDT', 'ZEC/USDT',
];
const saved = nv ? nv.state.watchlist.map((w) => w.symbol) : [];
const missing = TRACKED.filter((s) => !saved.includes(s));
check('every tracked symbol is on the default rail', missing.length === 0, missing.join(', ') || 'all present');
check('a saved rail gains the defaults once, without duplicates', saved.length === TRACKED.length && new Set(saved).size === saved.length, `${saved.length} rows`);
check('an index name is still filed under its quoted proxy', saved.includes('SPY') && !saved.includes('SPX'));
check('the defaults are recorded as absorbed', nv && nv.state.watchlistVersion === 2, String(nv && nv.state.watchlistVersion));

/* ── 2. A tick repaints the forming bar in place ─────────────────── */

const counts = new Map();
for (const s of seriesList) {
  const setData = s.setData.bind(s);
  const update = s.update.bind(s);
  s.setData = (d) => {
    counts.set('setData', (counts.get('setData') || 0) + 1);
    return setData(d);
  };
  s.update = (d) => {
    counts.set('update', (counts.get('update') || 0) + 1);
    return update(d);
  };
}
const resetCounts = () => counts.clear();

const ws = sockets.find((s) => s.url && s.url.startsWith('wss://'));
if (nv && ws) {
  ws.open();
  resetCounts();
  const last = nv.state.candles[nv.state.candles.length - 1];
  const tickPrice = +(last.close * 1.001).toFixed(2);
  const now = Date.now();
  ws.emit({ stream: 'btcusdt@aggTrade', data: { e: 'aggTrade', T: now, p: String(tickPrice), q: '0.1', m: false } });
  await new Promise((r) => setTimeout(r, 320));

  check('a tick updates the forming bar', (counts.get('update') || 0) > 0, `${counts.get('update') || 0} updates`);
  check('a tick does not re-send whole histories', (counts.get('setData') || 0) === 0, `${counts.get('setData') || 0} setData calls`);
  check('the new price reached the header', Number(q('#ql-price').textContent.replace(/,/g, '')) === tickPrice, q('#ql-price').textContent);
}

/* ── 3. A hidden page paints nothing, and catches up once ────────── */

if (nv && ws) {
  document.hidden = true;
  document.dispatch('visibilitychange');
  resetCounts();
  const candles = nv.state.candles;
  const hiddenPrice = +(candles[candles.length - 1].close * 1.001).toFixed(2);
  ws.emit({ stream: 'btcusdt@aggTrade', data: { e: 'aggTrade', T: Date.now(), p: String(hiddenPrice), q: '0.1', m: false } });
  await new Promise((r) => setTimeout(r, 350));

  check('hidden: the feed still records the tick', candles[candles.length - 1].close === hiddenPrice, String(hiddenPrice));
  check('hidden: nothing is painted', (counts.get('update') || 0) === 0 && (counts.get('setData') || 0) === 0, JSON.stringify([...counts]));

  resetCounts();
  document.hidden = false;
  document.dispatch('visibilitychange');
  await new Promise((r) => setTimeout(r, 150));

  check('visible again: one full rebuild', (counts.get('setData') || 0) > 0, `${counts.get('setData') || 0} setData calls`);
  const candleSeries = seriesList.find((s) => s.kind === 'candle');
  check('visible again: the chart catches up with the hidden tick', candleSeries.data[candleSeries.data.length - 1].close === hiddenPrice, String(candleSeries.data[candleSeries.data.length - 1].close));
  check('visible again: the header catches up too', Number(q('#ql-price').textContent.replace(/,/g, '')) === hiddenPrice, q('#ql-price').textContent);
}

console.log(`\n${failures.length ? `FAILURES: ${failures.join(', ')}` : 'long-session behaviour verified'}`);
process.exit(failures.length ? 1 : 0);
