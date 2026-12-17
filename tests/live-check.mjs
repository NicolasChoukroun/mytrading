/**
 * Integration check against live OKX data.
 * Run: node tests/live-check.mjs [BTC/USDT] [4h]
 */
import { fetchCandles } from '../assets/js/feed.js';
import { computeMtfMacd, computeRsiDivergence } from '../assets/js/scripts-nikko.js';
import { formatPrice } from '../assets/js/indicators.js';

const symbol = process.argv[2] || 'BTC/USDT';
const tf = process.argv[3] || '4h';

const base = await fetchCandles(symbol, tf, { exchange: 'okx', limit: 600 });
console.log(`${symbol} ${tf}: ${base.candles.length} bars via ${base.exchangeUsed}`);
console.log(`range: ${formatPrice(base.candles[0].close)} → ${formatPrice(base.candles.at(-1).close)}`);

const htf = {};
for (const h of ['1h', '1d', '1w']) {
  const res = await fetchCandles(symbol, h, { exchange: 'okx', limit: 400 });
  htf[h] = res.candles;
  console.log(`  htf ${h}: ${res.candles.length} bars`);
}

const model = computeMtfMacd({ candles: base.candles, htf, settings: {} });
const n = base.candles.length - 1;
console.log(`MACD scaled: ${model.macd[n].toFixed(2)}  signal: ${model.signal[n].toFixed(2)}  hist: ${model.hist[n].toFixed(2)}`);
console.log(`EMA-of-hist: ${model.ema[n].toFixed(2)}  bullish%: ${model.bullishPct[n]}`);
console.log(`hist colour: ${model.colors[n]}  range osc: ${model.osc[n].toFixed(2)}`);
const colorSpread = new Set(model.colors.slice(-120)).size;
console.log(`threshold signals: ${model.signals.length}  ema crosses: up ${model.emaCrossUp.length} down ${model.emaCrossDown.length}`);
console.log(`distinct histogram colours in last 120 bars: ${colorSpread}`);

const rsiOut = computeRsiDivergence({ candles: base.candles, settings: {} });
const bulls = rsiOut.signals.filter((s) => s.kind === 'bull');
const bears = rsiOut.signals.filter((s) => s.kind === 'bear');
console.log(`RSI: ${rsiOut.rsi[n].toFixed(2)}  divergences: ${bulls.length} bull / ${bears.length} bear`);
for (const s of rsiOut.signals.slice(-4)) {
  console.log(
    `  ${s.kind} @ bar ${s.index} (${new Date(base.candles[s.index].time * 1000).toISOString().slice(0, 16)}) ` +
      `rsi ${s.from.rsi.toFixed(1)}→${s.to.rsi.toFixed(1)} price ${formatPrice(s.priceFrom)}→${formatPrice(s.priceTo)}`,
  );
}

const checks = [
  ['600 base bars', base.candles.length >= 500],
  ['three higher timeframes', Object.values(htf).every((c) => c.length > 100)],
  ['finite MACD', Number.isFinite(model.macd[n])],
  ['histogram coloured', colorSpread > 5],
  ['bullish% in range', model.bullishPct[n] >= 0 && model.bullishPct[n] <= 100],
  ['RSI finite', Number.isFinite(rsiOut.rsi[n])],
  ['divergence detector fires', rsiOut.signals.length > 0],
];
let ok = true;
for (const [name, pass] of checks) {
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}`);
  if (!pass) ok = false;
}
process.exit(ok ? 0 : 1);
