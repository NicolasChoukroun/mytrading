/**
 * Checks the stock / commodity / FX leg against Twelve Data with the symbols
 * the browser actually asks for. Run: node tests/td-check.mjs
 */
import { fetchTwelveQuotes, fetchTwelveCandles, getTwelveKey } from '../assets/js/feed.js';

const key = getTwelveKey();
console.log(`key: ${key ? key.slice(0, 6) + '…' + key.slice(-4) : '(none)'}`);

// The exact provider symbols the app's catalog resolves to.
// Eight symbols: the free plan's per-minute credit budget.
const SYMBOLS = ['VIXY', 'TSLA', 'SPY', 'DIA', 'XAU/USD', 'EUR/USD', 'GLD', 'BNO'];

const failures = [];
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures.push(name);
};

// Free plan allows 8 credits/minute, so batch in two calls with a pause.
const quotes = { ...(await fetchTwelveQuotes(SYMBOLS.slice(0, 8))) };
console.log(`\nbatch 1: ${Object.keys(quotes).length} quotes`);
for (const [sym, q] of Object.entries(quotes)) {
  console.log(`  ${sym.padEnd(9)} ${String(q.last).padStart(12)}  ${Number.isFinite(q.change) ? (q.change * 100).toFixed(2) + '%' : '—'}`);
}

const have = (s) => Object.prototype.hasOwnProperty.call(quotes, s);
check('Tesla quotes', have('TSLA'));
check('S&P 500 proxy (SPY) quotes', have('SPY'));
check('Dow proxy (DIA) quotes', have('DIA'));
check('Gold (XAU/USD) quotes', have('XAU/USD'));
check('Euro (EUR/USD) quotes', have('EUR/USD'));
check('prices are finite', Object.values(quotes).every((q) => Number.isFinite(q.last) && q.last > 0));
check('changes are finite', Object.values(quotes).every((q) => Number.isFinite(q.change)));

// One candle request, to prove the chart path works for non-crypto too.
await new Promise((r) => setTimeout(r, 62000));
try {
  const candles = await fetchTwelveCandles('SPY', '1d', 120);
  console.log(`\nSPY 1d: ${candles.length} bars, last close ${candles.at(-1).close}`);
  check('SPY daily candles load', candles.length >= 60);
  check('candles are chronological', candles.every((c, i) => i === 0 || c.time > candles[i - 1].time));
} catch (err) {
  check('SPY daily candles load', false, err.message);
}

console.log(`\n${failures.length ? `FAILURES: ${failures.join(', ')}` : 'twelve data leg verified'}`);
process.exit(failures.length ? 1 : 0);
