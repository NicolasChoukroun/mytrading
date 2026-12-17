/**
 * Proves the real-time path end to end: boots the app, connects the WebSocket
 * stub as if the venue had accepted it, then pushes real-shaped trade and
 * candle messages through and asserts the chart actually moves.
 *
 * Run: node tests/live-path.test.mjs
 */
import { installStubs, waitForApp } from './dom-stub.mjs';

const { q, seriesList, sockets } = installStubs();
await import('../assets/js/app.js');

const nv = await waitForApp();
const failures = [];
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures.push(name);
};

check('app booted with live candles', nv && nv.state.candles.length > 500, `${nv?.state.candles?.length} bars`);

const ws = sockets.find((s) => s.url && s.url.startsWith('wss://'));
check('opened a venue WebSocket', Boolean(ws), ws ? ws.url.slice(0, 60) : 'none');
// Binance puts the streams in the URL; OKX and Bybit send a subscribe frame.
const wantsTrades = (w) =>
  Boolean(w) &&
  (w.url.includes('aggTrade') ||
    w.url.includes('@trade') ||
    w.sent.some((p) => String(p).includes('"trades"') || String(p).includes('publicTrade')));
check('subscribed to trades for the active symbol', wantsTrades(ws), ws ? (ws.url.slice(0, 90) || String(ws.sent[0]).slice(0, 90)) : '');

if (nv && ws) {
  ws.open();
  const venue = nv.state.dataExchange;
  check('venue default is the fastest feed', venue === 'binance', venue);

  const candles = nv.state.candles;
  const last = candles[candles.length - 1];
  const candleSeries = seriesList.find((s) => s.kind === 'candle');
  const beforeClose = last.close;
  const newPrice = +(beforeClose * 1.01).toFixed(2);
  const now = Date.now();

  // ── A trade tick inside the forming candle ──────────────────────
  if (venue === 'binance') {
    ws.emit({ stream: 'btcusdt@aggTrade', data: { e: 'aggTrade', T: now, p: String(newPrice), q: '0.5', m: false } });
  } else if (venue === 'okx') {
    ws.emit({ arg: { channel: 'trades', instId: 'BTC-USDT' }, data: [{ ts: String(now), px: String(newPrice), sz: '0.5', side: 'buy' }] });
  } else {
    ws.emit({ topic: 'publicTrade.BTCUSDT', ts: now, data: [{ T: now, p: String(newPrice), v: '0.5', S: 'Buy' }] });
  }

  check('trade recorded as the latest tick', nv.state.lastTick && nv.state.lastTick.price === newPrice, `${nv.state.lastTick?.price}`);
  check('forming candle close follows the tick', candles[candles.length - 1].close === newPrice, `${beforeClose} → ${candles[candles.length - 1].close}`);
  check('chart series received the tick', candleSeries.data[candleSeries.data.length - 1].close === newPrice);
  /* The header is formatted for reading (thousands separators, 2 decimals),
     so compare the number it shows, not the string: 61805.6 renders as
     "61,805.60" and String() of the same value has no trailing zero. */
  check('header price shows the tick', Number(q('#ql-price').textContent.replace(/,/g, '')) === newPrice, q('#ql-price').textContent);
  check('latency is measured', Number.isFinite(nv.state.lastTick.latency) && nv.state.lastTick.latency >= 0, `${nv.state.lastTick.latency} ms`);

  // ── A new candle arriving from the venue ────────────────────────
  const nextTime = last.time + { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400, '1w': 604800 }[nv.state.tf];
  const bars = candles.length;
  if (venue === 'binance') {
    ws.emit({
      stream: 'btcusdt@kline_4h',
      data: { k: { t: nextTime * 1000, o: String(newPrice), h: String(newPrice * 1.002), l: String(newPrice * 0.998), c: String(newPrice * 1.001), v: '12', x: false } },
    });
  } else if (venue === 'okx') {
    ws.emit({
      arg: { channel: 'candle4H', instId: 'BTC-USDT' },
      data: [[String(nextTime * 1000), String(newPrice), String(newPrice * 1.002), String(newPrice * 0.998), String(newPrice * 1.001), '12', '0', '0', '0']],
    });
  } else {
    ws.emit({
      topic: 'kline.240.BTCUSDT',
      data: [{ start: nextTime * 1000, open: String(newPrice), high: String(newPrice * 1.002), low: String(newPrice * 0.998), close: String(newPrice * 1.001), volume: '12', confirm: false }],
    });
  }

  check('a new bar is appended', candles.length === bars + 1, `${bars} → ${candles.length}`);
  check('new bar timestamp is correct', candles[candles.length - 1].time === nextTime);

  // The throttled recompute should run shortly after.
  await new Promise((r) => setTimeout(r, 400));
  check('indicators recomputed after the tick', Boolean(nv.model) && nv.model.hist.length === candles.length,
    `${nv.model?.hist?.length} vs ${candles.length}`);
}

console.log(`\n${failures.length ? `FAILURES: ${failures.join(', ')}` : 'live path verified'}`);
process.exit(failures.length ? 1 : 0);
